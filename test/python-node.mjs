// JSON-lines adapter for the isolated Python SDK test. Stdio stays inside the test runner.
import { createInterface } from 'node:readline'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { pilot, start } from '../tools/pilot.mjs'
import { connect } from '../tools/ecosystem.mjs'
import { dispatch } from '../lib/base.js'

process.env.LIAN_TEST_TRANSPORT = 'memory'
const root = mkdtempSync(tmpdir() + '/lian-python-')
let net
try {
  await pilot(root, 8800, 'invite')
  net = await start(root)
  const { lin, su } = net.agents
  await connect(lin, su)
  const { token } = await lin.act({
    op: 'app-issue',
    name: 'Python',
    days: 1,
    peer: 'su',
    scopes: ['chat:read', 'chat:send'],
  })
  console.log(JSON.stringify({ token }))
  for await (const line of createInterface({ input: process.stdin })) {
    const { path, ...options } = JSON.parse(line)
    const reply = await dispatch(8810, path, options)
    await lin.sync()
    await su.sync()
    console.log(JSON.stringify({ status: reply.status, body: reply.body }))
  }
} finally {
  if (net) await net.stop()
  rmSync(root, { recursive: true, force: true })
}
