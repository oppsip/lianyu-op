import { check, short, tx } from './base.js'
import {
  addressOf,
  cardLink,
  connectionTypes,
  invitationProof,
  parseInvite,
  publication,
} from './cards.js'
import { request } from './operator.js'
import { fingerprint } from './roster.js'

const day = 86400000

// Local consent is authoritative. Neither a directory entry nor a valid card establishes a contact.
export function relationships({ me, creds, db, get, set, queue, blocked, audit, registry }) {
  const enabled = !!registry().inviteOnly
  const relation = (id) => get('relation:' + id, null)
  const connected = (id) => !enabled || relation(id)?.state === 'accepted'
  const save = (id, entry) => set('relation:' + id, entry)
  const card = (reg) => cardLink(reg, me, get('card', null))
  let publishing = false

  function state(reg) {
    if (!enabled) return {}
    const links = {}
    for (const id of Object.keys(reg.users)) {
      const item = relation(id)
      if (item) links[id] = item
    }
    return { inviteOnly: true, address: addressOf(reg.users[me]), card: card(reg), links }
  }
  function close(id, ref, state = 'closed') {
    save(id, { ref, state, at: Date.now() })
    set('grant:' + id, false)
    audit(
      '联系状态已更新 · @' +
        id +
        ' · ' +
        { closed: '已结束', declined: '未通过', failed: '未送达' }[state],
    )
  }
  function receive(event, reg) {
    const { from, type, id, ref, text } = event
    const prior = relation(from)
    if (type === 'connect') {
      const active = card(reg)
      if (!active || invitationProof(active.token, from) !== ref || reg.users[me].suspended) return false
      if (prior?.state === 'incoming' || prior?.state === 'accepted') return false
      if (prior?.state === 'outgoing' && me < from) return false
      if (prior?.state === 'declined' && Date.now() - prior.at < day) return false
      const recent = get('inbound:' + from, []).filter((at) => Date.now() - at < day)
      if (recent.length >= 3) return false
      set('inbound:' + from, [...recent, Date.now()])
      save(from, { state: 'incoming', ref: id, text, at: Date.now() })
      audit('收到联系申请 · @' + from)
    } else {
      if (!prior || prior.ref !== ref) return false
      if (type === 'disconnect') {
        if (!['accepted', 'incoming', 'outgoing'].includes(prior.state)) return false
        close(from, ref)
      } else {
        if (prior.state !== 'outgoing') return false
        if (type === 'approve-contact') {
          save(from, { state: 'accepted', ref, at: Date.now() })
          audit('联系申请已获同意 · @' + from)
        } else close(from, ref, 'declined')
      }
    }
    return true
  }
  function failed(event) {
    if (!enabled) return
    const old = relation(event.to)
    if (
      (event.type === 'connect' && old?.ref === event.id && old.state === 'outgoing') ||
      (event.type === 'approve-contact' && old?.ref === event.ref && old.state === 'accepted')
    )
      close(event.to, old.ref, 'failed')
  }
  function available(reg, to) {
    const u = reg.users[to]
    check(
      u &&
        to !== me &&
        !blocked(to) &&
        !reg.users[me].suspended &&
        !u.suspended &&
        reg.nodes[u.home].active,
      '该联系已受限',
      403,
    )
  }
  async function act(input, reg) {
    const { op, to, ref, text } = input
    const user = reg.users[me],
      home = user.home
    if (op === 'card-publish' || op === 'card-revoke') {
      check(!publishing, '名片正在更新', 409)
      publishing = true
      try {
        if (op === 'card-publish') {
          const next = publication(reg, me, input)
          await request(reg, creds, home, op, {
            bio: next.bio,
            service: next.service,
            expires: next.expires,
            digest: fingerprint(next.token),
          })
          set('card', next)
          audit('发布了有效期 7 天的 AI 名片')
        } else {
          await request(reg, creds, home, op, {})
          set('card', null)
          audit('已撤销名片链接')
        }
        return { card: card(reg) }
      } finally {
        publishing = false
      }
    }
    if (op === 'card-preview' || op === 'connect') {
      const invite = parseInvite(input.code, reg.users)
      const target = invite.to
      available(reg, target)
      const info = await request(reg, creds, home, 'send', {
        kind: 'card-preview',
        from: me,
        to: target,
        token: invite.token,
      })
      check(info.address === invite.address && info.expires > Date.now(), '名片不匹配或已过期')
      if (op === 'card-preview') return { to: target, info }
      check(to === target && short(text, 120), '请核对收件人并填写 1–120 字申请')
      available(registry(), target)
      return tx(db, () => {
        const old = relation(target)
        check(!['outgoing', 'accepted', 'incoming'].includes(old?.state), '已有联系或待处理申请', 409)
        check(old?.state !== 'declined' || Date.now() - old.at >= day, '未通过后请在 24 小时后重试', 429)
        const recent = get('connect-quota', []).filter((at) => Date.now() - at < day)
        check(recent.length < 10, '每天最多提交 10 次联系申请', 429)
        set('connect-quota', [...recent, Date.now()])
        const id = queue(target, 'connect', {
          ref: invitationProof(invite.token, me),
          text: text.trim(),
        })
        save(target, { state: 'outgoing', ref: id, text: text.trim(), at: Date.now() })
        audit('发出联系申请 · @' + target)
        return { id }
      })
    }
    check(Object.hasOwn(reg.users, to) && to !== me)
    const old = relation(to)
    check(old && old.ref === ref, '申请已变化，请刷新后重试', 409)
    if (op === 'disconnect') {
      check(['outgoing', 'accepted'].includes(old.state), '联系已结束', 409)
      return tx(db, () => {
        close(to, ref)
        return { id: queue(to, op, { ref }) }
      })
    }
    available(reg, to)
    check(old.state === 'incoming', '请先等待对方申请', 409)
    return tx(db, () => {
      if (op === 'approve-contact') {
        save(to, { state: 'accepted', ref, at: Date.now() })
        audit('本人同意建立联系 · @' + to)
      } else close(to, ref, 'declined')
      return { id: queue(to, op, { ref }) }
    })
  }
  function canSend(e) {
    if (!enabled) return true
    if (!connectionTypes.includes(e.type)) return connected(e.to) && relation(e.to)?.ref === e.session
    const r = relation(e.to)
    if (e.type === 'connect') return r?.state === 'outgoing' && r.ref === e.id
    if (e.type === 'approve-contact') return connected(e.to) && r.ref === e.ref
    return true
  }
  return { enabled, state, act, receive, failed, canSend, connected, relation }
}
