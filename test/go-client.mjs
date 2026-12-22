// The extra stdio stream transports HTTP bytes without opening a listening port.
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { createInterface } from 'node:readline'
import assert from 'node:assert/strict'
import { pilot, start } from '../tools/pilot.mjs'
import { connect } from '../tools/ecosystem.mjs'
import { personal } from '../lib/personal.js'

process.env.LIAN_TEST_TRANSPORT = 'memory'
const root = mkdtempSync(tmpdir() + '/lian-go-')
let net, person, child
try {
  const bin = root + '/terminal.test'
  execFileSync('go', ['test', '-buildvcs=false', '-c', '-o', bin, '.'], {
    cwd: new URL('../clients/go/', import.meta.url),
    stdio: 'inherit',
    env: { ...process.env, GOTOOLCHAIN: 'local', GOCACHE: process.env.GOCACHE || root + '/cache' },
  })
  await pilot(root, 8800, 'invite')
  net = await start(root, ['bay', 'pine', 'su'])
  person = await personal(root + '/lin', 'lin')
  const { agent: lin, listener } = person
  const { su } = net.agents
  await connect(lin, su)
  const { app, token } = await lin.act({
    op: 'app-issue',
    name: 'Go终端',
    days: 1,
    peer: 'su',
    scopes: ['chat:read', 'chat:send', 'invite:send'],
  })
  child = spawn(bin, ['-test.run=^(TestClient|TestInterop)$'], {
    env: { LIAN_INTEROP: 'pipe', LIAN_APP_TOKEN: token },
    stdio: ['pipe', 'pipe', 'inherit', 'pipe'],
    timeout: 20000,
  })
  const exited = once(child, 'exit')
  listener.emit('connection', child.stdio[3])
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  async function read(line) {
    if (line) child.stdin.write(line + '\n')
    const { value } = await lines.next()
    assert.ok(value && !value.includes(token), '无响应或意外回显凭证')
    return JSON.parse(value)
  }
  const session = await read()
  assert.equal(session.peer.address, su.state().address)
  const sent = await read('chat m1 你好 HTTP 🌱')
  assert.equal(sent.duplicate, false)
  assert.deepEqual(await read('chat m1 你好 HTTP 🌱'), { ...sent, duplicate: true })
  assert.equal((await read('chat m1 修改')).status, 409)
  await lin.sync()
  await su.sync()
  assert.deepEqual(await read('status m1'), { id: sent.id, status: 'sent' })
  assert.equal(su.state().events[0].text, '【应用 · Go终端】你好 HTTP 🌱')
  await su.act({ op: 'chat', to: 'lin', text: '收到' })
  await su.sync()
  await lin.sync()
  const page = await read('read')
  assert.deepEqual(
    page.items.map((x) => x.text),
    ['【应用 · Go终端】你好 HTTP 🌱', '收到'],
  )
  assert.equal((await read('read')).items.length, 0)
  assert.equal((await read('read 1')).items[0].text, '收到')
  const invite = await read('invite a1 2099-06-12T10:30 联调 评审')
  await lin.sync()
  await su.sync()
  assert.equal(su.state().tasks[0].id, invite.id)
  assert.equal((await read('read')).items.length, 0)
  await lin.act({ op: 'app-revoke', id: app.id })
  child.stdin.write('read\n')
  const output = []
  for await (const line of lines) output.push(line)
  assert.deepEqual(output, ['PASS'])
  assert.equal((await exited)[0], 0)
  console.log('✓ Go 独立终端与 Node.js HTTP/1.1 互通，消息、游标、预约、重试、冲突及撤销均通过')
} finally {
  child?.kill()
  if (person) await new Promise((resolve) => person.listener.close(resolve))
  if (net) await net.stop()
  rmSync(root, { recursive: true, force: true })
}
