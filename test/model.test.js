import test from 'node:test'
import assert from 'node:assert/strict'
import { askModel, checkModels, models } from '../lib/model.js'

test('model diagnostics use only synthetic notes and validate the selected model response', async (t) => {
  process.env.LIAN_MODEL = ' test '
  process.env.LIAN_MODELS = 'test,verbose,broken,offline'
  process.env.LIAN_MODEL_PORT = '11431'
  const sent = []
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    assert.equal(url, 'http://127.0.0.1:11431/v1/chat/completions')
    assert.equal(opts.redirect, 'error')
    assert.deepEqual(opts.headers, { 'content-type': 'application/json' })
    const body = JSON.parse(opts.body)
    const input = JSON.parse(body.messages[1].content)
    assert.match(input.notes, /^测试会议的签到码为 [a-f0-9]{8}。$/)
    sent.push(body.model)
    if (body.model === 'offline') throw Error('connection refused')
    if (body.model === 'broken') return new Response('<html>')
    const content = body.model === 'test' ? input.notes.slice(-9, -1) : '无匹配'
    return Response.json({ choices: [{ message: { content } }] })
  })
  const report = await checkModels()
  assert.equal(report.ok, false)
  assert.deepEqual(sent, models())
  assert.deepEqual(
    report.results.map((r) => r.status),
    ['ok', 'unexpected-answer', 'invalid-response', 'unavailable'],
  )
  assert.doesNotMatch(JSON.stringify(report), /签到码|无匹配/)
  await assert.rejects(askModel('not-listed', 'private', 'secret'), /未配置/)
  process.env.LIAN_MODEL_PORT = '11431/ignored'
  await assert.rejects(askModel('test', 'private', 'secret'), /端口/)
  assert.equal(sent.length, 4)
})
