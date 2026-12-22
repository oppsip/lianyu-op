import test from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { mkdtempSync, cpSync, rmSync } from 'node:fs'
import { setup, connect, members, memoryFetch, migrate } from '../tools/ecosystem.mjs'
import { start } from '../tools/pilot.mjs'
import { post, read, signed, write, dispatch } from '../lib/base.js'
import { admin } from '../lib/network.js'
import { archive } from '../lib/archive.js'
import { federation } from '../lib/federation.js'
import { createClient } from '../sdk/index.js'
import { verifyAddressBook } from '../sdk/address-book.js'

process.env.LIAN_TEST_TRANSPORT = 'memory'
const root = mkdtempSync(tmpdir() + '/lian-app-')
test.after(() => rmSync(root, { recursive: true, force: true }))
const template = root + '/template'
const { pins } = await setup(template)
const seed = await start(template, members)
await connect(seed.agents.su, seed.agents.lin)
await connect(seed.agents.su, seed.agents.chen)
await seed.stop()
const config = {
  op: 'app-issue',
  peer: 'lin',
  name: '外部应用',
  days: 1,
  scopes: ['chat:read', 'chat:send'],
}
async function fixture(t, ids = members) {
  const dir = mkdtempSync(root + '/fixture-')
  cpSync(template, dir, { recursive: true })
  const net = await start(dir, ids)
  t.after(net.stop)
  const issue = async (opts = {}) => {
    const { token, app } = await net.agents.su.act({ ...config, ...opts })
    return { app, token, client: createClient({ token, port: 9011, transport: memoryFetch }) }
  }
  const command = (id, ...args) => federation(dir + '/' + id, ...args)
  return { dir, ...net.agents, stop: net.stop, issue, command }
}
test('client token is restricted to the selected peer, scopes and newly recorded items', async (t) => {
  const { dir, lin, su, chen, issue } = await fixture(t)
  await lin.act({ op: 'chat', to: 'su', text: 'before' })
  await lin.sync()
  await su.sync()
  await su.act({ op: 'notes', text: 'private', busy: [] })
  const { client, token } = await issue({ scopes: ['chat:read'] })
  const info = await client.session()
  assert.equal(info.peer.id, 'lin')
  assert.doesNotMatch(JSON.stringify(info), /private|chen|token|session/)
  assert.equal(
    (
      await dispatch(9011, '/api/state', {
        method: 'GET',
        headers: { authorization: 'Bearer ' + token },
      })
    ).status,
    401,
  )
  await assert.rejects(post(9011, '/api/action', { op: 'notes', text: 'overwrite', busy: [] }, token), {
    status: 401,
  })
  await assert.rejects(client.chat('abc', 'no'), { status: 403 })
  await assert.rejects(issue({ scopes: ['admin'] }))
  await assert.rejects(issue({ peer: 'unknown' }))
  await assert.rejects(issue({ days: 0 }))
  assert.throws(() => createClient({ port: 9011, token: read(dir + '/su/su/key.json').token }))
  await chen.act({ op: 'chat', to: 'su', text: 'other' })
  await lin.act({ op: 'invite', to: 'su', text: 'calendar', slot: '2099-01-01T10:30' })
  await lin.act({ op: 'chat', to: 'su', text: 'after' })
  await chen.sync()
  await lin.sync()
  await su.sync()
  const page = await client.events()
  assert.equal(page.next, 1)
  assert.deepEqual(
    page.items.map((e) => e.text),
    ['after'],
  )
  assert.deepEqual((await client.events(page.next)).items, [])
  assert.ok(!JSON.stringify(su.state()).includes(token))
  assert.equal(su.state().notes, 'private')
})
test('SDK retries are idempotent and the recipient sees the application name', async (t) => {
  const { lin, su, issue } = await fixture(t)
  const { client, token } = await issue({ scopes: ['chat:send', 'invite:send'] })
  const result = await client.chat('number-1', 'hello')
  assert.equal(result.duplicate, false)
  assert.deepEqual(await client.chat('number-1', 'hello'), { ...result, duplicate: true })
  await assert.rejects(client.chat('number-1', 'other'), { status: 409 })
  await assert.rejects(
    post(9011, '/client/v1/send', { requestId: 'bad', type: 'chat', to: 'chen', text: 'test' }, token),
    { status: 400 },
  )
  await assert.rejects(client.events(), { status: 403 })
  const other = await issue()
  await assert.rejects(other.client.status('number-1'), { status: 404 })
  await su.sync()
  await lin.sync()
  assert.equal((await client.status('number-1')).status, 'sent')
  assert.deepEqual(
    lin.state().events.map((e) => e.text),
    ['【应用 · 外部应用】hello'],
  )
  await client.invite('number-2', '会议', '2099-06-01T10:00')
  await su.sync()
  await lin.sync()
  assert.equal(lin.state().tasks[0].state, 'pending')
  assert.equal(su.state().applications.find((item) => item.id !== other.app.id).writes, 2)
})
test('revocation stops retries across a node restart and old grants do not survive blocking', async (t) => {
  const { dir, su, issue, stop } = await fixture(t, ['pine', 'su'])
  const { client, app } = await issue()
  await client.chat('queued', 'offline')
  await su.sync()
  assert.equal((await client.status('queued')).status, 'queued')
  await su.act({ op: 'app-revoke', id: app.id })
  await assert.rejects(client.session(), { status: 403 })
  const second = await issue()
  await su.act({ op: 'block', to: 'lin', on: true })
  await su.act({ op: 'block', to: 'lin', on: false })
  await assert.rejects(second.client.session(), { status: 403 })
  await stop()
  const next = await start(dir, members)
  t.after(next.stop)
  await next.agents.su.sync()
  await next.agents.lin.sync()
  assert.equal(next.agents.lin.state().events.length, 0)
  assert.equal(next.agents.su.state().events[0].status, 'failed')
  await assert.rejects(client.session(), { status: 403 })
})
test('expiration, relationship changes, and backup recovery invalidate grants', async (t) => {
  const { dir, su, issue, stop } = await fixture(t)
  const exp = await issue()
  const real = Date.now
  try {
    Date.now = () => real() + 86400001
    await assert.rejects(exp.client.session(), { status: 403 })
  } finally {
    Date.now = real
  }
  const other = await issue({ peer: 'chen' })
  await su.act({ op: 'disconnect', to: 'chen', ref: su.state().links.chen.ref })
  await assert.rejects(other.client.session(), { status: 403 })
  const current = await issue()
  await stop()
  const pass = 'test-only long password'
  archive(dir + '/su', 'backup', 'su', dir + '/backup', pass)
  const restored = mkdtempSync(root + '/restore-')
  cpSync(dir + '/su/network.json', restored + '/network.json')
  archive(restored, 'restore', 'su', dir + '/backup', pass)
  const next = await start(dir, ['bay', 'pine', 'lake'])
  t.after(next.stop)
  const { run } = await import('../lib/network.js')
  const personal = await run(restored)
  t.after(personal.stop)
  await assert.rejects(current.client.session(), { status: 403 })
})
test('three operators verify route handoff without mail, reject replay and tampering, retain contacts', async (t) => {
  const { dir, su, issue, lin, stop, command } = await fixture(t)
  const { client } = await issue()
  const book = await su.act({ op: 'address-book' })
  const address = su.state().address
  const original = verifyAddressBook(book, address)
  assert.equal(original.contacts.length, 2)
  assert.throws(() => verifyAddressBook(book, lin.state().address))
  assert.throws(() => verifyAddressBook({ ...book, body: book.body + ' ' }, address))
  await stop()
  await migrate(dir, { pins, command })
  const packet = read(dir + '/su.route')
  const data = JSON.parse(packet.body)
  const originKey = read(dir + '/pine/pine/key.json').secret
  assert.doesNotMatch(packet.body, /wrapped|payload|mail|vault|token/)
  data.receipt.body += ' '
  write(dir + '/invalid', signed(originKey, data))
  await assert.rejects(command('lake', 'route-import', dir + '/invalid'), /签名/)
  admin(dir + '/lake', 'node', 'bay', 'off')
  await assert.rejects(command('lake', 'route-import', dir + '/su.route'), /迁入方/)
  admin(dir + '/lake', 'node', 'bay', 'on')
  await command('lake', 'route-import', dir + '/su.route')
  await assert.rejects(command('lake', 'route-import', dir + '/su.route'), /旧版/)
  const next = await start(dir, ['bay', 'lake', 'su', 'chen'])
  t.after(next.stop)
  await next.agents.chen.sync()
  assert.equal(next.agents.chen.state().contacts.find((u) => u.id === 'su').home, 'bay')
  const after = verifyAddressBook(await next.agents.su.act({ op: 'address-book' }), address)
  assert.deepEqual(after.contacts, original.contacts)
  await assert.rejects(client.session(), { status: 403 })
})
test('model choice is per identity, local-only, and limited to configured choices', async (t) => {
  const before = process.env.LIAN_MODELS
  t.after(() => {
    if (before === undefined) delete process.env.LIAN_MODELS
    else process.env.LIAN_MODELS = before
  })
  process.env.LIAN_MODELS = 'model-A,model-B'
  const { lin, su } = await fixture(t)
  await su.act({ op: 'model', model: 'model-B' })
  await lin.act({ op: 'model', model: 'model-A' })
  assert.equal(su.state().model, 'model-B')
  assert.equal(lin.state().model, 'model-A')
  await assert.rejects(su.act({ op: 'model', model: 'unconfigured' }))
  await su.act({ op: 'model', model: null })
  assert.equal(su.state().model, null)
})
test('operator notices are validated and delivered by the signed roster', async (t) => {
  const { dir, command, lin } = await fixture(t)
  const policy = {
    operator: '示例机构',
    contact: 'review@example.org',
    hours: 48,
    terms: 'https://example.org/policy',
  }
  write(dir + '/notice', { ...policy, terms: 'http://example.org/test' })
  await assert.rejects(command('pine', 'policy', dir + '/notice'))
  write(dir + '/notice', policy)
  await command('pine', 'policy', dir + '/notice')
  await command('pine', 'publish', dir + '/new.card')
  await command('bay', 'trust', dir + '/new.card', pins.pine, 9001)
  await lin.sync()
  assert.deepEqual(lin.state().operators.find((n) => n.id === 'pine').policy, policy)
})
