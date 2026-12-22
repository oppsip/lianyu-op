import { readFileSync } from 'node:fs'
import { read, check, server } from './base.js'
import { personalStore } from './agent.js'

export async function personal(dir, id) {
  const registry = () => read(dir + '/network.json')
  const creds = read(dir + '/' + id + '/key.json')
  const agent = personalStore(dir, creds, registry)
  const files = new Map([
    ['/', 'text/html'],
    ['/app.js', 'text/javascript'],
    ['/style.css', 'text/css'],
  ])
  const listener = await server(registry().users[id].port, async (req, res, input) => {
    if (req.method === 'GET' && files.has(req.url)) {
      const file = req.url === '/' ? '/index.html' : req.url
      res.setHeader('Content-Type', files.get(req.url) + '; charset=utf-8')
      res.end(readFileSync(new URL('../web' + file, import.meta.url)))
      return
    }
    if (req.url.startsWith('/client/v1/')) {
      const result = agent.client(req.url, req.headers.authorization, input)
      if (req.url === '/client/v1/send' && !result.duplicate) void agent.sync()
      return result
    }
    if (req.url === '/v1/voicemail' && input) {
      check(req.headers.authorization === 'Bearer ' + creds.pbx, '线路未授权', 403)
      return agent.act({ ...input, op: 'call' })
    }
    check(req.headers.authorization === 'Bearer ' + creds.token, '需要使用控制台中的个人登录链接', 401)
    if (req.url === '/api/state' && !input) return agent.state()
    check(req.url === '/api/action' && input)
    const result = await agent.act(input)
    void agent.sync()
    return result
  })
  const timer = setInterval(() => agent.sync(), 900)
  listener.on('close', async () => {
    clearInterval(timer)
    await agent.close()
  })
  return { listener, agent }
}
