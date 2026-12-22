package main

import (
	"context"
	"errors"
	"net"
	"net/http"
	"os"
	"strings"
	"sync/atomic"
	"testing"
)

// Interop runner supplies one connected stream. HTTP parsing, headers, pooling,
// JSON, timeouts and command handling are the same as in the standalone binary.
func TestInterop(t *testing.T) {
	if os.Getenv("LIAN_INTEROP") != "pipe" {
		t.Skip("started by test/go-client.mjs")
	}
	f := os.NewFile(3, "http")
	defer f.Close()
	var dialed atomic.Bool
	transport := &http.Transport{DialContext: func(_ context.Context, network, addr string) (net.Conn, error) {
		if network != "tcp" || addr != "127.0.0.1:8810" || dialed.Swap(true) {
			return nil, errors.New("unexpected HTTP destination")
		}
		return pipe{f}, nil
	}}
	c, err := newClient("8810", os.Getenv("LIAN_APP_TOKEN"), transport)
	if err != nil {
		t.Fatal(err)
	}
	if err = terminal(c, os.Stdin, os.Stdout); err == nil || !strings.Contains(err.Error(), `HTTP 403 "已撤销"`) {
		t.Fatalf("expected revocation, got %v", err)
	}
}
func TestClient(t *testing.T) {
	if _, err := newClient("8810", "owner", &http.Transport{}); err == nil {
		t.Fatal("accepted owner credential")
	}
	if _, _, err := parse("read -1", 0); err == nil {
		t.Fatal("accepted negative cursor")
	}
	_, input, err := parse("chat c1 你好  世界", 0)
	if err != nil || input["text"] != "你好  世界" {
		t.Fatal("text changed")
	}
}

type pipe struct{ *os.File }

func (pipe) LocalAddr() net.Addr  { return &net.UnixAddr{Name: "client", Net: "pipe"} }
func (pipe) RemoteAddr() net.Addr { return &net.UnixAddr{Name: "node", Net: "pipe"} }
