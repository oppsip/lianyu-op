// Standalone, dependency-free Node.js client. No access to the node's key store.
export class LianError extends Error {
  constructor(status, message) {
    super(message)
    this.name = 'LianError'
    this.status = status
  }
}

export function createClient({ port, token, transport = globalThis.fetch }) {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new TypeError('个人节点端口无效')
  if (typeof token !== 'string' || !/^app_[A-Za-z0-9_-]{43}$/.test(token))
    throw new TypeError('需要个人节点签发的应用令牌')
  const url = 'http://127.0.0.1:' + port + '/client/v1/'
  async function request(path, body) {
    const response = await transport(url + path, {
      method: body ? 'POST' : 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    const result = await response.json()
    if (!response.ok) throw new LianError(response.status, result.error || '个人节点请求失败')
    return result
  }
  return Object.freeze({
    session: async () => {
      const data = await request('session')
      if (data.version !== 1) throw new LianError(409, '不兼容的协议版本')
      return data
    },
    events: (after = 0) => request('events', { after }),
    chat: (requestId, text) => request('send', { requestId, type: 'chat', text }),
    invite: (requestId, text, slot) => request('send', { requestId, type: 'invite', text, slot }),
    status: (requestId) => request('status', { requestId }),
  })
}
