import { readFileSync } from 'node:fs'
import { createHmac } from 'node:crypto'
import { check, key, short } from './base.js'
import { fingerprint } from './roster.js'

const lifetime = 7 * 86400000
const tokenPattern = /^[a-zA-Z0-9_-]{43}$/
export const addressOf = (user) => 'lian:' + fingerprint(user.pub)
export const invitationProof = (token, sender) =>
  createHmac('sha256', token).update(sender).digest('base64url')
export const validProof = (s) => typeof s === 'string' && tokenPattern.test(s)
export const connectionTypes = ['connect', 'approve-contact', 'decline-contact', 'disconnect']

export function parseInvite(input, users) {
  check(short(input, 1024), '请粘贴邀请链接或邀请码')
  const code = input.trim().split('#').at(-1)
  const [address, token, ...extra] = code.split('.')
  check(/^lian:[a-f0-9]{64}$/.test(address) && validProof(token) && !extra.length, '邀请码格式有误')
  const to = Object.keys(users).find((id) => addressOf(users[id]) === address)
  check(to, '名片不在当前互信网络内', 404)
  return { to, token, address }
}
export function cardLink(reg, me, card) {
  const user = reg.users[me],
    node = reg.nodes[user.home]
  if (!card || card.home !== user.home || card.epoch !== user.epoch || card.expires <= Date.now())
    return null
  return {
    ...card,
    url:
      (node.origin || 'http://127.0.0.1:' + node.port) + '/card#' + addressOf(user) + '.' + card.token,
  }
}
export function profile(input) {
  check(short(input.bio, 120) && !/[\p{C}]/u.test(input.bio), '简介需为 1–120 字的单行文本')
  check(['message', 'meeting', 'both'].includes(input.service))
  return { bio: input.bio.trim(), service: input.service }
}
export function publication(reg, me, input) {
  return {
    ...profile(input),
    home: reg.users[me].home,
    epoch: reg.users[me].epoch,
    token: key(),
    expires: Date.now() + lifetime,
  }
}

// Read-only visitor page. Only the opaque invitation and the opt-in fields leave the card owner.
export function cardStore(db, id, registry) {
  db.exec(`CREATE TABLE IF NOT EXISTS cards(
    owner TEXT PRIMARY KEY, digest TEXT NOT NULL UNIQUE, epoch INTEGER NOT NULL,
    bio TEXT NOT NULL, service TEXT NOT NULL, expires INTEGER NOT NULL)`)
  const purge = db.prepare('DELETE FROM cards WHERE expires<=?')
  purge.run(Date.now())
  const assets = new Map([
    ['/card', ['card.html', 'text/html']],
    ['/card.js', ['card.js', 'text/javascript']],
    ['/card.css', ['card.css', 'text/css']],
  ])
  function lookup(token, expected) {
    const reg = registry()
    check(validProof(token), '名片不可用', 404)
    purge.run(Date.now())
    const row = db.prepare('SELECT * FROM cards WHERE digest=?').get(fingerprint(token))
    const u = row && reg.users[row.owner]
    check(
      u &&
        (!expected || expected === row.owner) &&
        u.home === id &&
        u.epoch === row.epoch &&
        !u.suspended &&
        !reg.pending?.[row.owner] &&
        reg.nodes[id].active &&
        row.expires > Date.now(),
      '名片不可用或已过期',
      404,
    )
    return {
      address: addressOf(u),
      name: u.name,
      domain: reg.nodes[id].label,
      bio: row.bio,
      service: row.service,
      expires: row.expires,
    }
  }
  function publish(owner, value) {
    const reg = registry(),
      u = reg.users[owner]
    check(u.home === id && !u.suspended && !reg.pending?.[owner], '无法发布名片', 403)
    const { bio, service } = profile(value)
    check(
      /^[0-9a-f]{64}$/.test(value.digest) &&
        Number.isSafeInteger(value.expires) &&
        value.expires > Date.now() &&
        value.expires <= Date.now() + lifetime + 60000,
    )
    db.prepare(
      'INSERT INTO cards VALUES (?,?,?,?,?,?) ON CONFLICT(owner) DO UPDATE SET digest=excluded.digest,epoch=excluded.epoch,bio=excluded.bio,service=excluded.service,expires=excluded.expires',
    ).run(owner, value.digest, u.epoch, bio, service, value.expires)
    return { expires: value.expires }
  }
  function revoke(owner) {
    db.prepare('DELETE FROM cards WHERE owner=?').run(owner)
    return { revoked: true }
  }
  function visit(req, res, input) {
    if (req.method === 'GET' && assets.has(req.url)) {
      const [file, mime] = assets.get(req.url)
      res.setHeader('Content-Type', mime + '; charset=utf-8')
      res.end(readFileSync(new URL('../web/' + file, import.meta.url)))
      return
    }
    check(req.url === '/v1/card' && input && typeof input.code === 'string', '未找到页面', 404)
    const [address, token, ...extra] = input.code.split('.')
    const card = lookup(token)
    check(card.address === address && !extra.length, '名片不可用', 404)
    return card
  }
  return { visit, lookup, publish, revoke }
}
