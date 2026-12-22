import { appendFileSync, mkdirSync, existsSync, writeFileSync } from 'node:fs'
import { check, has, read, write, short, signed, verified, tx } from './base.js'
import { provision } from './network.js'
import { store, request } from './operator.js'
import {
  fingerprint,
  membershipDigest,
  roster,
  policy,
  site,
  identifier,
  display,
  endpoint,
  portNumber,
  pinned,
  sameKeys,
  member,
  updateDirectory,
} from './roster.js'

export const commands = [
  'init-site',
  'init-person',
  'publish',
  'directory',
  'enroll',
  'policy',
  'trust',
  'bind',
  'transfer',
  'accept-transfer',
  'receipt',
  'finish-transfer',
  'route-export',
  'route-import',
  'status',
  'probe',
  'check-peers',
]
const binding = (user) => fingerprint(JSON.stringify([user.pub, user.box]))
const exportFile = (file, packet) =>
  writeFileSync(file, JSON.stringify(packet), { mode: 0o600, flag: 'wx' })
function init(dir, op, id, label, port, role, policy) {
  identifier(id)
  display(label)
  const person = op === 'init-person'
  check(person || ['enterprise', 'service'].includes(role), '角色应为 enterprise 或 service')
  const access = person ? role : policy
  check(access === undefined || access === 'invite', '仅支持 invite 参数')
  const portValue = portNumber(port)
  check(!existsSync(dir + '/network.json'), '目录已初始化')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const keys = provision(dir, id, person)
  const reg = {
    local: id,
    inviteOnly: access === 'invite',
    mode: person ? 'person' : 'site',
    revision: person ? 0 : 1,
    nodes: {},
    users: {},
  }
  if (person)
    reg.users[id] = { ...keys, name: label, port: portValue, home: null, epoch: 0, suspended: false }
  else
    reg.nodes[id] = {
      ...keys,
      label,
      role: role === 'enterprise' ? '企业节点' : '服务节点',
      active: true,
      port: portValue,
    }
  write(dir + '/network.json', reg)
  return { id, fingerprint: fingerprint(keys.pub) }
}

async function checkPeers(reg, creds, mode) {
  check(mode === undefined || mode === 'https', '可选模式为 https')
  const { local, nodes } = reg
  check(nodes[local].active, '本节点已停用')
  const peers = []
  for (const id of Object.keys(nodes).sort()) {
    if (id === local) continue
    const node = nodes[id]
    const row = { id, transport: node.origin ? 'https' : 'loopback', acceptedRevision: node.revision }
    peers.push(row)
    if (!node.active) {
      row.status = 'disabled'
      continue
    }
    if (mode === 'https' && !node.origin) {
      row.status = 'https-required'
      continue
    }
    if (node.origin && process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') {
      row.status = 'tls-verification-disabled'
      continue
    }
    try {
      const reply = await request(reg, creds, id, 'probe', { membership: 1 })
      if (reply?.id !== id || reply.active !== true || !Number.isSafeInteger(reply.revision)) {
        row.status = 'invalid-receipt'
        continue
      }
      row.remoteRevision = reply.revision
      if (!reply.membership) row.status = 'unsupported'
      else if (reply.revision < node.revision) row.status = 'revision-rollback'
      else row.status = reply.membership === membershipDigest(reg, id) ? 'ok' : 'roster-mismatch'
    } catch (error) {
      const code = error.cause?.code || error.code
      if (typeof code === 'string' && /CERT|TLS|SSL|UNABLE_TO_VERIFY/.test(code))
        row.status = 'tls-error'
      else if (code === 'LIAN_INVALID_RECEIPT') row.status = 'invalid-receipt'
      else if (error.status === 403) row.status = 'denied'
      else row.status = 'unavailable'
    }
  }
  const enabled = peers.filter((p) => p.status !== 'disabled')
  return { id: local, ok: enabled.length > 0 && enabled.every((p) => p.status === 'ok'), peers }
}

export async function federation(dir, op, a, b, c, d, e) {
  if (op === 'init-site' || op === 'init-person') return init(dir, op, a, b, c, d, e)
  const path = dir + '/network.json'
  const reg = read(path),
    { local: id, users, nodes, mode } = reg
  check(id && ['site', 'person'].includes(mode), '需要使用独立节点目录')
  const person = mode === 'person',
    self = person ? users[id] : nodes[id]
  const creds = read(dir + '/' + id + '/key.json')
  const info = { id, mode, fingerprint: fingerprint(self.pub), revision: reg.revision }
  if (op === 'status')
    return {
      ...info,
      peers: Object.keys(nodes),
      members: Object.keys(users),
      pending: Object.keys(reg.pending || {}),
    }
  if (op === 'publish' || op === 'directory') {
    check(op === 'publish' || !person)
    const body = person
      ? {
          v: 1,
          inviteOnly: !!reg.inviteOnly,
          type: 'identity',
          issuer: id,
          name: self.name,
          pub: self.pub,
          box: self.box,
        }
      : roster(reg, op === 'publish')
    exportFile(a, signed(creds.secret, body))
    return info
  }
  if (op === 'bind') {
    check(person, '需要个人目录')
    const data = pinned(read(a), b, 'directory')
    write(path, updateDirectory(reg, data, endpoint(c)))
    return { id, home: data.issuer }
  }
  check(!person, '请在运营方目录执行')
  let subject, reference
  if (op === 'check-peers') return checkPeers(reg, creds, a)
  if (op === 'probe') {
    check(has(nodes, a) && nodes[a].active && a !== id && self.active)
    const response = await request(reg, creds, a, 'probe', {})
    check(response.id === a)
    return { ...response, acceptedRevision: nodes[a].revision }
  }
  if (op === 'policy') {
    self.policy = policy(read(a))
    subject = id
    reference = fingerprint(JSON.stringify(self.policy))
  } else if (op === 'enroll') {
    const card = pinned(read(a), b, 'identity')
    check(!!card.inviteOnly === !!reg.inviteOnly, '联系策略不匹配')
    subject = card.issuer
    check(short(c, 100), '需要人工核验工单编号')
    check(!has(nodes, subject) && !has(users, subject), '账号冲突')
    users[subject] = member({ ...card, home: id, epoch: 0, suspended: false })
    reference = c
  } else if (op === 'trust') {
    const data = pinned(read(a), b, 'members')
    check(!!data.inviteOnly === !!reg.inviteOnly, '联系策略不匹配')
    subject = data.issuer
    check(subject !== id && !has(users, subject), '运营方标识冲突')
    const previous = nodes[subject]
    check(
      Number.isSafeInteger(data.revision) && data.revision > (previous?.revision || 0),
      '名册重复或版本过旧',
    )
    if (previous) sameKeys(previous, data.nodes[subject])
    // Only import the direct issuer. A peer cannot grant transit trust or supply endpoints.
    const n = site(data.nodes[subject])
    nodes[subject] = { ...n, ...endpoint(c), revision: data.revision, active: previous?.active ?? true }
    for (const [uid, u] of Object.entries(data.users)) {
      identifier(uid)
      check(u.home === subject && !has(nodes, uid), '越权发布成员')
      if (has(users, uid)) {
        sameKeys(users[uid], u)
        check(users[uid].home === subject && users[uid].epoch === u.epoch, '需要签名迁移凭据')
      }
      users[uid] = member(u)
    }
    for (const [uid, u] of Object.entries(users)) {
      if (u.home === subject && !has(data.users, uid)) u.suspended = true
    }
    reference = b
  } else if (op === 'transfer') {
    check(has(users, a) && users[a].home === id && !users[a].suspended && self.active, '无法迁移该成员')
    check(b !== id && has(nodes, b) && nodes[b].active)
    subject = a
    const db = store(dir, id)
    try {
      const mail = db.prepare('SELECT payload FROM inbox WHERE recipient=? ORDER BY seq').all(a)
      const next = { ...users[a], home: b, epoch: users[a].epoch + 1 }
      const packet = signed(creds.secret, {
        v: 1,
        type: 'transfer',
        issuer: id,
        target: b,
        targetKey: nodes[b].pub,
        user: a,
        member: next,
        mail: mail.map((row) => JSON.parse(row.payload)),
      })
      const digest = fingerprint(packet.body)
      reg.pending ??= {}
      check(!reg.pending[a] || reg.pending[a].digest === digest, '存在未完成的迁移')
      exportFile(c, packet)
      reg.pending[a] = { digest, next }
      reference = b
    } finally {
      db.close()
    }
  } else if (op === 'accept-transfer') {
    const packet = read(a),
      origin = identifier(JSON.parse(packet.body).issuer)
    check(origin !== id && has(nodes, origin) && nodes[origin].active && self.active)
    const data = verified(nodes[origin].pub, packet)
    subject = identifier(data.user)
    check(short(b, 100), '需要迁入核验工单编号')
    check(data.v === 1 && data.type === 'transfer' && data.target === id && data.targetKey === self.pub)
    const old = users[subject],
      next = member(data.member)
    check(
      old?.home === origin &&
        !old.suspended &&
        next.home === id &&
        !next.suspended &&
        next.epoch === old.epoch + 1,
      '迁移凭据已失效',
    )
    sameKeys(old, next)
    const db = store(dir, id)
    try {
      tx(db, () => {
        for (const env of data.mail) {
          check(
            env.to === subject &&
              has(users, env.from) &&
              short(env.id, 64) &&
              short(env.data, 64000) &&
              short(env.wrapped, 512),
            '信箱含未知成员或无效信件',
          )
          db.prepare('INSERT OR IGNORE INTO inbox(recipient,sender,id,payload) VALUES(?,?,?,?)').run(
            subject,
            env.from,
            env.id,
            JSON.stringify(env),
          )
        }
      })
    } finally {
      db.close()
    }
    users[subject] = next
    reg.receipts ??= {}
    reg.receipts[subject] = {
      v: 1,
      type: 'transfer-receipt',
      issuer: id,
      origin,
      user: subject,
      epoch: next.epoch,
      binding: binding(next),
      digest: fingerprint(packet.body),
    }
    reference = b
  } else if (op === 'receipt') {
    check(has(reg.receipts || {}, a) && users[a].home === id, '未完成迁入')
    exportFile(b, signed(creds.secret, reg.receipts[a]))
    return info
  } else if (op === 'finish-transfer') {
    const packet = read(a)
    subject = identifier(JSON.parse(packet.body).user)
    const pending = reg.pending?.[subject]
    check(pending, '无待确认的迁出')
    const target = pending.next.home
    const receipt = verified(nodes[target].pub, packet)
    check(
      nodes[target].active &&
        receipt.v === 1 &&
        receipt.type === 'transfer-receipt' &&
        receipt.issuer === target &&
        receipt.origin === id &&
        receipt.epoch === pending.next.epoch &&
        receipt.digest === pending.digest,
      '迁移回执不匹配',
    )
    // Pre-v4 handoffs still finish bilaterally. Only a keyed receipt is portable.
    if (receipt.binding !== undefined) {
      check(receipt.binding === binding(pending.next), '迁移身份不匹配')
      reg.routes ??= {}
      reg.routes[subject] = signed(creds.secret, {
        v: 1,
        type: 'route',
        issuer: id,
        target,
        user: subject,
        receipt: packet,
        inviteOnly: !!reg.inviteOnly,
      })
    }
    users[subject] = pending.next
    delete reg.pending[subject]
    reference = target
  } else if (op === 'route-export') {
    check(has(reg.routes || {}, a), '找不到已签收的迁移路由')
    const route = reg.routes[a]
    const data = verified(self.pub, route)
    const receipt = verified(nodes[data.target].pub, data.receipt)
    check(users[a].home === data.target && users[a].epoch === receipt.epoch, '仅可导出当前路由')
    exportFile(b, route)
    return info
  } else if (op === 'route-import') {
    const packet = read(a),
      origin = identifier(JSON.parse(packet.body).issuer)
    check(
      origin !== id && has(nodes, origin) && nodes[origin].active && self.active,
      '迁出方尚未获准互联',
    )
    const data = verified(nodes[origin].pub, packet)
    const target = identifier(data.target)
    subject = identifier(data.user)
    check(data.v === 1 && data.type === 'route' && data.inviteOnly === !!reg.inviteOnly)
    check(
      target !== origin && target !== id && has(nodes, target) && nodes[target].active,
      '迁入方尚未获准互联',
    )
    const receipt = verified(nodes[target].pub, data.receipt)
    const current = users[subject]
    check(
      current?.home === origin &&
        receipt.type === 'transfer-receipt' &&
        receipt.v === 1 &&
        receipt.origin === origin &&
        receipt.issuer === target &&
        receipt.user === subject &&
        receipt.epoch === current.epoch + 1 &&
        receipt.binding === binding(current),
      '拒绝旧版或不匹配的路由',
    )
    users[subject] = { ...current, home: target, epoch: receipt.epoch }
    reference = origin + ' -> ' + target
  } else check(false)
  reg.revision++
  appendFileSync(
    dir + '/admin.jsonl',
    JSON.stringify({ op, subject, reference, at: new Date().toISOString() }) + '\n',
    { mode: 0o600 },
  )
  write(path, reg)
  return { id, op, subject, revision: reg.revision }
}
