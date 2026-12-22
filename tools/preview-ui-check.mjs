import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { mkdtempSync, rmSync } from 'node:fs'
import assert from 'node:assert/strict'
import { pilot, start } from './pilot.mjs'
import { read, dispatch } from '../lib/base.js'

const { JSDOM } = createRequire(import.meta.url)('jsdom')
process.env.LIAN_TEST_TRANSPORT = 'memory'
const dir = mkdtempSync(tmpdir() + '/lian-cards-ui-')
const pages = []
async function open(port, path, hash, script) {
  const get = async (name) => String((await dispatch(port, name, { method: 'GET' })).body)
  const { window: w } = new JSDOM(await get(path), {
    url: 'http://127.0.0.1:' + port + path + '#' + hash,
    runScripts: 'outside-only',
  })
  pages.push(w)
  const find = (s) => w.document.querySelector(s)
  const click = (s) => {
    assert.ok(find(s), s)
    find(s).click()
  }
  w.fetch = async (path, opt) => {
    const reply = await dispatch(port, path, opt)
    return { ok: reply.status === 200, json: async () => JSON.parse(reply.body) }
  }
  w.alert = (m) => {
    throw Error(m)
  }
  w.HTMLDialogElement.prototype.showModal = function () {
    this.open = true
  }
  w.HTMLDialogElement.prototype.close = function () {
    this.open = false
    this.dispatchEvent(new w.Event('close'))
  }
  w.eval(await get(script))
  await tick()
  return {
    w,
    find,
    click,
    submit: async () => {
      find('dialog form').requestSubmit()
      await tick()
    },
  }
}
const tick = () => new Promise((r) => setTimeout(r, 65))
const personal = (id, port) =>
  open(port, '/', read(dir + '/' + id + '/' + id + '/key.json').token, '/app.js')
await pilot(dir, 8800, 'invite')
const { agents, stop } = await start(dir)
try {
  const lin = await personal('lin', 8810),
    su = await personal('su', 8811)
  assert.equal(lin.find('#composer').hidden, true)
  lin.click('#thread [data-a=identity]')
  lin.click('dialog [data-a=publish]')
  lin.find('[name=bio]').value = '聊聊 <b>设计</b>'
  await lin.submit()
  const url = new URL(lin.find('#share').value)
  const visitor = await open(8800, url.pathname, url.hash.slice(1), '/card.js')
  assert.equal(visitor.find('#bio').textContent, '聊聊 <b>设计</b>')
  assert.equal(visitor.find('#bio b'), null)
  assert.equal(visitor.find('#name').textContent, '林澈')
  lin.click('dialog [data-a=close]')
  su.click('#thread [data-a=add-contact]')
  su.find('[name=code]').value = url.href
  await su.submit()
  assert.equal(su.find('dialog p b'), null)
  su.find('dialog [name=text]').value = '一起看展'
  await su.submit()
  await agents.su.sync()
  await agents.lin.sync()
  await lin.w.eval('refresh()')
  assert.match(lin.find('#request').textContent, /一起看展/)
  assert.equal(lin.find('#composer').hidden, true)
  lin.click('[data-a=approve-contact]')
  await tick()
  await agents.lin.sync()
  await agents.su.sync()
  await su.w.eval('refresh()')
  assert.equal(su.find('#composer').hidden, false)
  assert.equal(lin.find('[role=switch]').getAttribute('aria-checked'), 'false')
  su.find('#draft').value = 'hello'
  su.find('#composer').requestSubmit()
  await tick()
  await agents.su.sync()
  await agents.lin.sync()
  await lin.w.eval('refresh()')
  assert.match(lin.find('#thread').textContent, /hello/)
  lin.click('[data-a=apps]')
  lin.click('[data-a=app-create]')
  lin.find('[name=name]').value = '日程助手'
  lin.click('input[name="chat:read"]')
  await lin.submit()
  const grant = lin.find('#app-token').value
  assert.match(grant, /^app_/)
  const session = () =>
    dispatch(8810, '/client/v1/session', {
      method: 'GET',
      headers: { authorization: 'Bearer ' + grant },
    })
  assert.equal((await session()).status, 200)
  lin.click('dialog [data-a=close]')
  assert.equal(lin.find('#app-token'), null)
  lin.click('[data-a=apps]')
  lin.click('[data-a=app-revoke]')
  await lin.submit()
  assert.equal((await session()).status, 403)
  assert.match(lin.find('dialog').textContent, /已撤销/)
  lin.click('dialog [data-a=close]')
  console.log('应用签发、令牌仅显示一次和撤销 DOM 检查通过')
  lin.click('#contact-tools [data-a=identity]')
  lin.click('[data-a=revoke]')
  await lin.submit()
  const gone = await open(8800, url.pathname, url.hash.slice(1), '/card.js')
  assert.equal(gone.find('#profile').hidden, true)
  assert.match(gone.find('#status').textContent, /暂不可用/)
  console.log('名片访客页、两人申请、审批、私聊和撤销 DOM 检查通过')
} finally {
  for (const w of pages) w.close()
  await stop()
  rmSync(dir, { recursive: true, force: true })
}
