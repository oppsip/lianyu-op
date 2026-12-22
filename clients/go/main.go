// Standalone Client API v1 terminal. Uses only the Go standard library.
package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"
)

type client struct {
	http        *http.Client
	base, token string
}

func newClient(port, token string, transport *http.Transport) (*client, error) {
	n, err := strconv.Atoi(port)
	if err != nil || n < 1024 || n > 65535 || !regexp.MustCompile(`^app_[A-Za-z0-9_-]{43}$`).MatchString(token) {
		return nil, errors.New("请设置 LIAN_PORT 和 LIAN_APP_TOKEN，仅限应用令牌")
	}
	return &client{
		http: &http.Client{Timeout: 8 * time.Second, Transport: transport,
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }},
		base: fmt.Sprintf("http://127.0.0.1:%d/client/v1/", n), token: token,
	}, nil
}

type payload = map[string]any

func (c *client) call(path string, input payload) (payload, int, error) {
	method := http.MethodGet
	var body io.Reader
	if input != nil {
		data, err := json.Marshal(input)
		if err != nil {
			return nil, 0, err
		}
		body = bytes.NewReader(data)
		method = http.MethodPost
	}
	req, err := http.NewRequest(method, c.base+path, body)
	if err != nil {
		return nil, 0, err
	}
	req.Header.Set("Authorization", "Bearer "+c.token)
	req.Header.Set("Content-Type", "application/json")
	res, err := c.http.Do(req)
	if err != nil {
		return nil, 0, errors.New("连接个人节点失败，请检查端口")
	}
	defer res.Body.Close()
	const limit = 2 << 20
	raw, err := io.ReadAll(io.LimitReader(res.Body, limit+1))
	var result payload
	if err != nil || len(raw) > limit || json.Unmarshal(raw, &result) != nil || result == nil {
		return nil, res.StatusCode, errors.New("个人节点响应无效")
	}
	if res.StatusCode != 200 {
		message, _ := result["error"].(string)
		return nil, res.StatusCode, fmt.Errorf("HTTP %d %q", res.StatusCode, message)
	}
	return result, 200, nil
}

const help = "命令有 read [游标]、chat 编号 正文、invite 编号 日期T时间 主题、status 编号、quit"

func parse(line string, after int64) (string, payload, error) {
	fields := strings.SplitN(strings.TrimSpace(line), " ", 4)
	switch fields[0] {
	case "read":
		if len(fields) == 2 {
			n, err := strconv.ParseInt(fields[1], 10, 54)
			if err != nil || n < 0 {
				break
			}
			after = n
		} else if len(fields) != 1 {
			break
		}
		return "events", payload{"after": after}, nil
	case "chat":
		if len(fields) >= 3 {
			return "send", payload{"type": "chat", "requestId": fields[1], "text": strings.Join(fields[2:], " ")}, nil
		}
	case "invite":
		if len(fields) == 4 {
			return "send", payload{"type": "invite", "requestId": fields[1], "slot": fields[2], "text": fields[3]}, nil
		}
	case "status":
		if len(fields) == 2 {
			return "status", payload{"requestId": fields[1]}, nil
		}
	}
	return "", nil, errors.New(help)
}

func terminal(c *client, in io.Reader, out io.Writer) error {
	defer c.http.CloseIdleConnections()
	session, _, err := c.call("session", nil)
	if err != nil {
		return err
	}
	if session["version"] != float64(1) {
		return errors.New("不兼容的客户端协议版本")
	}
	enc := json.NewEncoder(out)
	if err = enc.Encode(session); err != nil {
		return err
	}
	var after int64
	scanner := bufio.NewScanner(in)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "quit" {
			return nil
		}
		path, input, err := parse(line, after)
		if err != nil {
			if err = enc.Encode(payload{"error": err.Error()}); err != nil {
				return err
			}
			continue
		}
		result, status, err := c.call(path, input)
		if err != nil {
			if status == 401 || status == 403 || status == 0 {
				return err
			}
			result = payload{"error": err.Error(), "status": status}
		} else if path == "events" {
			next, ok := result["next"].(float64)
			if !ok || next < float64(input["after"].(int64)) || next != float64(int64(next)) {
				return errors.New("个人节点返回的游标无效")
			}
			after = int64(next)
		}
		if err = enc.Encode(result); err != nil {
			return err
		}
	}
	return scanner.Err()
}

func main() {
	// A fresh transport deliberately ignores proxy environment variables.
	c, err := newClient(os.Getenv("LIAN_PORT"), os.Getenv("LIAN_APP_TOKEN"), &http.Transport{})
	if err == nil {
		fmt.Fprintln(os.Stderr, help)
		err = terminal(c, os.Stdin, os.Stdout)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
