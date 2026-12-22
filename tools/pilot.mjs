import { mkdirSync, mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { post, read } from '../lib/base.js'
import { federation } from '../lib/federation.js'
import { run, admin } from '../lib/network.js'
import assert from 'node:assert/strict'

// Test harness only. Production enrollment requires independent fingerprint checks.
export async function pilot(root, base = 8600, policy) {
  const pins = {}
  async function setup(site, who, name, role, index) {
    const op = root + '/' + site,
      person = root + '/' + who
    pins[site] = (
      await federation(op, 'init-site', site, site + ' 试点', base + index, role, policy)
    ).fingerprint
    pins[who] = (
      await federation(person, 'init-person', who, name, base + 10 + index, policy)
    ).fingerprint
    await federation(person, 'publish', person + '.card')
    await federation(op, 'enroll', person + '.card', pins[who], 'test-' + who)
    await federation(op, 'publish', op + '.card')
  }
  await setup('bay', 'lin', '林澈', 'service', 0)
  await setup('pine', 'su', '苏遥', 'enterprise', 1)
  for (const [local, remote, who, offset] of [
    ['bay', 'pine', 'lin', 0],
    ['pine', 'bay', 'su', 1],
  ]) {
    await federation(
      root + '/' + local,
      'trust',
      root + '/' + remote + '.card',
      pins[remote],
      base + 1 - offset,
    )
    await federation(root + '/' + local, 'directory', root + '/' + local + '.dir')
    await federation(root + '/' + who, 'bind', root + '/' + local + '.dir', pins[local], base + offset)
  }
  return pins
}
export async function start(root, ids = ['bay', 'pine', 'lin', 'su']) {
  const agents = {},
    running = []
  const stop = async () => {
    for (const net of running.splice(0).reverse()) await net.stop()
  }
  try {
    for (const id of ids) {
      const net = await run(root + '/' + id)
      running.push(net)
      Object.assign(agents, net.agents)
    }
  } catch (e) {
    await stop()
    throw e
  }
  return { agents, stop }
}
async function smoke(root, inviteOnly, mode) {
  if (mode === 'live') delete process.env.LIAN_TEST_TRANSPORT
  else process.env.LIAN_TEST_TRANSPORT = 'memory'
  const pins = await pilot(root, inviteOnly ? 8800 : 8600, inviteOnly ? 'invite' : undefined)
  const bay = root + '/bay',
    pine = root + '/pine'
  let net = await start(root)
  try {
    await federation(bay, 'probe', 'pine')
    await federation(pine, 'probe', 'bay')
    console.log('✓ 双向签名探测通过')
    const { lin, su } = net.agents
    if (inviteOnly) {
      await assert.rejects(su.act({ op: 'chat', to: 'lin', text: '未经同意' }))
      const { card } = await lin.act({ op: 'card-publish', service: 'both', bio: '欢迎预约交流' })
      const code = card.url.split('#')[1]
      const visitor = await post(8800, '/v1/card', { code })
      assert.equal(visitor.name, '林澈')
      console.log('✓ 仅凭链接可查看名片，尚不能私聊')
      const { to } = await su.act({ op: 'card-preview', code })
      const { id } = await su.act({ op: 'connect', to, code, text: '希望交流设计方案' })
      await su.sync()
      await lin.sync()
      await lin.act({ op: 'approve-contact', to: 'su', ref: id })
      await lin.sync()
      await su.sync()
      assert.equal(su.state().links.lin.state, 'accepted')
      assert.equal(lin.state().contacts.find((c) => c.id === 'su').allowed, false)
      await lin.act({ op: 'card-revoke' })
      await assert.rejects(post(8800, '/v1/card', { code }))
      console.log('✓ 本人同意建立联系，名片可撤销，日程权限独立')
    }
    await su.act({ op: 'grant', to: 'lin', on: true })
    const { id } = await lin.act({ op: 'invite', text: '评审', to: 'su', slot: '2099-06-12T10:30' })
    await lin.sync()
    await su.sync()
    await lin.sync()
    assert.equal(lin.state().tasks[0].hint, 'available')
    await su.act({ op: 'accept', ref: id, to: 'lin' })
    await su.sync()
    await lin.sync()
    assert.equal(lin.state().tasks[0].state, 'accept')
    console.log('✓ 跨运营方预约与本人确认通过')
    const { caseId } = await su.act({ op: 'report', to: 'lin', ref: id, text: '模拟举报' })
    admin(bay, 'review', 'bay', caseId, '复核完成')
    assert.equal((await su.act({ op: 'case-status', to: 'lin', ref: caseId })).decision, '复核完成')
    console.log('✓ 跨节点举报与复核反馈通过')
    await net.stop()
    await federation(pine, 'transfer', 'su', 'bay', root + '/handoff')
    await federation(bay, 'accept-transfer', root + '/handoff', 'test-transfer')
    await federation(bay, 'receipt', 'su', root + '/ack')
    await federation(pine, 'finish-transfer', root + '/ack')
    await federation(bay, 'directory', bay + '.new')
    await federation(root + '/su', 'bind', bay + '.new', pins.bay, inviteOnly ? 8800 : 8600)
    net = await start(root, ['bay', 'su', 'lin'])
    await net.agents.lin.sync()
    await net.agents.su.act({ op: 'chat', to: 'lin', text: '迁移后消息' })
    await net.agents.su.sync()
    await net.agents.lin.sync()
    assert.equal(net.agents.lin.state().events.at(-1).text, '迁移后消息')
    console.log('✓ 旧服务节点离线后新节点投递通过')
  } finally {
    await net.stop()
  }
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  process.umask(0o077)
  const inviteOnly = process.argv[2] === 'preview'
  const [mode, destination] = process.argv.slice(inviteOnly ? 3 : 2)
  const rootDir = inviteOnly ? '.lian-preview' : '.lian-pilot'
  if (mode === 'web') {
    const dir = resolve(rootDir)
    if (!existsSync(dir)) {
      mkdirSync(dir, { mode: 0o700 })
      await pilot(dir, inviteOnly ? 8800 : 8600, inviteOnly ? 'invite' : undefined)
    }
    const net = await start(dir)
    for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => net.stop())
    console.log('仅供本机试点，以下链接含登录令牌，请勿转发')
    for (const id of Object.keys(net.agents)) {
      const u = read(dir + '/' + id + '/network.json').users[id]
      const token = read(dir + '/' + id + '/' + id + '/key.json').token
      console.log(u.name + '  http://127.0.0.1:' + u.port + '/#' + token)
    }
  } else if (mode === 'init') {
    const dir = resolve(destination || rootDir)
    mkdirSync(dir, { mode: 0o700 })
    await pilot(dir, inviteOnly ? 8800 : 8600, inviteOnly ? 'invite' : undefined)
    console.log('已生成独立测试目录 ' + dir)
  } else {
    const root = mkdtempSync(tmpdir() + '/lian-pilot-')
    try {
      await smoke(root, inviteOnly, mode)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }
}
