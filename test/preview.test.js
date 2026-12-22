import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, cpSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { pilot, start } from '../tools/pilot.mjs'
import { post, dispatch, read, envelope, key } from '../lib/base.js'
import { admin } from '../lib/network.js'
import { federation } from '../lib/federation.js'
import { request, store } from '../lib/operator.js'

process.env.LIAN_TEST_TRANSPORT = 'memory'
const root = mkdtempSync(tmpdir() + '/lian-preview-')
test.after(() => rmSync(root, { recursive: true, force: true }))
const template = root + '/template'
const pins = await pilot(template, 8800, 'invite')
const publish = { op: 'card-publish', bio: '可以预约产品演示', service: 'both' }
const view = (url) => post(8800, '/v1/card', { code: url.split('#')[1] })
async function setup(t) {
  const dir = mkdtempSync(root + '/case-')
  cpSync(template, dir, { recursive: true })
  const net = await start(dir)
  t.after(net.stop)
  return { dir, ...net, ...net.agents }
}
async function apply(lin, su) {
  const { card } = await lin.act(publish)
  const { id } = await su.act({ op: 'connect', code: card.url, to: 'lin', text: '欢迎交流' })
  await su.sync()
  await lin.sync()
  return id
}
async function accept(lin, su) {
  const ref = await apply(lin, su)
  await lin.act({ op: 'approve-contact', to: 'su', ref })
  await lin.sync()
  await su.sync()
  return ref
}
test('guest view is allowlisted and separate from the owner login, revocable and expiring', async (t) => {
  const { dir, lin, su } = await setup(t)
  await lin.act({ op: 'notes', text: 'secret notes', busy: [] })
  assert.equal(lin.state().contacts.length, 1)
  assert.equal(lin.state().card, null)
  for (const path of ['/card', '/card.js', '/card.css'])
    assert.equal((await dispatch(8800, path, { method: 'GET' })).status, 200)
  const { card } = await lin.act(publish)
  const v = await view(card.url)
  assert.deepEqual(Object.keys(v).sort(), ['address', 'bio', 'domain', 'expires', 'name', 'service'])
  assert.equal(v.address, lin.state().address)
  assert.ok(!JSON.stringify(v).includes('secret notes'))
  const token = card.url.split('.').pop()
  assert.equal(
    (
      await dispatch(8810, '/api/state', {
        method: 'GET',
        headers: { authorization: 'Bearer ' + token },
      })
    ).status,
    401,
  )
  const db = store(dir + '/bay', 'bay')
  t.after(() => db.close())
  assert.ok(!JSON.stringify(db.prepare('SELECT * FROM cards').get()).includes(token))
  const { info } = await su.act({
    op: 'card-preview',
    code: card.url.replace('http://127.0.0.1:8800', 'https://untrusted.invalid'),
  })
  assert.equal(info.address, v.address)
  await assert.rejects(su.act({ op: 'card-preview', code: 'http://127.0.0.1:8810/#' + key() }))
  const fresh = (await lin.act(publish)).card
  await assert.rejects(view(card.url))
  db.exec('UPDATE cards SET expires=0')
  await assert.rejects(view(fresh.url))
  const active = (await lin.act(publish)).card
  admin(dir + '/bay', 'account', 'lin', 'suspend', 'review')
  await assert.rejects(view(active.url))
  admin(dir + '/bay', 'account', 'lin', 'restore', 'approved')
  await lin.act({ op: 'card-revoke' })
  await assert.rejects(view(active.url))
  await assert.rejects(su.act({ op: 'connect', code: active.url, to: 'lin', text: 'test' }))
})
test('membership and link possession alone cannot authorize messages, calls or calendar access', async (t) => {
  const { lin, su, dir } = await setup(t)
  const ref = await apply(lin, su)
  assert.equal(lin.state().links.su.state, 'incoming')
  assert.equal(su.state().links.lin.state, 'outgoing')
  assert.deepEqual(lin.state().events, [])
  for (const op of ['chat', 'invite', 'offer', 'grant']) {
    await assert.rejects(
      su.act({ op, to: 'lin', on: true, text: '未经授权', slot: '2099-02-02T10:00', ref }),
      { status: 403 },
    )
  }
  await assert.rejects(su.act({ op: 'approve-contact', to: 'lin', ref }))
  await assert.rejects(lin.act({ op: 'approve-contact', to: 'su', ref: randomUUID() }))
  // Even an enrolled sender bypassing their own client must not reach the recipient.
  const reg = read(dir + '/su/network.json'),
    creds = read(dir + '/su/su/key.json')
  const bad = {
    id: randomUUID(),
    at: Date.now(),
    type: 'chat',
    from: 'su',
    to: 'lin',
    text: 'bypassed client',
    session: ref,
  }
  const env = envelope(reg.users.lin, bad, creds.secret)
  await request(reg, creds, 'pine', 'send', { kind: 'message', from: 'su', to: 'lin', env })
  await lin.sync()
  assert.equal(lin.state().events.length, 0)
  const { caseId } = await lin.act({ op: 'report', to: 'su', ref, text: '不认识此人' })
  assert.equal(admin(dir + '/pine', 'cases', 'pine')[0].id, caseId)
  await lin.act({ op: 'decline-contact', ref, to: 'su' })
  await lin.sync()
  await su.sync()
  assert.equal(su.state().links.lin.state, 'declined')
  await assert.rejects(
    su.act({ op: 'connect', code: lin.state().card.url, to: 'lin', text: '重复申请' }),
    { status: 429 },
  )
})
test('approval and grants are independent, severing a link prevents queued content and stale approvals', async (t) => {
  const { lin, su } = await setup(t)
  const ref = await accept(lin, su)
  assert.equal(su.state().links.lin.state, 'accepted')
  assert.equal(lin.state().contacts.find((u) => u.id === 'su').allowed, false)
  await lin.act({ op: 'card-revoke' })
  await su.act({ op: 'chat', to: 'lin', text: 'first' })
  await su.sync()
  await lin.sync()
  assert.equal(lin.state().events[0].text, 'first')
  await su.act({ op: 'grant', to: 'lin', on: true })
  await lin.act({ op: 'grant', to: 'su', on: true })
  await su.act({ op: 'chat', to: 'lin', text: 'queued' })
  await su.act({ op: 'disconnect', to: 'lin', ref })
  await su.sync()
  await lin.sync()
  assert.equal(lin.state().events.length, 1)
  assert.equal(lin.state().links.su.state, 'closed')
  assert.equal(lin.state().contacts.find((u) => u.id === 'su').allowed, false)
  await assert.rejects(lin.act({ op: 'chat', to: 'su', text: 'closed' }))
  await assert.rejects(lin.act({ op: 'approve-contact', to: 'su', ref }))
})
test('revocation before delivery invalidates a request, withdrawal then re-application works', async (t) => {
  const { lin, su } = await setup(t)
  const { card } = await lin.act(publish)
  const { id } = await su.act({ op: 'connect', code: card.url, to: 'lin', text: 'test' })
  await lin.act({ op: 'card-revoke' })
  await su.sync()
  await lin.sync()
  assert.equal(lin.state().links.su, undefined)
  await su.act({ op: 'disconnect', to: 'lin', ref: id })
  await su.sync()
  await lin.sync()
  await accept(lin, su)
  assert.equal(lin.state().links.su.state, 'accepted')
})
test('migration retains identity and approved contacts but invalidates the old card', async (t) => {
  const { dir, lin, su, stop } = await setup(t)
  await accept(lin, su)
  const address = lin.state().address,
    url = lin.state().card.url
  await stop()
  const bay = dir + '/bay',
    pine = dir + '/pine'
  await federation(bay, 'transfer', 'lin', 'pine', dir + '/mail')
  await federation(pine, 'accept-transfer', dir + '/mail', 'ok')
  await federation(pine, 'receipt', 'lin', dir + '/ack')
  await federation(bay, 'finish-transfer', dir + '/ack')
  await federation(pine, 'directory', dir + '/new')
  await federation(dir + '/lin', 'bind', dir + '/new', pins.pine, 8801)
  const next = await start(dir)
  t.after(next.stop)
  const state = next.agents.lin.state()
  assert.equal(state.address, address)
  assert.equal(state.card, null)
  assert.equal(state.links.su.state, 'accepted')
  await assert.rejects(view(url))
})
test('an open pilot identity cannot be enrolled into the invitation-only network', async (t) => {
  const { dir } = await setup(t)
  const { fingerprint } = await federation(dir + '/other', 'init-person', 'other', '其他', 8910)
  await federation(dir + '/other', 'publish', dir + '/other.card')
  await assert.rejects(
    federation(dir + '/bay', 'enroll', dir + '/other.card', fingerprint, 'test'),
    /策略/,
  )
})
test('a new relationship cannot reopen the old appointment, grant or previously sent messages', async (t) => {
  const { lin, su, dir } = await setup(t)
  const old = await accept(lin, su)
  await lin.act({ op: 'grant', to: 'su', on: true })
  const { id } = await su.act({ op: 'invite', to: 'lin', text: 'old', slot: '2099-03-01T16:00' })
  await su.sync()
  await lin.sync()
  await su.act({ op: 'disconnect', to: 'lin', ref: old })
  await su.sync()
  await lin.sync()
  const next = await accept(lin, su)
  assert.notEqual(old, next)
  assert.equal(lin.state().tasks[0].state, 'cancel')
  await assert.rejects(lin.act({ op: 'accept', ref: id, to: 'su' }))
  assert.equal(lin.state().contacts.find((u) => u.id === 'su').allowed, false)
  const reg = read(dir + '/su/network.json'),
    creds = read(dir + '/su/su/key.json')
  const late = {
    id: randomUUID(),
    at: Date.now(),
    type: 'chat',
    from: 'su',
    to: 'lin',
    text: 'late',
    session: old,
  }
  const env = envelope(reg.users.lin, late, creds.secret)
  await request(reg, creds, 'pine', 'send', { kind: 'message', from: 'su', to: 'lin', env })
  await lin.sync()
  assert.equal(
    lin.state().events.some((e) => e.id === late.id),
    false,
  )
})
