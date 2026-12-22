"""Minimal Python 3 client for a scoped Lian personal-node grant."""
import json
import os
import re
import sys
from http.client import HTTPConnection


class Client:
    def __init__(self, port, token):
        if not 1024 <= port <= 65535 or not re.fullmatch(r"app_[A-Za-z0-9_-]{43}", token):
            raise ValueError("请设置 LIAN_PORT 和 LIAN_APP_TOKEN")
        self.port = port
        self._token = token

    def _request(self, action, payload=None):
        conn = HTTPConnection("127.0.0.1", self.port, timeout=8)
        try:
            data = None if payload is None else json.dumps(payload).encode()
            headers = {"Authorization": "Bearer " + self._token, "Content-Type": "application/json"}
            conn.request("GET" if data is None else "POST", "/client/v1/" + action, data, headers)
            response = conn.getresponse()
            result = json.load(response)
            if response.status != 200:
                raise RuntimeError(response.status, result.get("error"))
            return result
        finally:
            conn.close()

    def session(self):
        info = self._request("session")
        if info["version"] != 1:
            raise RuntimeError("不兼容的协议版本")
        return info

    def events(self, after=0):
        return self._request("events", {"after": int(after)})

    def chat(self, request_id, text):
        return self._request("send", {"type": "chat", "requestId": request_id, "text": text})

    def invite(self, request_id, text, slot):
        return self._request("send", {"type": "invite", "requestId": request_id, "text": text, "slot": slot})

    def status(self, request_id):
        return self._request("status", {"requestId": request_id})


if __name__ == "__main__":
    try:
        client = Client(int(os.getenv("LIAN_PORT", "0")), os.getenv("LIAN_APP_TOKEN", ""))
        commands = {"session": client.session, "events": client.events, "chat": client.chat,
                    "invite": client.invite, "status": client.status}
        name = sys.argv[1] if len(sys.argv) > 1 else "session"
        print(json.dumps(commands[name](*sys.argv[2:]), ensure_ascii=False, indent=2))
    except (OSError, KeyError, RuntimeError, ValueError, TypeError) as error:
        sys.exit(str(error))
