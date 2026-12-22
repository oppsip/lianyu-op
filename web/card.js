const el = (id) => document.getElementById(id)
const code = location.hash.slice(1)
const service = { message: '私信交流', meeting: '预约洽谈', both: '私信交流 · 预约洽谈' }
async function load() {
  try {
    const response = await fetch('/v1/card', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code }),
    })
    if (!response.ok) throw Error()
    const profile = await response.json()
    for (const id of ['name', 'domain', 'bio', 'address']) el(id).textContent = profile[id]
    el('avatar').textContent = profile.name.slice(-2)
    el('service').textContent = service[profile.service]
    el('profile').hidden = false
    el('status').textContent = '有效期至 ' + new Date(profile.expires).toLocaleString('zh-CN')
    el('copy').onclick = async () => {
      try {
        await navigator.clipboard.writeText(code)
        el('copy').textContent = '已复制邀请码'
      } catch {
        el('manual').hidden = false
        el('manual').value = code
        el('manual').select()
      }
    }
  } catch {
    el('profile').hidden = true
    el('status').textContent = '名片暂不可用，请检查链接或向对方索取新名片。'
  }
}
window.addEventListener('hashchange', () => location.reload())
window.addEventListener('pageshow', (e) => {
  if (e.persisted) load()
})
load()
