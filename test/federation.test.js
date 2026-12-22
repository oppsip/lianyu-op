import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, cpSync, readdirSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { read, write, signed } from '../lib/base.js'
import { federation as cmd } from '../lib/federation.js'
import { admin, run } from '../lib/network.js'
import { endpoint } from '../lib/roster.js'
import { pilot, start } from '../tools/pilot.mjs'

process.env.LIAN_TEST_TRANSPORT = 'memory'
const root = mkdtempSync(tmpdir() + '/lian-sites-')
test.after(() => rmSync(root, { recursive: true, force: true }))
const template = root + '/fixture'
const pins = await pilot(template)
function dirs() {
  const dir = mkdtempSync(root + '/case-')
  cpSync(template, dir, { recursive: true })
  return { dir, bay: dir + '/bay', pine: dir + '/pine', lin: dir + '/lin', su: dir + '/su' }
}
const reg = (folder) => read(folder + '/network.json')
test('separate trust roots, no private keys or forwarded routes exported', async () => {
  const { dir, bay, lin, pine } = dirs()
  for (const id of Object.keys(pins)) {
    assert.deepEqual(
      readdirSync(dir + '/' + id).filter((name) =>
        existsSync(dir + '/' + id + '/' + name + '/key.json'),
      ),
      [id],
    )
    assert.doesNotMatch(
      readFileSync(dir + '/' + id + '.card', 'utf8'),
      /PRIVATE KEY|port|token|reference|vault|pbx|origin/,
    )
  }
  await cmd(bay, 'publish', bay + '.new')
  const body = JSON.parse(read(bay + '.new').body)
  assert.deepEqual(Object.keys(body.users), ['lin'])
  assert.deepEqual(Object.keys(body.nodes), ['bay'])
  await assert.rejects(run(bay, ['lin']), /非本地/)
  assert.throws(() => admin(lin, 'account', 'lin', 'suspend', 'bad'))
  assert.throws(() => admin(bay, 'cases', 'pine'))
  assert.throws(() => admin(bay, 'account', 'su', 'suspend', 'bad'))
  await assert.rejects(cmd(bay, 'trust', pine + '.card', pins.bay, 8601), /指纹/)
  await assert.rejects(cmd(bay, 'trust', pine + '.card', pins.pine, 8601), /版本过旧/)
  await assert.rejects(cmd(lin, 'bind', bay + '.dir', pins.pine, 8600), /指纹/)
  assert.deepEqual(endpoint('https://example.test'), { origin: 'https://example.test' })
  for (const bad of ['https://x.test/path', 'http://x.test', 'https://user@x.test', '0', '65536'])
    assert.throws(() => endpoint(bad))
})
test('enrollment proof, tampering, malicious member replacements, owner validation', async () => {
  const { bay, lin, pine } = dirs()
  const before = reg(bay)
  const { secret } = read(pine + '/pine/key.json')
  const card = read(pine + '.card')
  const data = JSON.parse(card.body)
  data.revision += 1
  write(pine + '.bad', { ...card, body: JSON.stringify(data) })
  await assert.rejects(cmd(bay, 'trust', pine + '.bad', pins.pine, 8601), /签名/)
  data.users.su.box = reg(lin).users.lin.box
  write(pine + '.bad', signed(secret, data))
  await assert.rejects(cmd(bay, 'trust', pine + '.bad', pins.pine, 8601), /身份密钥/)
  data.users.su.home = 'bay'
  write(pine + '.bad', signed(secret, data))
  await assert.rejects(cmd(bay, 'trust', pine + '.bad', pins.pine, 8601), /越权/)
  await assert.rejects(cmd(bay, 'enroll', lin + '.card', pins.lin), /核验/)
  await assert.rejects(cmd(bay, 'enroll', lin + '.card', pins.lin, 'duplicate'), /冲突/)
  assert.deepEqual(reg(bay), before)
})
test('signed probes, membership refresh, unilateral quarantine, restore, outbox restart', async (t) => {
  const { dir, bay, pine, lin } = dirs()
  let local = await start(dir, ['bay', 'lin'])
  const first = local.agents.lin
  await first.act({ op: 'chat', to: 'su', text: 'queued' })
  await first.sync()
  assert.equal(first.state().events[0].status, 'queued')
  await local.stop()
  local = await start(dir)
  t.after(local.stop)
  const { lin: a, su: b } = local.agents
  await a.sync()
  await b.sync()
  assert.equal(b.state().events[0].text, 'queued')
  assert.equal((await cmd(pine, 'probe', 'bay')).id, 'bay')
  admin(bay, 'node', 'pine', 'off')
  await assert.rejects(cmd(pine, 'probe', 'bay'), /未准入/)
  await a.sync()
  assert.equal(a.state().contacts.find((c) => c.id === 'su').active, false)
  await assert.rejects(a.act({ op: 'chat', to: 'su', text: 'blocked' }))
  await b.act({ op: 'chat', to: 'lin', text: 'blocked' })
  await b.sync()
  assert.equal(b.state().events.at(-1).status, 'failed')
  admin(bay, 'node', 'pine', 'on')
  await a.sync()
  assert.equal(a.state().contacts.find((c) => c.id === 'su').active, true)
  assert.equal(reg(lin).revision, reg(bay).revision)
  await assert.rejects(cmd(lin, 'bind', bay + '.dir', pins.bay, 8600), /旧版/)
  admin(pine, 'account', 'su', 'suspend', 'test')
  await cmd(pine, 'publish', pine + '.new')
  await cmd(bay, 'trust', pine + '.new', pins.pine, 8601)
  await a.sync()
  assert.equal(a.state().contacts.find((c) => c.id === 'su').suspended, true)
})
test('reports disclose one message and return the decision only to the reporter', async (t) => {
  const { dir, pine } = dirs()
  const net = await start(dir)
  t.after(net.stop)
  const { lin, su } = net.agents
  const { id } = await su.act({ op: 'chat', to: 'lin', text: 'evidence' })
  await su.act({ op: 'chat', to: 'lin', text: 'private' })
  await su.sync()
  await lin.sync()
  const { caseId } = await lin.act({ op: 'report', to: 'su', ref: id, text: 'test' })
  const query = { op: 'case-status', to: 'su', ref: caseId }
  assert.equal((await lin.act(query)).decision, null)
  assert.doesNotMatch(admin(pine, 'cases', 'pine')[0].proof, /private/)
  admin(pine, 'review', 'pine', caseId, 'resolved')
  assert.equal((await lin.act(query)).decision, 'resolved')
  await assert.rejects(su.act({ ...query, to: 'lin' }), /无权/)
})
test('offline transfer preserves unread mail and grants, rejects replay and stale personal binding', async (t) => {
  const { dir, bay, pine, su } = dirs()
  const initial = await start(dir)
  const old = reg(su).users.su
  await initial.agents.su.act({ op: 'grant', to: 'lin', on: true })
  await initial.stop()
  const sender = await start(dir, ['lin', 'bay', 'pine'])
  await sender.agents.lin.act({ op: 'chat', text: 'unread', to: 'su' })
  await sender.agents.lin.sync()
  await sender.stop()
  const file = dir + '/mail'
  await cmd(pine, 'transfer', 'su', 'bay', file)
  assert.doesNotMatch(readFileSync(file, 'utf8'), /unread|PRIVATE KEY/)
  await assert.rejects(cmd(bay, 'accept-transfer', file), /核验/)
  await cmd(bay, 'accept-transfer', file, 'T001')
  await assert.rejects(cmd(bay, 'accept-transfer', file, 'T001'), /失效/)
  assert.equal(reg(pine).users.su.home, 'pine')
  assert.ok(reg(pine).pending.su)
  await cmd(bay, 'receipt', 'su', dir + '/receipt')
  const receipt = read(dir + '/receipt')
  write(dir + '/bad-ack', { ...receipt, body: receipt.body + ' ' })
  await assert.rejects(cmd(pine, 'finish-transfer', dir + '/bad-ack'), /签名/)
  assert.equal(reg(pine).users.su.home, 'pine')
  await cmd(pine, 'finish-transfer', dir + '/receipt')
  await assert.rejects(cmd(pine, 'finish-transfer', dir + '/receipt'), /无待确认/)
  assert.equal(reg(pine).users.su.home, 'bay')
  await cmd(bay, 'directory', bay + '.after')
  await cmd(su, 'bind', bay + '.after', pins.bay, 8600)
  await assert.rejects(cmd(su, 'bind', pine + '.dir', pins.pine, 8601), /迁移版本/)
  assert.equal(reg(su).users.su.pub, old.pub)
  const next = await start(dir, ['lin', 'bay', 'su'])
  t.after(next.stop)
  await next.agents.su.sync()
  const state = next.agents.su.state()
  assert.deepEqual(
    state.events.map((e) => e.text),
    ['unread'],
  )
  assert.equal(state.contacts.find((c) => c.id === 'lin').allowed, true)
  await next.agents.lin.sync()
  assert.equal(next.agents.lin.state().contacts.find((c) => c.id === 'su').home, 'bay')
})
