import test from 'node:test'
import assert from 'node:assert/strict'
import tls from 'node:tls'
import https from 'node:https'
import { duplexPair } from 'node:stream'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { pilot, start } from '../tools/pilot.mjs'
import { dispatch, read, write } from '../lib/base.js'
import { admin } from '../lib/network.js'
import { federation } from '../lib/federation.js'

process.env.LIAN_TEST_TRANSPORT = 'memory'
async function fixture(t) {
  const root = mkdtempSync(tmpdir() + '/lian-check-')
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const pins = await pilot(root, 8800, 'invite')
  const bay = root + '/bay',
    pine = root + '/pine'
  const net = await start(root, ['bay', 'pine'])
  t.after(net.stop)
  const check = (mode) => federation(bay, 'check-peers', mode)
  return { root, pins, bay, pine, check }
}

test('check active partners by signed content, tolerate unrelated revision changes, respect quarantine', async (t) => {
  const { root, pins, bay, pine, check } = await fixture(t)
  const first = await check()
  assert.equal(first.ok, true)
  assert.notEqual(first.peers[0].acceptedRevision, first.peers[0].remoteRevision)
  assert.equal((await check('https')).peers[0].status, 'https-required')
  const legacy = await federation(bay, 'probe', 'pine')
  assert.equal(Object.hasOwn(legacy, 'membership'), false)
  const original = read(pine + '/network.json')
  write(pine + '/network.json', { ...original, revision: first.peers[0].acceptedRevision - 1 })
  assert.equal((await check()).peers[0].status, 'revision-rollback')
  write(pine + '/network.json', original)
  admin(pine, 'account', 'su', 'suspend', 'test')
  assert.equal((await check()).peers[0].status, 'roster-mismatch')
  await federation(pine, 'publish', root + '/update')
  await federation(bay, 'trust', root + '/update', pins.pine, 8801)
  assert.equal((await check()).ok, true)
  admin(pine, 'node', 'bay', 'off')
  assert.equal((await check()).peers[0].status, 'denied')
  admin(bay, 'node', 'pine', 'off')
  const disabled = await check()
  assert.equal(disabled.peers[0].status, 'disabled')
  assert.equal(disabled.ok, false)
})

test('HTTPS probes verify certificate, host, signed receipt and published policy over a TLS stream', async (t) => {
  const { root, bay, pine, pins, check } = await fixture(t)
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '1',
      '-subj',
      '/CN=pine.test',
      '-addext',
      'subjectAltName=DNS:pine.test',
      '-keyout',
      root + '/key.pem',
      '-out',
      root + '/cert.pem',
    ],
    { stdio: 'ignore' },
  )
  const cert = readFileSync(root + '/cert.pem')
  const key = readFileSync(root + '/key.pem')
  write(root + '/policy', {
    operator: '运营机构',
    contact: 'admin@pine.test',
    hours: 48,
    terms: 'https://pine.test/terms',
  })
  await federation(pine, 'policy', root + '/policy')
  assert.equal((await check()).peers[0].status, 'roster-mismatch')
  await federation(pine, 'publish', root + '/new')
  await federation(bay, 'trust', root + '/new', pins.pine, 'https://pine.test')
  let tamper = false,
    trusted = true,
    requests = 0
  const proxy = https.createServer({ cert, key }, async (req, res) => {
    requests++
    assert.equal(req.url, '/v1')
    assert.equal(req.method, 'POST')
    assert.equal(req.headers.host, 'pine.test')
    assert.equal(req.headers.authorization, undefined)
    let body = ''
    for await (const part of req) body += part
    const reply = await dispatch(8801, '/v1', {
      body,
      headers: { 'content-type': req.headers['content-type'] },
    })
    res.writeHead(reply.status, { 'Content-Type': 'application/json', Connection: 'close' })
    const data = JSON.parse(reply.body)
    if (tamper) data.body += ' '
    res.end(JSON.stringify(data))
  })
  // Replace only the dial operation. The fetch client and HTTPS server still
  // perform TLS negotiation, hostname verification and HTTP framing.
  // The operators remain in memory, while the HTTPS client uses the stream below.
  delete process.env.LIAN_TEST_TRANSPORT
  t.after(() => {
    process.env.LIAN_TEST_TRANSPORT = 'memory'
  })
  const connect = tls.connect
  const sockets = []
  t.after(() => sockets.forEach((s) => s.destroy()))
  t.mock.method(tls, 'connect', (options) => {
    const [a, b] = duplexPair()
    proxy.emit('connection', b)
    const socket = connect({ ...options, socket: a, session: undefined, ca: trusted ? cert : [] })
    sockets.push(socket, a, b)
    return socket
  })
  assert.equal((await check('https')).peers[0].status, 'ok')
  tamper = true
  assert.equal((await check('https')).peers[0].status, 'invalid-receipt')
  trusted = false
  assert.equal((await check('https')).peers[0].status, 'tls-error')
  trusted = true
  const reg = read(bay + '/network.json')
  reg.nodes.pine.origin = 'https://other.test'
  write(bay + '/network.json', reg)
  assert.equal((await check('https')).peers[0].status, 'tls-error')
  assert.equal(requests, 2)
})
