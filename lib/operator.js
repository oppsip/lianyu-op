import { check, has, read, key, database, tx, server, post, signed, verified, short } from './base.js'

import { cardStore } from './cards.js'
import { membershipDigest, roster } from './roster.js'

export function store(dir, id) {
  const db = database(dir + '/' + id + '/mail.sqlite')
  db.exec(`
    CREATE TABLE IF NOT EXISTS inbox(seq INTEGER PRIMARY KEY AUTOINCREMENT,
      recipient TEXT, sender TEXT, id TEXT, payload TEXT, UNIQUE(sender,id));
    CREATE INDEX IF NOT EXISTS delivery ON inbox(recipient,seq);
    CREATE TABLE IF NOT EXISTS cases(id TEXT PRIMARY KEY, reporter TEXT, subject TEXT,
      created TEXT, reason TEXT, proof TEXT, decision TEXT);
    CREATE TABLE IF NOT EXISTS nonces(nonce TEXT PRIMARY KEY, expires INTEGER);
  `)
  return db
}
export async function request(reg, creds, node, action, value) {
  const target = reg.nodes[node]
  const nonce = key()
  const payload = { v: 1, node, action, value, nonce, at: Date.now() }
  const result = await post(
    target.origin || target.port,
    '/v1',
    { actor: creds.id, packet: signed(creds.secret, payload) },
    null,
    action === 'relay' ? 1800 : 4000,
  )
  try {
    const reply = verified(target.pub, result)
    check(reply?.nonce === nonce, '回执不匹配', 403)
    return reply.value
  } catch (error) {
    // Only a local verification failure can set this code. Remote error text
    // must not determine the diagnosis in check-peers.
    error.code = 'LIAN_INVALID_RECEIPT'
    throw error
  }
}
export async function operator(dir, id) {
  const creds = read(dir + '/' + id + '/key.json'),
    db = store(dir, id)
  const registry = () => read(dir + '/network.json')
  const port = registry().nodes[id].port
  const cards = registry().inviteOnly ? cardStore(db, id, registry) : null
  const http = await server(port, async (req, res, input) => {
    if (cards && req.url !== '/v1') return cards.visit(req, res, input)
    check(req.url === '/v1' && input)
    const { actor, packet } = input
    const reg = registry(),
      { nodes, users } = reg
    const relay = has(nodes, actor)
    const principal = relay ? nodes[actor] : has(users, actor) && users[actor]
    check(
      principal && nodes[id].active && (relay ? principal.active : principal.home === id),
      '节点未准入',
      403,
    )
    const { v, node, action, at, nonce, value } = verified(principal.pub, packet)
    check(
      v === 1 &&
        node === id &&
        Number.isSafeInteger(at) &&
        Math.abs(Date.now() - at) < 60000 &&
        short(nonce, 64),
    )
    db.prepare('DELETE FROM nonces WHERE expires<?').run(Date.now())
    check(
      db.prepare('INSERT OR IGNORE INTO nonces VALUES(?,?)').run(nonce, at + 60000).changes,
      '重复请求',
      409,
    )
    const reply = (value) => signed(creds.secret, { nonce, value })
    check(!reg.pending?.[actor], '成员正在迁移', 503)
    if (action === 'probe' && relay) {
      return reply({
        id,
        revision: reg.revision,
        active: true,
        ...(value?.membership === 1 ? { membership: membershipDigest(reg, id) } : {}),
      })
    }
    if (!relay && cards && action === 'card-publish') return reply(cards.publish(actor, value))
    if (!relay && cards && action === 'card-revoke') return reply(cards.revoke(actor))
    if (action === 'appeal' && !relay) {
      check(principal.suspended && short(value.reason, 240), '账号未受限或理由无效')
      const caseId = 'appeal-' + key()
      db.prepare('INSERT INTO cases VALUES(?,?,?,?,?,?,NULL)').run(
        caseId,
        actor,
        actor,
        new Date().toISOString(),
        value.reason,
        JSON.stringify(packet),
      )
      return reply({ caseId })
    }
    if (action === 'decisions' && !relay) {
      return reply(
        db
          .prepare(
            'SELECT id,created,decision FROM cases WHERE reporter=? AND subject=? ORDER BY created DESC LIMIT 10',
          )
          .all(actor, actor),
      )
    }
    if (action === 'pull' && !relay) {
      check(Number.isSafeInteger(value.after) && value.after >= 0)
      const rows = db
        .prepare('SELECT seq,payload FROM inbox WHERE recipient=? AND seq>? ORDER BY seq LIMIT 16')
        .all(actor, value.after)
      const messages = rows.map((r) => ({ seq: r.seq, env: JSON.parse(r.payload) }))
      if (reg.mode === 'site' && value.revision !== undefined) {
        return reply({ messages, directory: reg.revision === value.revision ? null : roster(reg) })
      }
      return reply(messages)
    }
    check(action === (relay ? 'relay' : 'send'))
    const { from, to, kind, env, proof, reason } = value
    check(has(users, from) && has(users, to) && from !== to)
    check(
      relay ? users[from].home === actor && users[to].home === id : actor === from,
      '来源不匹配',
      403,
    )
    check(!reg.pending?.[to] && !reg.pending?.[from], '成员正在迁移', 503)
    const dest = users[to].home
    check(nodes[dest].active, '目标节点已停用', 403)
    if (kind === 'card-preview') {
      check(cards && !users[from].suspended && !users[to].suspended, '名片不可用', 403)
      if (dest === id) return reply(cards.lookup(value.token, to))
    } else if (kind === 'case-status') {
      check(short(value.caseId, 120))
    } else if (kind === 'report') {
      const evidence = verified(users[to].pub, proof)
      check(evidence.from === to && evidence.to === from && short(reason, 240) && short(evidence.id, 64))
    } else {
      check(
        kind === 'message' &&
          env?.from === from &&
          env.to === to &&
          short(env.id, 64) &&
          short(env.wrapped, 512) &&
          short(env.data, 64000),
      )
      check(!users[from].suspended && !users[to].suspended, '账号受限', 403)
    }
    if (dest !== id) {
      try {
        return reply(await request(reg, creds, dest, 'relay', value))
      } catch (e) {
        if (e.status === 403 || e.status === 404) throw e
        check(false, '目标节点暂不可用', 503)
      }
    }
    if (kind === 'case-status') {
      const row = db
        .prepare('SELECT id,created,decision FROM cases WHERE id=? AND reporter=? AND subject=?')
        .get(value.caseId, from, to)
      check(row, '无权查询该工单', 403)
      return reply(row)
    }
    if (kind === 'report') {
      const caseId = to + '-' + JSON.parse(proof.body).id
      db.prepare('INSERT OR IGNORE INTO cases VALUES(?,?,?,?,?,?,NULL)').run(
        caseId,
        from,
        to,
        new Date().toISOString(),
        reason,
        JSON.stringify(proof),
      )
      return reply({ caseId })
    }
    db.prepare('INSERT OR IGNORE INTO inbox(recipient,sender,id,payload) VALUES(?,?,?,?)').run(
      to,
      from,
      env.id,
      JSON.stringify(env),
    )
    return reply({ id: env.id })
  })
  http.on('close', () => db.close())
  return http
}

// Administrative maintenance window only. Preserve old mail, merge by (sender,id).
export function moveMailbox(dir, from, to, user) {
  const src = store(dir, from),
    dst = store(dir, to)
  try {
    tx(dst, () => {
      for (const row of src
        .prepare('SELECT * FROM inbox WHERE recipient=? ORDER BY seq')
        .iterate(user)) {
        dst
          .prepare('INSERT OR IGNORE INTO inbox(recipient,sender,id,payload) VALUES(?,?,?,?)')
          .run(user, row.sender, row.id, row.payload)
      }
    })
  } finally {
    src.close()
    dst.close()
  }
}
