import { askModel, models } from './model.js'
import { clients } from './clients.js'
import { relationships } from './relationships.js'
import { addressOf, connectionTypes, validProof } from './cards.js'
import { randomUUID } from 'node:crypto'
import {
  bytes,
  check,
  database,
  envelope,
  has,
  open,
  seal,
  short,
  tx,
  unpack,
  write,
  signed,
} from './base.js'
import { updateDirectory } from './roster.js'
import { request } from './operator.js'

const uuid = (s) => typeof s === 'string' && /^[0-9a-f-]{36}$/.test(s)
const isSlot = (s) =>
  typeof s === 'string' &&
  /^\d{4}-\d\d-\d\dT\d\d:(00|30)$/.test(s) &&
  Number.isFinite(Date.parse(s + 'Z')) &&
  new Date(s + 'Z').toISOString().slice(0, 16) === s
const replyTypes = ['accept', 'decline', 'available', 'busy', 'cancel']
const signals = ['offer', 'answer', 'ice', 'hangup']
export function valid(e) {
  if (!e || !uuid(e.id) || !Number.isSafeInteger(e.at) || Math.abs(e.at) > 8e15) return false
  if (e.type === 'connect') return short(e.text, 120) && validProof(e.ref)
  if (connectionTypes.includes(e.type)) return uuid(e.ref)
  if (e.type === 'chat') return short(e.text)
  if (e.type === 'invite') return isSlot(e.slot) && short(e.text, 80)
  if (signals.includes(e.type)) return uuid(e.ref) && short(e.text, 18000)
  return replyTypes.includes(e.type) && uuid(e.ref)
}
export function schedule(events) {
  const tasks = new Map()
  for (const e of events) {
    if (e.type === 'disconnect') {
      for (const t of tasks.values()) {
        if (
          t.session === e.ref &&
          t.state === 'pending' &&
          ((t.from === e.from && t.to === e.to) || (t.from === e.to && t.to === e.from))
        )
          t.state = 'cancel'
      }
    }
    if (e.status === 'failed') continue
    if (e.type === 'invite') tasks.set(e.id, { ...e, hint: null, state: 'pending' })
    if (!replyTypes.includes(e.type)) continue
    const task = tasks.get(e.ref)
    if (!task || task.session !== e.session) continue
    if (e.type === 'cancel') {
      if (task.from === e.from && task.to === e.to) task.state = 'cancel'
    } else if (task.state === 'pending' && task.to === e.from && task.from === e.to) {
      if (['busy', 'available'].includes(e.type)) task.hint = e.type
      else task.state = e.type
    }
  }
  return [...tasks.values()]
}

export function personalStore(dir, creds, registry) {
  const me = creds.id,
    secret = bytes(creds.vault)
  const db = database(dir + '/' + me + '/personal.sqlite')
  db.exec(`CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY AUTOINCREMENT,
    sender TEXT, id TEXT, data TEXT, status TEXT, UNIQUE(sender,id));
    CREATE TABLE IF NOT EXISTS vault(name TEXT PRIMARY KEY,data TEXT)`)
  const get = (name, fallback) => {
    const row = db.prepare('SELECT data FROM vault WHERE name=?').get(name)
    return row ? open(secret, row.data) : fallback
  }
  function set(name, value) {
    db.prepare('INSERT OR REPLACE INTO vault VALUES(?,?)').run(name, seal(secret, value))
  }
  function audit(label) {
    set('audit', [{ at: Date.now(), label }, ...get('audit', [])].slice(0, 200))
  }
  function log() {
    return db
      .prepare('SELECT data,status FROM events ORDER BY seq')
      .all()
      .map((row) => ({ ...open(secret, row.data).event, status: row.status }))
  }
  const allowed = (peer) => get('grant:' + peer, false)
  const blocked = (peer) => get('block:' + peer, false)
  function free(slot, includePending = false) {
    return (
      !get('busy', []).includes(slot) &&
      !schedule(log()).some(
        (e) =>
          e.slot === slot &&
          (e.state === 'accept' || (includePending && e.state === 'pending' && e.from === me)),
      )
    )
  }
  function record(event, status, proof = null) {
    return db
      .prepare('INSERT OR IGNORE INTO events(sender,id,data,status) VALUES(?,?,?,?)')
      .run(event.from, event.id, seal(secret, { event, proof }), status).changes
  }
  function queue(to, type, fields = {}) {
    const event = { from: me, to, id: randomUUID(), at: Date.now(), type, ...fields }
    if (links.enabled && !connectionTypes.includes(type)) {
      check(links.connected(to), '请先建立联系', 403)
      event.session = links.relation(to).ref
    }
    check(valid(event))
    record(event, 'queued')
    return event.id
  }
  const links = relationships({ me, creds, db, get, set, queue, blocked, audit, registry })
  const apps = clients({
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
    validSlot: isSlot,
  })
  function selectedModel() {
    const choice = get('model', process.env.LIAN_MODEL?.trim() || null)
    return models().includes(choice) ? choice : null
  }
  function receive(env, reg) {
    const users = reg.users
    check(env.to === me && has(users, env.from))
    if (users[env.from].suspended || (blocked(env.from) && !links.enabled)) return
    if (db.prepare('SELECT 1 FROM events WHERE sender=? AND id=?').get(env.from, env.id)) return
    const { event, proof } = unpack(creds, users[env.from], env)
    if (blocked(env.from) && event.type !== 'disconnect') return
    check(
      valid(event) &&
        Object.keys(event).every((k) =>
          ['id', 'at', 'type', 'from', 'to', 'ref', 'slot', 'text', 'session'].includes(k),
        ),
    )
    if (connectionTypes.includes(event.type)) {
      if (links.enabled && links.receive(event, reg)) record(event, 'received', proof)
      return
    }
    if (!links.connected(env.from) || (links.enabled && event.session !== links.relation(env.from).ref))
      return
    if (signals.includes(event.type) && Date.now() - event.at > 120000) return
    record(event, 'received', proof)
    if (
      event.type === 'invite' &&
      allowed(env.from) &&
      !users[me].suspended &&
      Date.parse(event.slot + '+08:00') > Date.now()
    ) {
      const quota = 'quota:' + env.from
      const recent = get(quota, []).filter((t) => t > Date.now() - 86400000)
      if (recent.length >= 5) return
      set(quota, [...recent, Date.now()])
      queue(env.from, free(event.slot) ? 'available' : 'busy', { ref: event.id })
      audit('助理按授权回复了 @' + env.from + ' 的单个时段查询')
    }
  }
  let online = false,
    syncing
  async function exchange() {
    let reg = registry()
    const home = reg.users[me].home
    const cursor = 'cursor:' + home
    const result = await request(reg, creds, home, 'pull', {
      after: get(cursor, 0),
      revision: reg.revision,
    })
    if (reg.mode === 'person' && result.directory) {
      check(result.directory.issuer === home)
      reg = updateDirectory(reg, result.directory)
      write(dir + '/network.json', reg)
    }
    const users = reg.users
    const mail = reg.mode === 'person' ? result.messages : result
    for (const { seq, env } of mail)
      tx(db, () => {
        db.exec('SAVEPOINT incoming')
        try {
          if (reg.nodes[users[env.from].home].active) receive(env, reg)
        } catch (err) {
          if (err.code?.startsWith('ERR_SQLITE')) throw err
          db.exec('ROLLBACK TO incoming')
          audit('隔离了一封无效信件')
        }
        db.exec('RELEASE incoming')
        set(cursor, seq)
      })
    online = true
    const deferred = new Set()
    for (const row of db
      .prepare("SELECT seq,data FROM events WHERE status='queued' ORDER BY seq LIMIT 64")
      .all()) {
      const { event: e } = open(secret, row.data)
      if (deferred.has(e.to)) continue
      let status = 'sent'
      if (
        !apps.canDeliver(e.id) ||
        !links.canSend(e) ||
        (blocked(e.to) && e.type !== 'disconnect') ||
        (['available', 'busy'].includes(e.type) && !allowed(e.to)) ||
        (signals.includes(e.type) && Date.now() - e.at > 120000)
      )
        status = 'failed'
      else {
        try {
          const env = envelope(users[e.to], e, creds.secret)
          const receipt = await request(reg, creds, home, 'send', {
            from: me,
            to: e.to,
            kind: 'message',
            env,
          })
          check(receipt.id === e.id)
        } catch (err) {
          if (err.status === 403) status = 'failed'
          else {
            deferred.add(e.to)
            continue
          }
        }
      }
      db.prepare('UPDATE events SET status=? WHERE seq=?').run(status, row.seq)
      if (status === 'failed') links.failed(e)
      if (status === 'failed') audit('未投递给 @' + e.to + ' 的消息 · 权限或有效期限制')
    }
  }
  function sync() {
    if (!syncing)
      syncing = exchange()
        .catch(() => {
          online = false
        })
        .finally(() => {
          syncing = null
        })
    return syncing
  }
  function state() {
    const reg = registry()
    const { users, nodes, mode, revision } = reg
    const contacts = Object.entries(users).map(([id, u]) => ({
      id,
      name: u.name,
      home: u.home,
      domain: nodes[u.home].label,
      role: nodes[u.home].role,
      active: nodes[u.home].active,
      suspended: u.suspended,
      allowed: allowed(id),
      blocked: blocked(id),
    }))
    const all = log()
    const events = all.filter((e) => !connectionTypes.includes(e.type))
    return {
      ...links.state(reg),
      me,
      mode,
      revision,
      operators: Object.entries(nodes).map(([id, n]) => ({
        id,
        role: n.role,
        name: n.label,
        active: n.active,
        policy: n.policy,
      })),
      reports: get('reports', []),
      model: selectedModel(),
      models: models(),
      applications: apps.summary(reg),
      contacts: contacts.filter((u) => u.id === me || !links.enabled || links.relation(u.id)),
      events: events.filter((e) => !signals.includes(e.type) || Date.now() - e.at < 120000),
      tasks: schedule(all),
      notes: get('notes', ''),
      busy: get('busy', []),
      calls: get('calls', []),
      audit: get('audit', []),
      online,
    }
  }
  function call(input) {
    check(short(input.caller, 60) && short(input.text, 4000))
    const text = input.text.trim()
    const summary = text
      .split(/[。！？\n]/)
      .filter(Boolean)
      .slice(0, 2)
      .join('。')
      .slice(0, 150)
    const todo = text
      .split(/[。！？\n]/)
      .filter((line) => /请|希望|需要|联系|回电|回拨|预约|通知/.test(line))
      .slice(0, 4)
    set(
      'calls',
      [{ caller: input.caller, text, summary, todo, at: Date.now() }, ...get('calls', [])].slice(0, 50),
    )
    audit('来电转写已在本机提取摘要和待办')
    return { summary, todo }
  }
  async function act(input) {
    const reg = registry(),
      { users } = reg
    const { op, to, text, slot, ref } = input
    if (
      links.enabled &&
      (connectionTypes.includes(op) || ['card-publish', 'card-preview', 'card-revoke'].includes(op))
    )
      return links.act(input, reg)
    if (op === 'address-book') {
      check(links.enabled, '需要邀请制个人节点')
      function identity(id) {
        const u = users[id]
        return { id, name: u.name, address: addressOf(u), signingKey: u.pub, home: u.home }
      }
      const contacts = Object.keys(users)
        .filter((id) => id !== me && links.connected(id) && !blocked(id))
        .map(identity)
      audit('导出签名通讯录 · ' + contacts.length + ' 人')
      return signed(creds.secret, {
        v: 1,
        type: 'address-book',
        created: Date.now(),
        owner: identity(me),
        contacts,
      })
    }
    if (op === 'app-issue') return apps.issue(input)
    if (op === 'app-revoke') return apps.revoke(input.id)
    if (op === 'model') {
      check(input.model === null || models().includes(input.model), '模型未配置')
      set('model', input.model)
      audit('个人助手已切换为 ' + (input.model || '关键词搜索'))
      return {}
    }
    if (op === 'notes') {
      check(
        typeof text === 'string' &&
          text.length <= 10000 &&
          Array.isArray(input.busy) &&
          input.busy.length <= 100 &&
          input.busy.every(isSlot),
      )
      tx(db, () => {
        set('notes', text)
        set('busy', [...new Set(input.busy)])
        audit('更新了本地知识库与忙碌时段')
      })
      return {}
    }
    if (op === 'call') return call(input)
    if (op === 'ask') {
      check(short(text, 600))
      const notes = get('notes', '')
      const model = selectedModel()
      if (!model) {
        const result = notes
          .split('\n')
          .filter((l) => l.includes(text.trim()))
          .slice(0, 8)
        return { answer: result.join('\n') || '没有匹配的笔记' }
      }
      const answer = await askModel(model, notes, text)
      audit('向本机模型咨询了私人笔记')
      return { answer }
    }
    if (op === 'appeal' || op === 'decisions') {
      const result = await request(reg, creds, users[me].home, op, { reason: text })
      if (op === 'appeal') audit('申诉已提交 · ' + result.caseId)
      return result
    }
    check(to !== me && has(users, to))
    if (op === 'grant' || op === 'block') {
      check(!links.enabled || links.relation(to), '请先申请联系', 403)
      check(op !== 'grant' || !input.on || links.connected(to), '请先建立联系', 403)
      check(op !== 'grant' || !input.on || reg.nodes[users[to].home].active, '节点已停用', 403)
      check(typeof input.on === 'boolean')
      check(op !== 'grant' || !input.on || !blocked(to))
      tx(db, () => {
        set(op + ':' + to, input.on)
        if (op === 'block' && input.on) {
          set('grant:' + to, false)
          apps.revokePeer(to)
        }
        audit(
          (op === 'grant' ? '空闲查询授权' : '屏蔽') + (input.on ? '已开启' : '已关闭') + ' · @' + to,
        )
      })
      return {}
    }
    if (op === 'case-status') {
      check(
        get('reports', []).some((r) => r.to === to && r.id === ref),
        '无权查询该举报',
        403,
      )
      return request(reg, creds, users[me].home, 'send', {
        kind: 'case-status',
        from: me,
        to,
        caseId: ref,
      })
    }
    if (op === 'report') {
      check(uuid(ref) && short(text, 240))
      const row = db.prepare('SELECT data FROM events WHERE sender=? AND id=?').get(to, ref)
      check(row)
      const { proof, event } = open(secret, row.data)
      check(['invite', 'chat', 'connect'].includes(event.type), '不能举报该类型的事件')
      const result = await request(reg, creds, users[me].home, 'send', {
        kind: 'report',
        proof,
        from: me,
        to,
        reason: text,
      })
      set(
        'reports',
        [{ id: result.caseId, to }, ...get('reports', []).filter((r) => r.id !== result.caseId)].slice(
          0,
          100,
        ),
      )
      audit('举报已送达 · ' + result.caseId)
      return result
    }
    check(
      reg.nodes[users[to].home].active && !blocked(to) && !users[me].suspended && !users[to].suspended,
      '该联系已受限',
      403,
    )
    check(links.connected(to), '请先建立联系', 403)
    let id
    if (op === 'chat') id = queue(to, op, { text })
    else if (signals.includes(op)) id = queue(to, op, { text, ref })
    else if (op === 'invite') {
      check(isSlot(slot) && Date.parse(slot + '+08:00') > Date.now(), '请选择未来的整点或半点')
      check(free(slot, true), '本地日程冲突')
      id = queue(to, op, { text, slot })
    } else {
      check(['accept', 'decline', 'cancel'].includes(op), '不允许代替用户执行', 403)
      const task = schedule(log()).find((e) => e.id === ref)
      check(
        task?.state === 'pending' &&
          (!links.enabled || task.session === links.relation(to).ref) &&
          (op === 'cancel' ? task.from === me && task.to === to : task.to === me && task.from === to),
        '预约无效或已处理',
        409,
      )
      if (op === 'accept')
        check(
          free(task.slot, true) && Date.parse(task.slot + '+08:00') > Date.now(),
          '日程冲突或时间已过',
          409,
        )
      id = queue(to, op, { ref })
      audit('本人处理预约 · ' + { accept: '确认', decline: '拒绝', cancel: '撤销' }[op])
    }
    return { id }
  }
  return {
    act,
    client: apps.handle,
    sync,
    state,
    close: async () => {
      await syncing
      db.close()
    },
  }
}
