import { randomUUID, createHmac } from 'node:crypto'
import { check, key, short, tx, open } from './base.js'
import { fingerprint } from './roster.js'
import { addressOf } from './cards.js'

const scopes = ['chat:read', 'chat:send', 'invite:read', 'invite:send']
const period = 86400000

// Each application is authorized for exactly one existing relationship. Secrets
// are bound to this owner's login generation, which rotates on archive restore.
export function clients({
  db,
  me,
  creds,
  secret,
  get,
  set,
  registry,
  blocked,
  links,
  queue,
  free,
  audit,
  validSlot,
}) {
  db.exec(`CREATE TABLE IF NOT EXISTS client_events (
    client TEXT NOT NULL, request TEXT NOT NULL, event TEXT UNIQUE NOT NULL,
    digest TEXT NOT NULL, created INTEGER NOT NULL, PRIMARY KEY(client, request)
  )`)
  const list = () => get('applications', [])
  const owner = fingerprint(creds.token)
  const lastSeq = () => db.prepare('SELECT coalesce(max(seq),0) AS seq FROM events').get().seq

  function reason(app, reg) {
    const self = reg.users[me],
      other = reg.users[app.peer]
    if (app.revoked) return '已撤销'
    if (app.expires <= Date.now()) return '已过期'
    if (app.owner !== owner || self.home !== app.home || self.epoch !== app.epoch) return '需重新授权'
    if (!other || !links.connected(app.peer) || links.relation(app.peer)?.ref !== app.session)
      return '联系已结束'
    if (
      blocked(app.peer) ||
      self.suspended ||
      other.suspended ||
      !reg.nodes[self.home].active ||
      !reg.nodes[other.home].active
    )
      return '联系受限'
    return null
  }
  function describe(app, reg) {
    const { id, name, peer, scopes, created, expires, used, reads, writes } = app
    return { id, name, peer, scopes, created, expires, used, reads, writes, reason: reason(app, reg) }
  }
  function issue(input) {
    const reg = registry(),
      user = reg.users[me],
      { peer, name, days } = input
    check(
      reg.inviteOnly &&
        typeof peer === 'string' &&
        Object.hasOwn(reg.users, peer) &&
        peer !== me &&
        links.connected(peer),
      '仅可授权已同意的联系人',
      403,
    )
    check(
      typeof name === 'string' && /^[\p{L}\p{N} _-]{1,24}$/u.test(name) && name.trim(),
      '应用名称无效',
    )
    check([1, 7, 30].includes(days), '请选择 1、7 或 30 天')
    check(
      Array.isArray(input.scopes) &&
        input.scopes.length &&
        input.scopes.every((s) => scopes.includes(s)),
      '授权范围无效',
    )
    const token = 'app_' + key()
    const created = Date.now()
    const app = {
      id: randomUUID(),
      name: name.trim(),
      peer,
      scopes: [...new Set(input.scopes)],
      created,
      expires: created + days * period,
      used: null,
      reads: 0,
      writes: 0,
      home: user.home,
      epoch: user.epoch,
      session: links.relation(peer).ref,
      owner,
      digest: fingerprint(token),
      since: lastSeq(),
    }
    check(!reason(app, reg), '联系不可用', 403)
    tx(db, () => {
      const apps = list()
      check(apps.filter((a) => !reason(a, reg)).length < 32, '有效授权过多，请先撤销旧授权', 409)
      set('applications', [app, ...apps])
      audit('授权应用 ' + app.name + ' · @' + peer + ' · ' + app.scopes.join('、'))
    })
    return { token, app: describe(app, reg) }
  }
  function revoke(id) {
    return tx(db, () => {
      const apps = list()
      const app = apps.find((a) => a.id === id)
      check(app, '找不到应用授权', 404)
      if (!app.revoked) {
        app.revoked = Date.now()
        set('applications', apps)
        audit('撤销应用 ' + app.name + ' · @' + app.peer)
      }
      return { revoked: true }
    })
  }
  function revokePeer(peer) {
    const apps = list()
    for (const app of apps)
      if (app.peer === peer && !app.revoked) {
        app.revoked = Date.now()
        audit('屏蔽联系人，撤销应用 ' + app.name)
      }
    set('applications', apps)
  }
  function canDeliver(eventId) {
    const row = db.prepare('SELECT client FROM client_events WHERE event=?').get(eventId)
    if (!row) return true
    const app = list().find((a) => a.id === row.client)
    return !!app && !reason(app, registry())
  }

  function events(app, after) {
    check(
      app.scopes.some((s) => s.endsWith(':read')),
      '没有读取权限',
      403,
    )
    check(Number.isSafeInteger(after) && after >= 0, '游标无效')
    const result = []
    // Count only visible items. A global sequence would reveal unrelated activity.
    const rows = db
      .prepare('SELECT seq,data,status FROM events WHERE seq>? ORDER BY seq')
      .iterate(app.since)
    let visible = 0,
      next = after
    for (const row of rows) {
      const { event: e } = open(secret, row.data)
      if (
        e.session !== app.session ||
        !((e.from === app.peer && e.to === me) || (e.from === me && e.to === app.peer))
      )
        continue
      if (!app.scopes.includes(e.type + ':read')) continue
      if (visible++ < after) continue
      if (result.length === 100) return { items: result, next, more: true }
      next++
      const { id, type, from, to, text, at, slot } = e
      result.push({
        id,
        type,
        from,
        to,
        text,
        at,
        ...(type === 'invite' ? { slot } : {}),
        status: row.status,
      })
    }
    return { items: result, next, more: false }
  }
  function write(app, input) {
    const { type, text, slot, requestId } = input
    check(['chat', 'invite'].includes(type) && app.scopes.includes(type + ':send'), '没有发送权限', 403)
    check(
      Object.keys(input).every((k) =>
        ['requestId', 'type', 'text', ...(type === 'invite' ? ['slot'] : [])].includes(k),
      ),
      '不支持额外的字段',
    )
    const label = '【应用 · ' + app.name + '】'
    check(short(text, (type === 'invite' ? 80 : 1500) - label.length), '文本为空或超长')
    if (type === 'invite') check(validSlot(slot), '预约时段无效')
    const digest = createHmac('sha256', secret)
      .update(JSON.stringify([type, text, slot]))
      .digest('hex')
    const old = db
      .prepare('SELECT event,digest FROM client_events WHERE client=? AND request=?')
      .get(app.id, requestId)
    if (old) {
      check(old.digest === digest, '请求编号已用于其他内容', 409)
      return { id: old.event, duplicate: true }
    }
    const recent = db
      .prepare('SELECT count(*) AS n FROM client_events WHERE client=? AND created>?')
      .get(app.id, Date.now() - 60000)
    check(recent.n < 20, '应用请求过于频繁', 429)
    if (type === 'invite') {
      check(Date.parse(slot + '+08:00') > Date.now(), '请选择未来时段')
      check(free(slot, true), '本地日程冲突', 409)
    }
    const id = queue(app.peer, type, { text: label + text, ...(type === 'invite' ? { slot } : {}) })
    db.prepare('INSERT INTO client_events VALUES(?,?,?,?,?)').run(
      app.id,
      requestId,
      id,
      digest,
      Date.now(),
    )
    app.writes++
    audit(app.name + ' 向 @' + app.peer + (type === 'chat' ? ' 发送消息' : ' 发起预约'))
    return { id, duplicate: false }
  }
  function handle(path, auth, input) {
    check(/^Bearer app_[A-Za-z0-9_-]{43}$/.test(auth), '需要应用令牌', 401)
    const apps = list(),
      digest = fingerprint(auth.slice(7))
    const app = apps.find((a) => a.digest === digest)
    check(app, '应用令牌无效', 401)
    const reg = registry(),
      denied = reason(app, reg)
    check(!denied, denied, 403)
    return tx(db, () => {
      let response
      if (path === '/client/v1/session' && !input) {
        const identity = (id) => ({ id, name: reg.users[id].name, address: addressOf(reg.users[id]) })
        response = {
          version: 1,
          application: app.name,
          scopes: app.scopes,
          expires: app.expires,
          self: identity(me),
          peer: identity(app.peer),
        }
      } else if (path === '/client/v1/events' && input) {
        response = events(app, input.after ?? 0)
        app.reads++
      } else if (['/client/v1/send', '/client/v1/status'].includes(path) && input) {
        check(
          typeof input.requestId === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(input.requestId),
          '请求编号无效',
        )
        if (path.endsWith('/send')) response = write(app, input)
        else {
          const row = db
            .prepare(
              'SELECT e.id,e.status FROM client_events c JOIN events e ON e.id=c.event AND e.sender=? WHERE c.client=? AND c.request=?',
            )
            .get(me, app.id, input.requestId)
          check(row, '未找到请求', 404)
          response = row
        }
      } else check(false, '未知的应用接口', 404)
      app.used = Date.now()
      set('applications', apps)
      return response
    })
  }
  return {
    issue,
    revoke,
    revokePeer,
    canDeliver,
    handle,
    summary: (reg) => list().map((app) => describe(app, reg)),
  }
}
