// Independent test identities only. No production directories or network services are used.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync, mkdirSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { pilot, start } from './pilot.mjs'
import { federation } from '../lib/federation.js'
import { dispatch, read } from '../lib/base.js'
import { createClient } from '../sdk/index.js'
import { verifyAddressBook } from '../sdk/address-book.js'

export const members = ['bay', 'pine', 'lake', 'lin', 'su', 'chen']
export async function setup(root) {
  const pins = await pilot(root, 9000, 'invite')
  const command = (id, ...args) => federation(root + '/' + id, ...args)
  pins.lake = (
    await command('lake', 'init-site', 'lake', '澄湖服务', 9002, 'service', 'invite')
  ).fingerprint
  pins.chen = (await command('chen', 'init-person', 'chen', '陈之南', 9012, 'invite')).fingerprint
  await command('chen', 'publish', root + '/chen.card')
  await command('lake', 'enroll', root + '/chen.card', pins.chen, 'test-chen')
  await command('lake', 'publish', root + '/lake.card')
  for (const [other, port] of [
    ['bay', 9000],
    ['pine', 9001],
  ]) {
    await command(other, 'trust', root + '/lake.card', pins.lake, 9002)
    await command('lake', 'trust', root + '/' + other + '.card', pins[other], port)
  }
  await command('lake', 'directory', root + '/lake.dir')
  await command('chen', 'bind', root + '/lake.dir', pins.lake, 9002)
  return { pins, command }
}
export async function connect(a, b) {
  await a.sync()
  await b.sync()
  const { card } = await a.act({ op: 'card-publish', bio: '开发者互通试点', service: 'both' })
  const { id } = await b.act({ op: 'connect', to: a.state().me, text: '联调', code: card.url })
  await b.sync()
  await a.sync()
  await a.act({ op: 'approve-contact', to: b.state().me, ref: id })
  await a.sync()
  await b.sync()
  await a.act({ op: 'card-revoke' })
}
export async function memoryFetch(url, options) {
  const target = new URL(url)
  const reply = await dispatch(Number(target.port), target.pathname, options)
  return new Response(reply.body, { status: reply.status })
}
export async function migrate(root, { pins, command }) {
  await command('pine', 'transfer', 'su', 'bay', root + '/su.mail')
  await command('bay', 'accept-transfer', root + '/su.mail', 'test-move')
  await command('bay', 'receipt', 'su', root + '/su.ack')
  await command('pine', 'finish-transfer', root + '/su.ack')
  await command('pine', 'route-export', 'su', root + '/su.route')
  await command('bay', 'directory', root + '/bay.after')
  await command('su', 'bind', root + '/bay.after', pins.bay, 9000)
}
async function demo() {
  const root = mkdtempSync(tmpdir() + '/lian-ecosystem-')
  const live = process.argv[2] === 'live'
  if (live) delete process.env.LIAN_TEST_TRANSPORT
  else process.env.LIAN_TEST_TRANSPORT = 'memory'
  let net
  try {
    const pilot = await setup(root)
    net = await start(root, members)
    for (const site of ['bay', 'pine', 'lake']) {
      const report = await pilot.command(site, 'check-peers')
      assert.equal(report.peers.length, 2)
      assert.ok(report.ok, JSON.stringify(report))
    }
    console.log('✓ 三家运营方的六个方向均已验证签名回执和成员名册')
    const { lin, su, chen } = net.agents
    await connect(su, lin)
    await connect(su, chen)
    const address = su.state().address
    const book = verifyAddressBook(await su.act({ op: 'address-book' }), address)
    assert.equal(book.contacts.length, 2)
    console.log('✓ 三家运营方完成互信，两段联系和签名通讯录已验证')
    const { token } = await chen.act({
      op: 'app-issue',
      peer: 'su',
      name: '预约助手',
      scopes: ['invite:send', 'chat:read'],
      days: 1,
    })
    const app = createClient({ port: 9012, token, ...(live ? {} : { transport: memoryFetch }) })
    const session = await app.session()
    assert.equal(session.peer.address, address)
    await assert.rejects(app.chat('attempt', '超范围'), { status: 403 })
    const { id } = await app.invite('demo-1', '原型评审', '2099-01-05T13:30')
    await chen.sync()
    await su.sync()
    assert.equal(su.state().tasks[0].id, id)
    assert.equal(su.state().tasks[0].state, 'pending')
    await su.act({ op: 'accept', to: 'chen', ref: id })
    await su.act({ op: 'chat', to: 'chen', text: '已确认' })
    await su.sync()
    await chen.sync()
    const first = await app.events()
    assert.deepEqual(
      first.items.map((e) => e.text),
      ['已确认'],
    )
    console.log('✓ SDK 在许可范围内发起预约，用户确认，越权私聊被拒绝')
    await net.stop()
    await migrate(root, pilot)
    assert.doesNotMatch(readFileSync(root + '/su.route', 'utf8'), /wrapped|payload|private|token/i)
    await pilot.command('lake', 'route-import', root + '/su.route')
    net = await start(root, ['lake', 'bay', 'chen', 'su'])
    await net.agents.chen.sync()
    assert.equal((await app.session()).peer.address, address)
    await net.agents.su.act({ op: 'chat', to: 'chen', text: '已完成迁移' })
    await net.agents.su.sync()
    await net.agents.chen.sync()
    assert.equal((await app.events(first.next)).items[0].text, '已完成迁移')
    console.log('✓ 第三家运营方验证双签名路由，原节点离线后客户端继续互通')
  } finally {
    if (net) await net.stop()
    rmSync(root, { recursive: true, force: true })
  }
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  process.umask(0o077)
  if (process.argv[2] === 'web') {
    const root = resolve('.lian-ecosystem')
    if (!existsSync(root)) {
      mkdirSync(root, { mode: 0o700 })
      await setup(root)
    }
    const net = await start(root, members)
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => net.stop())
    console.log('开发者试点 · 个人登录链接不可交给应用。请在「应用与数据」单独授权。')
    for (const id of Object.keys(net.agents)) {
      const user = read(root + '/' + id + '/network.json').users[id]
      const token = read(root + '/' + id + '/' + id + '/key.json').token
      console.log(user.name + '  http://127.0.0.1:' + user.port + '/#' + token)
    }
  } else await demo()
}
