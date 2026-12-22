"""Send Python client requests into real application handlers via a pipe instead of TCP."""
from io import BytesIO
import json
from pathlib import Path
import subprocess
import sys
from unittest.mock import patch

root = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(root / 'sdk'))
import lian


class PipeHTTP:
    def __init__(self, host, port, timeout):
        assert (host, port) == ('127.0.0.1', 8810)

    def request(self, method, path, body, headers):
        payload = {'method': method, 'path': path, 'body': (body or b'').decode(),
                   'headers': {k.lower(): v for k, v in headers.items()}}
        print(json.dumps(payload), file=node.stdin, flush=True)

    def getresponse(self):
        reply = json.loads(node.stdout.readline())
        response = BytesIO(reply['body'].encode())
        response.status = reply['status']
        return response

    def close(self):
        pass


with subprocess.Popen(['node', '--disable-warning=ExperimentalWarning', 'test/python-node.mjs'],
                      cwd=root, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as node:
    try:
        token = json.loads(node.stdout.readline())['token']
        with patch.object(lian, 'HTTPConnection', PipeHTTP):
            app = lian.Client(8810, token)
            assert app.session()['peer']['id'] == 'su'
            assert app.events()['items'] == []
            first = app.chat('req-1', '测试中文互通')
            assert app.chat('req-1', '测试中文互通')['id'] == first['id']
            assert app.status('req-1')['status'] == 'sent'
            page = app.events()
            assert page['items'][0]['text'] == '【应用 · Python】测试中文互通'
            assert app.events(page['next'])['items'] == []
            try:
                app.invite('req-2', '无权限', '2099-03-12T13:30')
            except RuntimeError as error:
                assert error.args[0] == 403
            else:
                raise AssertionError('missing scope check')
    finally:
        node.stdin.close()
    assert node.wait(timeout=10) == 0
print('Python SDK ↔ Node.js 客户端接口互通通过')
