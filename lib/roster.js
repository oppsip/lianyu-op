import { createHash, createPublicKey } from 'node:crypto'
import { check, has, short, verified } from './base.js'

export const fingerprint = (pub) => createHash('sha256').update(pub).digest('hex')

export function identifier(id) {
  check(
    typeof id === 'string' && /^[a-z][a-z0-9_-]{1,31}$/.test(id) && !(id in Object.prototype),
    '无效节点或账号标识',
  )
  return id
}
export function display(name) {
  check(short(name, 48) && !/[<>&"'\p{C}]/u.test(name), '无效显示名称')
  return name
}
export function portNumber(port) {
  const n = Number(port)
  check(Number.isInteger(n) && n >= 1024 && n <= 65535, '端口应为 1024–65535')
  return n
}
// Endpoints are selected by the importing administrator, never by a signed roster.
export function endpoint(text) {
  if (/^\d+$/.test(text)) return { port: portNumber(text) }
  const u = new URL(text)
  check(u.protocol === 'https:' && u.origin === text, '请使用端口号或 HTTPS 源地址')
  return { origin: u.origin }
}
function validKey(pub, type = 'ed25519') {
  check(short(pub, 2048))
  const key = createPublicKey(pub)
  check(
    key.asymmetricKeyType === type &&
      (type !== 'rsa' || key.asymmetricKeyDetails.modulusLength === 2048) &&
      key.export({ type: 'spki', format: 'pem' }) === pub,
    '公钥格式不匹配',
  )
  return pub
}
export function member(u) {
  check(typeof u.suspended === 'boolean' && Number.isSafeInteger(u.epoch) && u.epoch >= 0)
  return {
    name: display(u.name),
    pub: validKey(u.pub),
    box: validKey(u.box, 'rsa'),
    home: identifier(u.home),
    suspended: u.suspended,
    epoch: u.epoch,
  }
}
export function policy({ operator, contact, hours, terms }) {
  const url = new URL(terms)
  check(
    url.protocol === 'https:' && !url.username && !url.password && short(terms, 512),
    '规则地址须为 HTTPS',
  )
  check(Number.isSafeInteger(hours) && hours >= 1 && hours <= 720, '请填写 1–720 的反馈小时数')
  check(
    short(contact, 100) && !/[^a-zA-Z0-9@.+_-]/.test(contact) && /^[^@]+@[^@]+$/.test(contact),
    '请填写申诉邮箱',
  )
  return { operator: display(operator), contact, hours, terms: url.href }
}
export function site(node) {
  check(['服务节点', '企业节点'].includes(node.role) && typeof node.active === 'boolean')
  return {
    label: display(node.label),
    role: node.role,
    pub: validKey(node.pub),
    active: node.active,
    ...(node.policy ? { policy: policy(node.policy) } : {}),
  }
}
export function roster(reg, localOnly = false) {
  const nodes = {},
    users = {}
  for (const [id, n] of Object.entries(reg.nodes)) {
    if (!localOnly || id === reg.local) nodes[id] = site(n)
  }
  for (const [id, u] of Object.entries(reg.users)) {
    if (has(nodes, u.home)) users[id] = member(u)
  }
  return {
    v: 1,
    inviteOnly: !!reg.inviteOnly,
    type: localOnly ? 'members' : 'directory',
    issuer: reg.local,
    revision: reg.revision,
    nodes,
    users,
  }
}

// Only the direct operator and its members matter. Importing another site's
// roster increments the global revision without changing this content.
export function membershipDigest(reg, id) {
  const users = Object.keys(reg.users)
    .filter((uid) => reg.users[uid].home === id)
    .sort()
    .map((uid) => [uid, member(reg.users[uid])])
  return fingerprint(JSON.stringify([1, id, !!reg.inviteOnly, site(reg.nodes[id]), users]))
}

export function pinned(packet, pin, type) {
  const body = JSON.parse(packet.body)
  const id = identifier(body.issuer)
  const pub = validKey(type === 'identity' ? body.pub : body.nodes[id].pub)
  check(fingerprint(pub) === pin, '公钥指纹不符')
  verified(pub, packet)
  check(body.v === 1 && body.type === type, '签名用途不匹配')
  return body
}
export function sameKeys(a, b) {
  check(a.pub === b.pub && a.box === b.box, '拒绝覆盖已绑定的身份密钥')
}

// The direct home is pinned by the user. It vouches for peer membership, but
// cannot silently swap a contact key on subsequent refreshes.
export function updateDirectory(reg, data, route) {
  const me = reg.local,
    home = identifier(data.issuer)
  check(
    reg.mode === 'person' && data.type === 'directory' && data.v === 1 && data.users[me]?.home === home,
    '未获本运营方准入',
  )
  check(!!data.inviteOnly === !!reg.inviteOnly, '联系策略不匹配')
  const old = reg.users[me],
    switching = old.home && old.home !== home
  check(Number.isSafeInteger(data.revision) && data.revision > 0)
  if (switching) check(route && data.users[me].epoch > old.epoch, '迁移版本无效')
  else check(data.revision >= reg.revision, '拒绝旧版名册')
  const nodes = {},
    users = {}
  for (const [id, n] of Object.entries(data.nodes)) {
    identifier(id)
    if (has(reg.nodes, id)) sameKeys(n, reg.nodes[id])
    nodes[id] = site(n)
  }
  check(has(nodes, home))
  Object.assign(
    nodes[home],
    route ||
      (reg.nodes[home].origin ? { origin: reg.nodes[home].origin } : { port: reg.nodes[home].port }),
  )
  for (const [id, u] of Object.entries(data.users)) {
    identifier(id)
    check(!has(nodes, id) && has(nodes, u.home))
    if (has(reg.users, id)) {
      const prev = reg.users[id]
      sameKeys(prev, u)
      check(
        u.epoch >= prev.epoch && (!prev.home || prev.home === u.home || u.epoch > prev.epoch),
        '路由版本无效',
      )
    }
    users[id] = member(u)
  }
  // Keep history intelligible if a migration destination lacks a prior peer.
  for (const [id, u] of Object.entries(reg.users)) {
    if (has(users, id)) continue
    check(!has(nodes, id) && !has(users, u.home), '目录冲突')
    users[id] = { ...u, suspended: true }
    nodes[u.home] ??= { ...reg.nodes[u.home], active: false }
  }
  users[me].port = old.port
  return { ...reg, nodes, users, revision: data.revision }
}
