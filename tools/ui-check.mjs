import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { mkdtempSync, rmSync } from 'node:fs'
import assert from 'node:assert/strict'
import { init, run, seed, admin } from '../lib/network.js'
import { read, dispatch } from '../lib/base.js'
const { JSDOM } = createRequire(import.meta.url)('jsdom')
process.env.LIAN_TEST_TRANSPORT = 'memory'
const dir = mkdtempSync(tmpdir() + '/lian-dom-')
init(dir)
const net = await run(dir)
const get = async (path) => String((await dispatch(8410, path, { method: 'GET' })).body)
const token = read(dir + '/lin/key.json').token
const dom = new JSDOM(await get('/'), {
  url: 'http://127.0.0.1:8410/#' + token,
  runScripts: 'outside-only',
})
const win = dom.window
const find = (s) => win.document.querySelector(s)
const tick = () => new Promise((r) => setTimeout(r, 60))
try {
  await seed(net.agents)
  win.fetch = async (path, opt) => {
    const reply = await dispatch(8410, path, opt)
    return { ok: reply.status === 200, json: async () => JSON.parse(reply.body) }
  }
  win.HTMLDialogElement.prototype.showModal = function () {
    this.open = true
  }
  win.HTMLDialogElement.prototype.close = function () {
    this.open = false
  }
  win.eval(await get('/app.js'))
  await tick()
  assert.match(find('#peer').textContent, /苏遥/)
  find('[data-a=accept]').click()
  await tick()
  assert.match(find('.appointment').textContent, /已确认预约/)
  find('#draft').value = '<img onerror="x">'
  find('#composer').requestSubmit()
  await tick()
  assert.equal(find('#thread img'), null)
  assert.match(find('#thread').textContent, /img onerror/)
  find('[data-a=grant]').click()
  find('dialog form').requestSubmit()
  await tick()
  assert.equal(find('[role=switch]').getAttribute('aria-checked'), 'true')
  find('[data-a=vault]').click()
  find('dialog textarea').value = '笔记'
  find('dialog form').requestSubmit()
  await tick()
  assert.equal(net.agents.lin.state().notes, '笔记')
  const incoming = net.agents.lin.state().events.find((e) => e.type === 'chat' && e.from === 'su')
  const { caseId } = await net.agents.lin.act({ op: 'report', to: 'su', ref: incoming.id, text: 'test' })
  await win.eval('refresh()')
  admin(dir, 'review', 'pine', caseId, '已复核')
  find('[data-a=network]').click()
  find('[data-a=reports]').click()
  find('[data-a=case-status]').click()
  await tick()
  assert.match(find('dialog').textContent, /已复核/)
  find('dialog [data-a=close]').click()
  find('[data-k=chen]').click()
  assert.match(find('#peer').textContent, /陈之南/)
  find('#query').value = '苏遥'
  find('#query').dispatchEvent(new win.Event('input'))
  assert.equal(win.document.querySelectorAll('#people button').length, 1)
  console.log('DOM interaction checks passed')
} finally {
  win.close()
  await net.stop()
  rmSync(dir, { recursive: true, force: true })
}
