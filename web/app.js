const $ = (s) => document.querySelector(s)
const esc = (v) =>
  String(v).replace(
    /[&<>"']/g,
    (k) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[k],
  )
const icon = (n) => `<svg aria-hidden="true"><use href="#icon-${n}"/></svg>`
const btn = (a, i, t, k = '', cls = '') =>
  `<button type="button" class="${cls}" title="${t}" aria-label="${t}" data-a="${a}" data-k="${esc(k)}">${icon(i)}</button>`
const act = (a, t, k = '', cls = '') =>
  `<button type="button" class="${cls}" data-a="${a}" data-k="${esc(k)}">${t}</button>`
const clock = (ms) =>
  new Date(ms).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
const date = (ms) => new Date(ms).toLocaleDateString('zh-CN', { month: 'long', day: 'numeric' })
const taskTime = (t) =>
  `${t.slot.replace('T', ' ')} – ${new Date(Date.parse(t.slot + 'Z') + 1800000).toISOString().slice(11, 16)}`
const token = location.hash.slice(1) || sessionStorage.getItem('token')
if (token) {
  sessionStorage.setItem('token', token)
  history.replaceState({}, '', '/')
}
const modal = $('#modal'),
  thread = $('#thread')
let state,
  me,
  peer,
  users,
  current,
  filter = false,
  timeout,
  revision = 0
const drafts = {}
const signals = ['offer', 'answer', 'ice', 'hangup']
const title = {
  invite: '预约邀请',
  available: '助理 · 该时段空闲',
  busy: '助理 · 该时段忙碌',
  accept: '已确认预约',
  decline: '已拒绝预约',
  cancel: '已撤销预约',
}
function toast(text) {
  $('#toast').textContent = text
  $('#toast').hidden = false
  clearTimeout(timeout)
  timeout = setTimeout(() => ($('#toast').hidden = true), 3200)
}
async function api(input) {
  const r = await fetch(input ? '/api/action' : '/api/state', {
    method: input ? 'POST' : 'GET',
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify(input),
  })
  const result = await r.json()
  if (!r.ok) throw Error(result.error)
  return result
}
async function refresh() {
  const n = ++revision
  try {
    const data = await api()
    if (n !== revision) return
    $('#loading').hidden = true
    $('#shell').hidden = false
    if (JSON.stringify(data) === JSON.stringify(state)) return
    state = data
    me = data.me
    users = Object.fromEntries(data.contacts.map((u) => [u.id, u]))
    current ??= data.contacts.find((u) => u.id !== me)?.id
    peer = users[current]
    render()
    await voiceUpdate()
  } catch (err) {
    if (!state) $('#loading').textContent = err.message
    else toast(err.message)
  }
}
async function send(input) {
  const value = await api({ to: current, ...input })
  await refresh()
  return value
}
const avatar = (u, small = false) =>
  `<div class="avatar ${u.id} ${small ? 'sm' : ''}">${esc(u.name.slice(-2))}</div>`
function conversations() {
  const all = state.events.filter((e) => !signals.includes(e.type))
  const q = $('#query').value.toLowerCase().trim()
  const rows = state.contacts
    .filter((u) => u.id !== me)
    .map((u) => {
      const list = all.filter((e) => e.from === u.id || e.to === u.id)
      const last = list.at(-1)
      const link = state.links?.[u.id]
      const count = !connected(u.id)
        ? Number(link?.state === 'incoming')
        : state.tasks.filter((t) => t.from === u.id && t.state === 'pending').length
      return { u, last, count, list, at: Math.max(last?.at || 0, link?.at || 0) }
    })
    .filter(
      ({ u, count, list }) =>
        (!filter || count) &&
        [u.id, u.name, u.domain, ...list.map((e) => e.text)].join(' ').toLowerCase().includes(q),
    )
  rows.sort((a, b) => b.at - a.at)
  $('#filters').innerHTML =
    act('all', '全部', '', filter ? '' : 'chosen') + act('pending', '待处理', '', filter ? 'chosen' : '')
  $('#people').innerHTML =
    rows
      .map(({ u, last, count }) => {
        const text = u.blocked
          ? '已屏蔽'
          : !connected(u.id)
            ? phase[state.links[u.id].state]
            : last?.type === 'invite'
              ? '[预约] ' + last.text
              : title[last?.type] || last?.text || u.domain
        return act(
          'peer',
          `${avatar(u)}<div class="grow"><div class="row"><b>${esc(u.name)}</b><small>${last ? clock(last.at) : ''}</small></div><div class="row"><span class="truncate">${esc(text)}</span>${count ? `<em>${count}</em>` : ''}</div></div>`,
          u.id,
          u.id === current ? 'person selected' : 'person',
        )
      })
      .join('') || '<p class="empty">没有匹配的会话</p>'
}
function appointment(t, mine) {
  const pending = t.state === 'pending'
  const actions = mine
    ? act('cancel', '撤销预约', t.id)
    : act('accept', '确认预约', t.id, 'primary') + act('decline', '拒绝', t.id)
  return `<article class="appointment"><div class="line">${icon('calendar-days')} 预约邀请 <small>北京时间</small></div>
  <h3>${esc(t.text)}</h3><div class="slot">${taskTime(t)}</div>
  ${t.hint ? `<p>${title[t.hint]}</p>` : ''}
  <footer>${pending ? actions : `${icon('circle-check')} ${title[t.state]}`}</footer></article>`
}
function messages() {
  const list = state.events.filter(
    (e) => (e.from === current || e.to === current) && !signals.includes(e.type),
  )
  let last = '',
    html = ''
  for (const e of list) {
    const day = date(e.at)
    if (last !== day) html += `<div class="day">${day === date(Date.now()) ? '今天' : day}</div>`
    last = day
    const mine = e.from === me
    if (e.type !== 'chat' && e.type !== 'invite') {
      html += `<div class="notice">${icon(e.type === 'busy' || e.type === 'available' ? 'bot' : 'check')} ${mine ? '我方' : esc(peer.name)} · ${title[e.type]} ${e.status === 'failed' ? '（未送达）' : ''}</div>`
      continue
    }
    const t = state.tasks.find((t) => t.id === e.id)
    html += `<div class="message ${mine ? 'mine' : ''}">${avatar(users[e.from], true)}<div class="body">
      <div class="who">${mine ? '我' : esc(peer.name)} <small>${clock(e.at)}</small>
      ${mine ? (e.status === 'sent' ? icon('check-check') : e.status === 'failed' ? '未送达' : '排队中') : btn('report', 'flag', '举报此消息', e.id)}</div>
      ${t ? appointment(t, mine) : `<div class="bubble">${esc(e.text)}</div>`}</div></div>`
  }
  if (thread.dataset.mark !== current + html) {
    const follow =
      thread.scrollHeight - thread.clientHeight - thread.scrollTop < 55 ||
      thread.dataset.peer !== current
    thread.innerHTML = html || '<p class="empty">发送第一条消息，开始会话</p>'
    thread.dataset.mark = current + html
    thread.dataset.peer = current
    if (follow) thread.scrollTop = thread.scrollHeight
  }
}

const connected = (id) => !state.inviteOnly || state.links[id]?.state === 'accepted'
const phase = {
  outgoing: '申请已发送',
  incoming: '希望与你建立联系',
  accepted: '已建立联系',
  declined: '申请未通过',
  closed: '联系已结束',
  failed: '申请未送达',
}
const services = { message: '私信交流', meeting: '预约洽谈', both: '私信交流和预约洽谈' }
function cardPortrait() {
  const u = users[me]
  return `<section class="art portrait">
    <div class="line">${avatar(u)}<div><b>${esc(u.name)}</b><small>${esc(u.domain)}</small></div></div>
    <code>${esc(state.address)}</code>
  </section>`
}
function welcome() {
  return `<section class="welcome"><div class="stamp">${icon('users')}</div><h2>建立第一段联系</h2>
    <p>把 AI 名片发给认识的人，或使用对方的邀请码。联系申请需要本人确认。</p>
    ${act('add-contact', icon('plus') + ' 添加联系人', '', 'primary')}
    ${act('identity', '我的 AI 名片')}</section>`
}
function requestPanel() {
  const entry = state.links[current]
  const pending = entry.state === 'incoming'
  const actions = peer.blocked
    ? act('block', '解除屏蔽')
    : pending
      ? act('approve-contact', '同意联系', entry.ref, 'primary') +
        act('decline-contact', '拒绝', entry.ref)
      : entry.state === 'outgoing'
        ? act('disconnect', '撤回申请', entry.ref)
        : act('add-contact', '使用新邀请码')
  return `<article class="request-panel"><div class="line">${avatar(peer)}<b>${esc(peer.name)}</b></div>
    <h3>${peer.blocked ? '已屏蔽' : phase[entry.state]}</h3>
    ${entry.text ? `<blockquote>${esc(entry.text)}</blockquote>` : ''}
    <p>同意后可私聊、通话和预约。助理查询空闲状态需要你另外授权。</p>
    <footer>${actions}</footer>${pending ? act('report', '举报这条申请', entry.ref, 'danger') : ''}
  </article>`
}
function invitationDialog(a) {
  const card = state.card
  if (a === 'identity') {
    dialog(
      '我的 AI 名片',
      `${cardPortrait()}
      <p>地址随身份保留。分享链接只用于查看名片和发起申请。</p>
      ${
        card
          ? `<article><b>${services[card.service]}</b><p>${esc(card.bio)}</p>
      <small>有效期至 ${new Date(card.expires).toLocaleString('zh-CN')}</small></article>
      <label>名片链接<textarea readonly id="share" rows="3">${esc(card.url)}</textarea></label>
      <div class="line">${act('share', '复制链接', '', 'primary')}${act('publish', '更换名片')}${act('revoke', '撤销链接', '', 'danger')}</div>`
          : act('publish', '生成分享链接', '', 'primary')
      }`,
    )
  }
  if (a === 'publish') {
    dialog(
      '生成 AI 名片',
      `<p>链接 7 天后失效。再次生成会立即替换旧链接。</p>
      <label>对外介绍<input name="bio" required maxlength="120" value="${esc(card?.bio || '')}" placeholder="例如，欢迎交流产品设计"></label>
      <label>偏好的联系方式<select name="service">${Object.entries(services)
        .map(
          ([id, text]) =>
            `<option value="${id}" ${id === (card?.service || 'both') ? 'selected' : ''}>${text}</option>`,
        )
        .join('')}</select></label>
      <p>任何持有链接的人都可以看到姓名、所属节点、个人地址和以上内容。请勿填写敏感信息。</p>`,
      async (data) => {
        await send({ op: 'card-publish', ...data })
        setTimeout(() => show('identity'), 0)
      },
      '生成链接',
    )
  }
  if (a === 'revoke') {
    dialog(
      '撤销分享链接',
      '<p>旧链接将无法再用于查看名片或提交新申请。已收到的申请和现有联系人保留。</p>',
      async () => {
        await send({ op: 'card-revoke' })
        toast('名片已撤销')
      },
      '确认撤销',
    )
  }
  if (a === 'add-contact') {
    dialog(
      '添加联系人',
      `<label>名片链接或邀请码<textarea name="code" rows="4" required maxlength="1024" placeholder="粘贴对方分享的 AI 名片"></textarea></label>
    <p>仅在已互信的运营节点间查找。请勿粘贴个人登录链接。</p>`,
      async ({ code }) => {
        const { info, to } = await api({ op: 'card-preview', code })
        setTimeout(
          () =>
            dialog(
              '确认收件人',
              `<h3>${esc(info.name)} · @${esc(to)}</h3><small>${esc(info.domain)} · ${esc(services[info.service])}</small><p>${esc(info.bio)}</p>
        <label>申请说明<textarea name="text" rows="3" maxlength="120" required placeholder="向对方介绍你自己"></textarea></label>`,
              async ({ text }) => {
                await send({ op: 'connect', to, code, text })
                if (current) drafts[current] = $('#draft').value
                $('#draft').value = drafts[to] || ''
                current = to
                peer = users[to]
                $('#shell').classList.remove('listing')
                render()
                toast('已提交联系申请')
              },
              '发出申请',
            ),
          0,
        )
      },
      '核对名片',
    )
  }
}
function render() {
  const self = users[me]
  $('#rail').innerHTML =
    `<div class="brand" title="连屿"><svg viewBox="0 0 36 36"><path d="M18 4C9 4 4 10 4 17s5 11 10 11c10 0 10-19 18-19M18 32c9 0 14-6 14-13S27 8 22 8C12 8 12 27 4 27"/></svg></div>
    ${btn('chats', 'messages-square', '会话', '', 'active')}${btn('tasks', 'calendar-days', '我的预约')}${btn('calls', 'phone', '来电记录')}${btn('vault', 'book-lock', '私人空间')}<span></span>${btn('apps', 'panels-top-left', '应用与数据')}${btn('network', 'network', '节点与身份')}${btn('log', 'activity', '操作记录')}${act('identity', avatar(self, true))}`
  $('#network').innerHTML = act(
    'network',
    `<i class="${state.online && !self.suspended ? 'ok' : ''}"></i>${esc(self.domain)} · ${self.suspended ? '账号受限' : state.online ? '已连接' : '重连中'} ${icon('chevron-right')}`,
  )
  $('#contact-tools').innerHTML = state.inviteOnly
    ? act('identity', icon('user-round') + ' 我的名片') +
      act('add-contact', icon('plus') + ' 添加联系人')
    : ''
  $('#request').innerHTML = ''
  $('#composer').hidden = !peer || !connected(current)
  if (!peer) {
    conversations()
    $('#peer').innerHTML = btn('back', 'arrow-left', '返回会话', '', 'mobile') + '<h2>联系人</h2>'
    thread.innerHTML = state.inviteOnly
      ? welcome()
      : '<p class="empty">暂无其他已准入成员，名册更新后会自动显示。</p>'
    $('#side').innerHTML = state.inviteOnly
      ? '<header><h2>我的身份</h2></header>' +
        cardPortrait() +
        act('identity', '管理 AI 名片', '', 'ask')
      : ''
    return
  }
  $('#peer').innerHTML =
    btn('back', 'arrow-left', '返回会话', '', 'mobile') +
    avatar(peer) +
    `<div class="grow"><h2>${esc(peer.name)}</h2><small>@${current} · ${esc(peer.domain)} ${!peer.active ? ' · 节点已停用' : peer.blocked ? ' · 已屏蔽' : peer.suspended ? ' · 账号受限' : ''}</small></div>` +
    (connected(current) ? btn('phone', 'phone', '语音通话') : '') +
    (connected(current) ? btn('profile', 'panel-right', '会话详情', '', 'compact') : '') +
    btn('more', 'ellipsis', '更多操作')
  const disabled = !peer.active || self.suspended || peer.suspended || peer.blocked
  $('#draft').disabled = disabled
  $('#composer')
    .querySelectorAll('button')
    .forEach((b) => (b.disabled = disabled))
  $('#draft').placeholder = disabled ? '此会话已受限' : '输入消息…'
  conversations()
  messages()
  if (connected(current)) $('#side').innerHTML = details()
  else {
    $('#request').innerHTML = requestPanel()
    $('#side').innerHTML =
      '<header><h2>我的身份</h2></header>' + cardPortrait() + act('identity', '管理 AI 名片', '', 'ask')
  }
}
function details() {
  const pending = state.tasks.filter(
    (t) => t.state === 'pending' && (t.from === current || t.to === current),
  )
  const wave = Array.from(
    { length: 19 },
    (_, i) => `<path d="M-5 ${42 + i * 2} Q60 ${i * 5 - 24} 128 ${44 + i} T285 ${i * 3 + 9}"/>`,
  ).join('')
  return `<header><h2>会话助手</h2>${btn('log', 'activity', '操作记录')}</header>
  <section class="art"><div class="line">${icon('sparkles')} 私人助理</div><small>本机运行 · ${state.model ? '本地模型' : '规则模式'}</small>
  <svg viewBox="0 0 280 95" preserveAspectRatio="none">${wave}</svg></section>
  ${act('ask', icon('sparkles') + (state.model ? '向本机模型提问' : '搜索私人笔记'), '', 'ask')}
  <h4>当前会话</h4>
  <section class="permissions"><div class="row"><b>自动回复空闲状态</b>
  <button role="switch" aria-label="自动回复空闲状态" aria-checked="${peer.allowed}" data-a="grant" ${peer.blocked ? 'disabled' : ''}></button></div>
  <p>仅向${esc(peer.name)}回复所约时段是否空闲。每天最多 5 次，预约仍需本人确认。</p>
  ${act('vault', icon('book-lock') + ' 管理私人日程')}</section>
  <h4>待处理预约 <small>${pending.length}</small></h4>
  ${pending.map((t) => act('tasks', `<div class="grow"><b>${esc(t.text)}</b><small>${t.slot.replace('T', ' ')}</small></div>${icon('chevron-right')}`, '', 'task')).join('') || '<p>暂无待处理预约</p>'}
  <div class="safety">${icon('lock-keyhole')} 消息正文已加密${act('network', '查看节点')}</div>`
}

function dialog(name, html, submit, save = '保存') {
  modal.innerHTML = `<header><h2>${esc(name)}</h2>${btn('close', 'x', '关闭')}</header><form>${html}${submit ? `<footer><button class="primary">${save}</button></footer>` : ''}</form>`
  modal.querySelector('form').onsubmit = async (ev) => {
    ev.preventDefault()
    if (!submit) return
    const b = ev.target.querySelector('footer button')
    b.disabled = true
    try {
      await submit(Object.fromEntries(new FormData(ev.target)))
      modal.close()
    } catch (err) {
      b.disabled = false
      alert(err.message)
    }
  }
  if (!modal.open) modal.showModal()
}

const scopeLabels = {
  'chat:read': '读取授权后的私聊',
  'chat:send': '代表我发送私信',
  'invite:read': '读取授权后的预约邀请',
  'invite:send': '代表我发起预约',
}
function applicationsPanel() {
  const grants = state.applications
    .map(
      (app) => `<article class="integration">
    <div class="row"><b>${esc(app.name)}</b><small>${esc(app.reason || '已授权')}</small></div>
    <p>@${esc(app.peer)} · ${app.scopes.map((scope) => scopeLabels[scope]).join('、')}</p>
    <small>读取 ${app.reads} 次 · 提交 ${app.writes} 条 · ${date(app.expires)} ${clock(app.expires)} 到期</small>
    <div class="row"><small>最近访问 ${app.used ? date(app.used) + ' ' + clock(app.used) : '暂无'}</small>
    ${!app.reason || app.reason === '联系受限' ? act('app-revoke', '撤销授权', app.id, 'danger') : ''}</div>
    </article>`,
    )
    .join('')
  dialog(
    '应用与数据',
    `<p>每个应用只能访问你选择的一位联系人。审批、私人笔记、通话和身份密钥始终由你管理。</p>
    ${state.inviteOnly ? act('app-create', icon('plus') + ' 授权新应用', '', 'primary') : '<p>第三方接入仅在邀请制节点可用。</p>'}
    ${grants || '<p>尚未授权第三方应用</p>'}
    <article><b>本机助手</b><p>${esc(state.model || '关键词搜索')}</p>${act('choose-model', '选择模型')}</article>
    ${state.inviteOnly ? '<article><b>我的通讯录</b><p>只包含身份、公开地址和已建立联系的联系人。</p>' + act('address-book', '导出签名通讯录') + '</article>' : ''}`,
  )
}
function issueDialog() {
  const peers = state.contacts.filter(
    (u) => u.id !== me && connected(u.id) && u.active && !u.blocked && !u.suspended,
  )
  if (!peers.length) return dialog('授权新应用', '<p>请先通过 AI 名片建立联系。</p>')
  dialog(
    '授权新应用',
    `<label>应用名称<input name="name" maxlength="24" placeholder="例如，日程助理" required></label>
  <label>仅限联系人<select name="peer">${peers.map((u) => `<option value="${esc(u.id)}" ${u.id === current ? 'selected' : ''}>${esc(u.name)} · @${esc(u.id)}</option>`).join('')}</select></label>
  <fieldset class="scope-set"><legend>选择允许的操作</legend>${Object.entries(scopeLabels)
    .map(([id, label]) => `<label><input type="checkbox" name="${id}">${label}</label>`)
    .join('')}</fieldset>
  <label>有效期<select name="days"><option value="1">1 天</option><option value="7">7 天</option><option value="30">30 天</option></select></label>
  <p>应用可以在授权范围内直接操作。发送内容会带应用名称，接收的文本不会自动提交给模型。</p>`,
    async (data) => {
      const scopes = Object.keys(scopeLabels).filter((id) => data[id])
      if (!scopes.length) throw Error('请至少选择一项权限')
      const result = await send({
        op: 'app-issue',
        peer: data.peer,
        name: data.name,
        days: Number(data.days),
        scopes,
      })
      setTimeout(
        () =>
          dialog(
            '保存应用令牌',
            `<p>仅展示一次。只交给你信任的本机应用，切勿发送个人登录链接。</p>
      <label>本机端口 <b>${location.port}</b></label>
      <textarea id="app-token" readonly rows="2">${esc(result.token)}</textarea>
      ${act('app-copy', '复制令牌', '', 'primary')}`,
          ),
        0,
      )
    },
    '确认授权',
  )
}
function integrationDialogs(a, k) {
  if (a === 'apps') return applicationsPanel()
  if (a === 'app-create') return issueDialog()
  if (a === 'app-revoke') {
    const app = state.applications.find((item) => item.id === k)
    return dialog(
      '撤销应用授权',
      `<p>将停止 ${esc(app.name)} 后续的访问和未投递的排队消息。已读数据和已在投递的消息无法撤回。</p>`,
      async () => {
        await send({ op: 'app-revoke', id: k })
        setTimeout(applicationsPanel, 0)
      },
      '撤销授权',
    )
  }
  if (a === 'choose-model') {
    return dialog(
      '选择本机模型',
      `<select name="model"><option value="">关键词搜索</option>${state.models.map((m) => `<option value="${esc(m)}" ${state.model === m ? 'selected' : ''}>${esc(m)}</option>`).join('')}</select>
      <p>${state.models.length ? '仅主动提问时向选定的本机模型发送私人笔记和问题。' : '未配置本机模型。可用 LIAN_MODELS 配置模型列表。'}</p>`,
      async (data) => {
        await send({ op: 'model', model: data.model || null })
        toast('已保存个人偏好')
      },
      '保存',
    )
  }
  if (a === 'address-book')
    return dialog(
      '导出签名通讯录',
      '<p>文件为可读的 JSON，含本人和联系人的名称、公钥、地址及所属运营方。请妥善保管。</p>',
      async () => {
        const signed = await send({ op: 'address-book' })
        const a = document.createElement('a')
        a.href = URL.createObjectURL(new Blob([JSON.stringify(signed)], { type: 'application/json' }))
        a.download = 'lian-contacts.json'
        a.click()
        setTimeout(() => URL.revokeObjectURL(a.href), 30000)
      },
      '下载',
    )
}
function show(a, k) {
  if (['apps', 'app-create', 'app-revoke', 'choose-model', 'address-book'].includes(a))
    return integrationDialogs(a, k)
  if (state.inviteOnly && ['identity', 'publish', 'revoke', 'add-contact', 'new'].includes(a))
    return invitationDialog(a === 'new' ? 'add-contact' : a)
  const self = users[me]
  if (a === 'identity')
    dialog(
      '我的名片',
      `<div class="line">${avatar(self)} <b>${esc(self.name)}</b> @${me}</div>
    <p>${self.domain} · ${self.role}</p><p>联邦地址仅在当前试点目录内有效。个人登录链接包含密钥，请勿分享。</p>${act('copy', '复制地址')}`,
    )
  if (a === 'appeal')
    dialog(
      '账号申诉',
      '<textarea name="text" maxlength="240" required placeholder="请说明申诉原因"></textarea>',
      async (data) => {
        await api({ op: 'appeal', ...data })
        toast('申诉已提交')
      },
      '提交申诉',
    )
  if (a === 'new')
    dialog(
      '选择联系人',
      state.contacts
        .filter((u) => u.id !== me)
        .map((u) => act('peer', avatar(u, true) + esc(u.name) + ' · @' + u.id, u.id, 'person'))
        .join(''),
    )
  if (a === 'profile') dialog('会话详情', details())
  if (a === 'grant')
    dialog(
      peer.allowed ? '撤销自动回复' : '允许查询空闲状态',
      `<p>仅适用于 @${current} 发来的新预约。${peer.allowed ? '撤销后不会再自动回复。' : '回复只有空闲或忙碌，不会发送私人日程和笔记。'}</p>`,
      () => send({ op: 'grant', on: !peer.allowed }),
      '确认',
    )
  if (a === 'more')
    dialog(
      peer.name,
      `<p>@${current} · ${peer.domain}</p>${connected(current) ? act('profile', '会话助手') : ''}${state.inviteOnly && connected(current) ? act('end-contact', '解除联系', '', 'danger') : ''}${act('block', peer.blocked ? '解除屏蔽' : '屏蔽此人', '', 'danger')}<p>屏蔽后忽略新消息，并撤销该联系人的助理权限。举报请使用消息旁的旗帜。</p>`,
    )
  if (a === 'end-contact')
    dialog(
      '解除联系',
      '<p>本机将停止通信并撤销空闲查询授权。对方收到通知后同步解除。既有记录保留在本地。</p>',
      async () => {
        await send({ op: 'disconnect', ref: state.links[current].ref })
      },
      '确认解除',
    )
  if (a === 'report')
    dialog(
      '举报消息',
      `<p>将所选消息的原文、签名和理由提交给双方运营节点。</p><blockquote>${esc(state.events.find((e) => e.id === k)?.text || state.links?.[current]?.text || '')}</blockquote><textarea name="text" maxlength="240" required placeholder="举报原因"></textarea>`,
      async (data) => {
        const result = await send({ op: 'report', ref: k, ...data })
        toast('已提交 · ' + result.caseId)
      },
      '提交举报',
    )
  if (a === 'ask')
    dialog(
      '私人知识库',
      `<p>${state.model ? '将问题和已保存笔记发往本机模型 ' + esc(state.model) + '。回答由 AI 生成，请核实。' : '仅在本机按关键词搜索已保存的笔记。'}</p><input name="text" maxlength="600" required placeholder="输入问题或关键词">`,
      async (data) => {
        const { answer } = await api({ op: 'ask', ...data })
        setTimeout(
          () =>
            dialog(state.model ? 'AI 生成回答' : '搜索结果', `<div class="bubble">${esc(answer)}</div>`),
          0,
        )
      },
      state.model ? '提问' : '搜索',
    )
  if (a === 'vault')
    dialog(
      '私人空间',
      `<p>数据加密保存在本机个人节点。日程按北京时间每半小时一格。</p>
    <label>私人知识库<textarea name="text" rows="6" maxlength="10000" placeholder="记录偏好、备忘和个人信息">${esc(state.notes)}</textarea></label>
    <label>忙碌时段，每行一个起始时间<textarea rows="4" name="busy" placeholder="2027-03-15 14:30">${state.busy.join('\n').replaceAll('T', ' ')}</textarea></label>`,
      async (data) => {
        await send({
          op: 'notes',
          text: data.text,
          busy: data.busy
            .split('\n')
            .map((s) => s.trim().replace(' ', 'T'))
            .filter(Boolean),
        })
        toast('已保存到本机')
      },
    )
  if (a === 'calls')
    dialog(
      '来电记录',
      `<p>本机提取转写摘要与待办。可通过电话网关接收转写，也可以手动录入。</p>${act('call', '录入转写', '', 'primary')}
    ${state.calls.map((c) => `<article><b>${esc(c.caller)}</b> · ${date(c.at)} ${clock(c.at)}<p>${esc(c.summary)}</p>${c.todo.map((t) => `<p>待办 · ${esc(t)}</p>`).join('')}<details><summary>全文</summary>${esc(c.text)}</details></article>`).join('')}`,
    )
  if (a === 'call')
    dialog(
      '录入通话',
      `<input name="caller" required maxlength="60" placeholder="来电人"><textarea name="text" required rows="6" maxlength="4000" placeholder="已获授权的通话转写"></textarea>`,
      async (data) => {
        const r = await send({ op: 'call', ...data })
        toast('摘要 · ' + r.summary)
      },
      '提取摘要',
    )
  if (a === 'invite')
    dialog(
      '向' + peer.name + '发起预约',
      `<label>主题<input name="text" placeholder="会议主题" maxlength="80" required></label>
    <label>开始时间 · 北京时间<input type="datetime-local" name="slot" step="1800" required></label><p>30 分钟 · 请选择整点或半点</p>`,
      (data) => send({ op: 'invite', ...data }),
      '发送邀请',
    )
  if (a === 'log')
    dialog(
      '个人操作记录',
      state.audit
        .map(
          (e) => `<article><small>${date(e.at)} ${clock(e.at)}</small><p>${esc(e.label)}</p></article>`,
        )
        .join('') || '暂无操作',
    )
  if (a === 'policies') {
    dialog(
      '互联运营方',
      state.operators
        .map((n) => {
          const p = n.policy
          return `<article><div class="row"><b>${esc(n.name)}</b><small>${n.id === self.home ? '我的运营方' : n.active ? '已准入' : '已停用'}</small></div>
      ${p ? `<p>责任主体　${esc(p.operator)}<br>申诉邮箱　${esc(p.contact)}<br>反馈时限　${p.hours} 小时</p><a target="_blank" rel="noopener noreferrer" href="${esc(p.terms)}">查看运营方规则 ↗</a>` : '<p>运营方暂未提供规则说明</p>'}</article>`
        })
        .join('') + '<p>以上信息由各运营方提供。签名用于核对来源，未核验外部资质。</p>',
    )
  }
  if (a === 'network')
    dialog(
      '节点与身份',
      `<p>${state.mode === 'person' ? '独立节点试点 · 名册版本 ' + state.revision : '单机演示 · 预置测试身份'} · 未接入真实身份核验</p>
    ${[...new Set(state.contacts.map((u) => u.home))]
      .map((id) => {
        const members = state.contacts.filter((u) => u.home === id),
          u = members[0]
        return `<article><b>${esc(u.domain)}</b> · ${u.role} · ${u.active ? '已准入' : '已停用'}<p>${members.map((m) => '@' + m.id).join('、')}</p></article>`
      })
      .join('')}<p>运营节点保存路由信息及密文。举报会披露所选消息。个人密钥保存在本机个人目录。</p>
    ${act('policies', '互联运营方')} ${act('identity', '我的名片')} ${act('apps', '应用与数据')} ${act('log', '操作记录')} ${act('decisions', '申诉记录')} ${act('reports', '举报记录')} ${self.suspended ? act('appeal', '账号申诉', '', 'primary') : ''}`,
    )
  if (a === 'tasks')
    dialog(
      '我的预约',
      state.tasks
        .slice()
        .reverse()
        .map(
          (t) =>
            `<small>${t.from === me ? '发给 ' + users[t.to].name : '来自 ' + users[t.from].name}</small>${appointment(t, t.from === me)}`,
        )
        .join('') || '暂无预约',
    )
}

modal.addEventListener('close', () => {
  if (!modal.open && $('#app-token')) modal.replaceChildren()
})
document.addEventListener('click', async (ev) => {
  const button = ev.target.closest('[data-a]')
  if (!button) return
  const { a, k } = button.dataset
  try {
    if (a === 'close') modal.close()
    else if (a === 'app-copy') {
      try {
        await navigator.clipboard.writeText($('#app-token').value)
        button.textContent = '已复制'
      } catch {
        $('#app-token').select()
        button.textContent = '请手动复制'
      }
    } else if (a === 'share') {
      try {
        await navigator.clipboard.writeText(state.card.url)
        button.textContent = '已复制'
      } catch {
        $('#share').select()
        button.textContent = '请手动复制'
      }
    } else if (['approve-contact', 'decline-contact', 'disconnect'].includes(a)) {
      await send({ op: a, ref: k })
    } else if (a === 'peer') {
      drafts[current] = $('#draft').value
      current = k
      peer = users[k]
      $('#draft').value = drafts[k] || ''
      modal.close()
      $('#shell').classList.remove('listing')
      render()
    } else if (a === 'chats' || a === 'back') {
      $('#shell').classList.add('listing')
      $('#query').focus()
    } else if (a === 'reports') {
      dialog(
        '举报记录',
        state.reports
          .map((r) =>
            act('case-status', '@' + esc(r.to) + ' · ' + esc(r.id.slice(-8)) + ' · 查看进度', r.id),
          )
          .join('') || '暂无举报记录',
      )
    } else if (a === 'case-status') {
      const entry = state.reports.find((r) => r.id === k)
      const r = await api({ op: a, to: entry.to, ref: k })
      dialog(
        '举报进度',
        `<article>${esc(r.id)}<p>${esc(r.decision || '已送达，等待处理')}</p></article>`,
      )
    } else if (a === 'decisions') {
      const rows = await api({ op: 'decisions' })
      dialog(
        '当前服务商的申诉记录',
        rows
          .map((r) => `<article>${esc(r.id)}<p>${esc(r.decision || '等待复核')}</p></article>`)
          .join('') || '暂无申诉',
      )
    } else if (a === 'copy') {
      await navigator.clipboard.writeText('@' + me)
      modal.close()
      toast('地址已复制')
    } else if (a === 'block') {
      await send({ op: a, on: !peer.blocked })
      modal.close()
    } else if (a === 'all' || a === 'pending') {
      filter = a === 'pending'
      conversations()
    } else if (['accept', 'decline', 'cancel'].includes(a)) {
      const t = state.tasks.find((t) => t.id === k)
      await send({ op: a, ref: k, to: t.from === me ? t.to : t.from })
      modal.close()
      toast('已更新预约')
    } else if (['phone', 'answer', 'hangup'].includes(a)) await voiceAction(a)
    else show(a, k)
  } catch (e) {
    if (modal.open) alert(e.message)
    else toast(e.message)
  }
})
$('#query').oninput = conversations
$('#draft').onkeydown = (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault()
    $('#composer').requestSubmit()
  }
}
$('#composer').onsubmit = async (e) => {
  e.preventDefault()
  const draft = $('#draft'),
    text = draft.value.trim(),
    to = current
  if (!text) return
  draft.value = ''
  try {
    await send({ op: 'chat', text, to })
    thread.scrollTop = thread.scrollHeight
  } catch (err) {
    if (current === to) draft.value = text
    else drafts[to] = text
    toast(err.message)
  }
}

// One WebRTC audio session at a time. No external media or STUN service.
let call = null
const handled = new Set(),
  audio = new Audio()
function end() {
  if (!call) return
  const c = call
  call = null
  c.stream?.getTracks().forEach((t) => t.stop())
  c.pc?.close()
  audio.srcObject = null
  $('#voice').hidden = true
  clearTimeout(c.timer)
}
function status(label, answer = false) {
  $('#voice').hidden = false
  $('#voice').innerHTML =
    `${esc(users[call.to].name)} · ${label}${answer ? act('answer', '接听') : ''}${btn('hangup', 'phone-off', '挂断')}`
}
function signal(c, op, text = '-') {
  return api({ to: c.to, op, ref: c.ref, text })
}
async function voiceAction(action) {
  if (action === 'hangup') {
    if (call) {
      const c = call
      end()
      await signal(c, 'hangup')
    }
    return
  }
  if (action === 'phone' && call) throw Error('已有通话')
  if (action === 'phone') call = { to: current, ref: crypto.randomUUID() }
  const c = call
  if (!c || c.pc) return
  try {
    status('正在连接')
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    if (c !== call) {
      stream.getTracks().forEach((t) => t.stop())
      return
    }
    c.stream = stream
    const pc = (c.pc = new RTCPeerConnection({ iceServers: [] }))
    for (const t of stream.getTracks()) pc.addTrack(t, stream)
    pc.ontrack = (e) => {
      audio.srcObject = e.streams[0]
      audio.play().catch(() => toast('请允许音频播放'))
    }
    pc.onconnectionstatechange = () => {
      if (c !== call) return
      if (pc.connectionState === 'connected') {
        clearTimeout(c.timer)
        status('通话中')
      }
      if (['failed', 'closed', 'disconnected'].includes(pc.connectionState)) end()
    }
    if (c.offer) await pc.setRemoteDescription(JSON.parse(c.offer))
    await pc.setLocalDescription()
    // Send a complete SDP after gathering local candidates.
    await new Promise((resolve) => {
      if (pc.iceGatheringState === 'complete') resolve()
      pc.onicegatheringstatechange = () => {
        if (pc.iceGatheringState === 'complete') resolve()
      }
      setTimeout(resolve, 3000)
    })
    if (c !== call) return
    if (!c.timer) c.timer = setTimeout(end, 60000)
    await signal(c, c.offer ? 'answer' : 'offer', JSON.stringify(pc.localDescription))
  } catch {
    end()
    throw Error('无法建立通话，请检查麦克风权限和网络')
  }
}
async function voiceUpdate() {
  if (
    call &&
    (!connected(call.to) ||
      users[call.to].blocked ||
      !users[call.to].active ||
      users[call.to].suspended ||
      users[me].suspended)
  )
    end()
  for (const e of state.events) {
    if (!signals.includes(e.type) || e.from === me || handled.has(e.id)) continue
    handled.add(e.id)
    if (
      !connected(e.from) ||
      users[e.from].blocked ||
      !users[e.from].active ||
      users[e.from].suspended ||
      users[me].suspended
    )
      continue
    if (e.type === 'offer' && !call && Date.now() - e.at < 60000) {
      call = { to: e.from, ref: e.ref, offer: e.text, timer: setTimeout(end, 60000) }
      status('语音来电', true)
    } else if (call && call.to === e.from && call.ref === e.ref) {
      if (e.type === 'hangup') end()
      if (e.type === 'answer' && !call.offer) await call.pc.setRemoteDescription(JSON.parse(e.text))
    }
  }
}
refresh()
setInterval(refresh, 1200)
