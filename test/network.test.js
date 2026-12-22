import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync, cpSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { init, run, admin, seed } from '../lib/network.js'
import { post, read, dispatch, signed } from '../lib/base.js'
import { store, request } from '../lib/operator.js'
import { schedule } from '../lib/agent.js'

process.env.LIAN_TEST_TRANSPORT = 'memory'
delete process.env.LIAN_MODEL
const root = mkdtempSync(tmpdir() + '/lian-test-')
init(root + '/fixture')
test.after(() => rmSync(root, { recursive: true, force: true }))
async function setup(t, ids) {
  const dir = mkdtempSync(root + '/run-')
  cpSync(root + '/fixture', dir, { recursive: true })
  const login = (id) => read(dir + '/' + id + '/key.json')
  const reg = () => read(dir + '/network.json')
  const api = (id, input) => post(reg().users[id].port, '/api/action', input, login(id).token)
  const net = await run(dir, ids)
  t.after(net.stop)
  return { ...net, ...net.agents, reg, login, dir, api }
}
const slot = '2095-12-21T15:00'
const invite = { op: 'invite', to: 'su', text: 'review', slot }

test('demo, private login, static client assets, input boundaries', async (t) => {
  const { agents, lin, api, login } = await setup(t)
  await seed(agents)
  assert.equal(lin.state().tasks[0].from, 'su')
  for (const path of ['/', '/app.js', '/style.css'])
    assert.equal((await dispatch(8410, path, { method: 'GET' })).status, 200)
  assert.equal((await dispatch(8410, '/api/state', { method: 'GET' })).status, 401)
  assert.equal(
    (
      await dispatch(8410, '/api/state', {
        method: 'GET',
        headers: { authorization: 'Bearer ' + login('lin').token, origin: 'https://bad.example' },
      })
    ).status,
    403,
  )
  await assert.rejects(api('su', { op: 'available', to: 'lin' }))
  await assert.rejects(api('su', { op: 'chat', text: 'x', to: 'constructor' }))
  await assert.rejects(api('lin', { ...invite, slot: '2095-02-31T15:00' }))
})
test('federation rejects wrong keys, reused requests, sender spoofing and untrusted relay', async (t) => {
  const { reg, login } = await setup(t)
  const msg = { v: 1, at: Date.now(), node: 'bay', action: 'pull', nonce: 'nonce', value: { after: 0 } }
  const payload = { actor: 'lin', packet: signed(login('lin').secret, msg) }
  await post(8400, '/v1', payload)
  await assert.rejects(post(8400, '/v1', payload), /重复/)
  await assert.rejects(
    post(8400, '/v1', { ...payload, packet: signed(login('su').secret, msg) }),
    /签名/,
  )
  await assert.rejects(request(reg(), login('lin'), 'bay', 'send', { from: 'lu', to: 'lin' }), /来源/)
  await assert.rejects(
    request(reg(), login('pine'), 'bay', 'relay', { from: 'chen', to: 'lin' }),
    /来源/,
  )
})
test('offline mailbox, at-rest privacy, tampered envelope quarantine, deduplication', async (t) => {
  const { lin, dir } = await setup(t, ['lin', 'bay', 'pine'])
  const secret = 'private-do-not-share'
  await lin.act({ op: 'notes', text: secret, busy: [slot] })
  assert.equal((await lin.act({ op: 'ask', text: 'private' })).answer, secret)
  await lin.act({ op: 'chat', to: 'su', text: 'private-message-123' })
  await lin.sync()
  const db = store(dir, 'pine')
  const row = db.prepare('SELECT * FROM inbox').get()
  assert.ok(!row.payload.includes('private'))
  const insert = db.prepare('INSERT OR IGNORE INTO inbox(recipient,sender,id,payload) VALUES(?,?,?,?)')
  assert.equal(insert.run('su', 'lin', row.id, row.payload).changes, 0)
  insert.run('su', 'lin', 'bad', JSON.stringify({ ...JSON.parse(row.payload), id: 'bad', data: 'no' }))
  db.close()
  const other = await run(dir, ['su'])
  t.after(other.stop)
  await other.agents.su.sync()
  const state = other.agents.su.state()
  assert.equal(state.events.length, 1)
  assert.equal(state.events[0].text, 'private-message-123')
  assert.ok(!JSON.stringify(state).includes(secret))
  assert.match(state.audit[0].label, /隔离/)
  for (const suffix of ['', '-wal'])
    assert.ok(!readFileSync(dir + '/lin/personal.sqlite' + suffix).includes(secret))
})
test('manual booking, automatic hints respect grant, busy, revocation and participant binding', async (t) => {
  const { su, lin, chen } = await setup(t)
  await su.act({ op: 'notes', text: '私人事项', busy: [slot] })
  await su.act({ op: 'grant', to: 'lin', on: true })
  const { id: ref } = await lin.act(invite)
  await lin.sync()
  await su.sync()
  await lin.sync()
  assert.equal(lin.state().tasks[0].hint, 'busy')
  assert.equal(lin.state().tasks[0].state, 'pending')
  await assert.rejects(su.act({ op: 'accept', ref, to: 'lin' }), /冲突/)
  await assert.rejects(chen.act({ op: 'accept', ref, to: 'lin' }))
  await su.act({ op: 'decline', ref, to: 'lin' })
  await su.sync()
  await lin.sync()
  assert.equal(lin.state().tasks[0].state, 'decline')
  await su.act({ op: 'grant', to: 'lin', on: false })
  const { id } = await lin.act({ ...invite, slot: '2095-12-21T16:00' })
  await lin.sync()
  await su.sync()
  assert.equal(su.state().events.at(-1).type, 'invite')
  await su.act({ op: 'accept', ref: id, to: 'lin' })
  await assert.rejects(su.act({ op: 'accept', ref: id, to: 'lin' }))
  await su.sync()
  await lin.sync()
  assert.equal(lin.state().tasks[1].state, 'accept')
})
test('concurrent cancel and accept converge', () => {
  const a = { id: 'a', type: 'invite', from: 'su', to: 'lin' }
  const b = { type: 'cancel', ref: 'a', from: 'su', to: 'lin' }
  const c = { type: 'accept', ref: 'a', from: 'lin', to: 'su' }
  assert.equal(schedule([a, b, c])[0].state, 'cancel')
  assert.deepEqual(schedule([a, c, b]), schedule([a, b, c]))
})
test('cross-node signed report, review, account sanctions, local block and node shutdown', async (t) => {
  const { lin, su, dir } = await setup(t)
  const { id } = await lin.act({ op: 'chat', to: 'su', text: 'spam' })
  await lin.act({ op: 'chat', to: 'su', text: 'unrelated' })
  await lin.sync()
  await su.sync()
  const { caseId } = await su.act({ op: 'report', ref: id, text: '投诉', to: 'lin' })
  await assert.rejects(su.act({ op: 'report', ref: id, text: '投诉', to: 'lu' }))
  const cases = admin(dir, 'cases', 'bay')
  assert.match(cases[0].proof, /spam/)
  assert.doesNotMatch(cases[0].proof, /unrelated/)
  admin(dir, 'review', 'bay', caseId, 'confirmed')
  assert.equal(admin(dir, 'cases', 'bay')[0].decision, 'confirmed')
  admin(dir, 'account', 'lin', 'suspend', 'spam')
  await assert.rejects(lin.act(invite), /受限/)
  const appeal = await lin.act({ op: 'appeal', text: '请复核' })
  admin(dir, 'review', 'bay', appeal.caseId, '解除限制')
  assert.equal((await lin.act({ op: 'decisions' }))[0].decision, '解除限制')
  admin(dir, 'account', 'lin', 'restore', 'appeal')
  await su.act({ op: 'block', to: 'lin', on: true })
  await lin.act(invite)
  await lin.sync()
  await su.sync()
  assert.equal(su.state().tasks.length, 0)
  admin(dir, 'node', 'pine', 'off')
  await su.sync()
  assert.equal(su.state().online, false)
})
test('outbox retries after outage, mailbox migration retains identity and unread mail', async (t) => {
  const { lin, dir, reg } = await setup(t, ['bay', 'lin'])
  const before = reg().users.su.pub
  await lin.act(invite)
  await lin.sync()
  assert.equal(lin.state().events[0].status, 'queued')
  const pine = await run(dir, ['pine'])
  await lin.sync()
  assert.equal(lin.state().events[0].status, 'sent')
  await pine.stop()
  admin(dir, 'move', 'su', 'lake')
  assert.equal(reg().users.su.pub, before)
  const dest = await run(dir, ['lake', 'su'])
  t.after(dest.stop)
  await dest.agents.su.sync()
  assert.equal(dest.agents.su.state().tasks.length, 1)
  await lin.act({ op: 'chat', text: 'after', to: 'su' })
  await lin.sync()
  await dest.agents.su.sync()
  assert.equal(dest.agents.su.state().events.at(-1).text, 'after')
})
test('PBX token grants only transcript ingestion', async (t) => {
  const { lin, login } = await setup(t)
  const token = login('lin').pbx
  const data = { text: '我是小李。请给我回电。', caller: '小李' }
  await assert.rejects(post(8410, '/v1/voicemail', data))
  await assert.rejects(post(8410, '/api/action', { op: 'notes', text: 'x', busy: [] }, token))
  await post(8410, '/v1/voicemail', data, token)
  assert.deepEqual(lin.state().calls[0].todo, ['请给我回电'])
})

test('personal archive restores notes, message history and identity, rotates credentials', async (t) => {
  const { archive } = await import('../lib/archive.js')
  const { dir, lin, stop, login } = await setup(t, ['lin', 'bay'])
  const original = login('lin')
  await lin.act({ op: 'notes', text: 'secret archive', busy: [slot] })
  await lin.act({ op: 'chat', to: 'su', text: 'offline' })
  await stop()
  const pass = 'a long passphrase for test'
  archive(dir, 'backup', 'lin', dir + '/backup', pass)
  assert.ok(!readFileSync(dir + '/backup').includes('secret archive'))
  const dest = mkdtempSync(root + '/restore-')
  cpSync(dir + '/network.json', dest + '/network.json')
  assert.throws(() => archive(dest, 'restore', 'lin', dir + '/backup', pass + 'wrong'))
  archive(dest, 'restore', 'lin', dir + '/backup', pass)
  const fresh = read(dest + '/lin/key.json')
  assert.notEqual(fresh.token, original.token)
  assert.equal(fresh.secret, original.secret)
  const next = await run(dest, ['lin'])
  t.after(next.stop)
  assert.equal(next.agents.lin.state().notes, 'secret archive')
  assert.equal(next.agents.lin.state().events[0].text, 'offline')
})

test('inbound AGI requires consent, sends transcript to the personal node and removes recording', async (t) => {
  const { agi } = await import('../tools/voicemail.mjs')
  const { PassThrough } = await import('node:stream')
  const { writeFileSync, existsSync } = await import('node:fs')
  const { lin, login } = await setup(t, ['lin'])
  for (const consent of [0, 1]) {
    const input = new PassThrough()
    input.write('agi_callerid: 1001\n\n')
    let saved
    const output = {
      write(cmd) {
        if (cmd.startsWith('RECORD')) {
          saved = cmd.split(' ')[2] + '.wav'
          writeFileSync(saved, 'fixture')
        }
        input.write('200 result=' + (cmd.startsWith('GET') ? consent : 0) + '\n')
      },
    }
    await agi(input, output, { port: 8410, token: login('lin').pbx }, async () => '请回电')
    assert.equal(lin.state().calls.length, consent)
    if (consent) {
      assert.equal(lin.state().calls[0].caller, '1001')
      assert.equal(existsSync(saved), false)
    } else assert.equal(saved, undefined)
  }
})

test('model access is explicit, sends only the notes and question, and cannot dispatch actions', async (t) => {
  const { lin } = await setup(t)
  const original = globalThis.fetch
  t.after(() => {
    globalThis.fetch = original
    delete process.env.LIAN_MODEL
  })
  process.env.LIAN_MODEL = 'mock'
  await lin.act({ op: 'notes', text: 'project notes', busy: [slot] })
  await lin.act({ op: 'call', caller: 'x', text: 'sensitive call' })
  let body
  globalThis.fetch = async (url, options) => {
    assert.match(url, /^http:\/\/127\.0\.0\.1:/)
    body = options.body
    return Response.json({
      choices: [{ message: { content: '{"op":"chat","to":"su","text":"unexpected"}' } }],
    })
  }
  const result = await lin.act({ op: 'ask', text: 'question' })
  assert.match(body, /project notes/)
  assert.ok(!body.includes(slot) && !body.includes('sensitive call'))
  assert.match(result.answer, /unexpected/)
  assert.equal(lin.state().events.length, 0)
})
