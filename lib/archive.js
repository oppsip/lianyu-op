import { scryptSync, createPublicKey } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { read, write, bytes, check, has, key, open, seal, database } from './base.js'

function derive(pass, salt) {
  check(typeof pass === 'string' && pass.length >= 14, '请设置至少 14 位的 LIAN_PASSPHRASE')
  return scryptSync(pass, bytes(salt), 32, { N: 65536, r: 8, p: 1, maxmem: 128 * 1024 * 1024 })
}
// Offline backup, including queued messages and keys. Do not run two copies of one identity.
export function archive(dir, op, id, file, pass) {
  const reg = read(dir + '/network.json')
  check(has(reg.users, id) && file && (!reg.local || reg.local === id))
  const folder = dir + '/' + id,
    path = folder + '/personal.sqlite'
  if (op === 'backup') {
    check(existsSync(path), '此用户尚未启动')
    const db = database(path)
    try {
      const stats = db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get()
      check(!stats.busy, '请先停用个人节点')
      const data = {
        creds: read(folder + '/key.json'),
        database: readFileSync(path).toString('base64url'),
        contacts: Object.entries(reg.users).map(([id, u]) => ({ id, name: u.name, pub: u.pub })),
      }
      const salt = key()
      writeFileSync(file, JSON.stringify({ v: 1, salt, data: seal(derive(pass, salt), data) }), {
        mode: 0o600,
        flag: 'wx',
      })
    } finally {
      db.close()
    }
  } else {
    check(op === 'restore' && !existsSync(folder), '仅允许恢复至不存在的个人目录')
    const blob = read(file)
    check(blob.v === 1)
    const restored = open(derive(pass, blob.salt), blob.data)
    const pub = (k) => createPublicKey(k).export({ type: 'spki', format: 'pem' })
    const { creds } = restored
    check(
      creds.id === id &&
        pub(creds.secret) === reg.users[id].pub &&
        pub(creds.boxSecret) === reg.users[id].box,
      '身份与目录不匹配',
    )
    for (const c of restored.contacts)
      check(has(reg.users, c.id) && reg.users[c.id].pub === c.pub, '联系人身份已变化')
    mkdirSync(folder, { mode: 0o700 })
    write(folder + '/key.json', { ...creds, token: key(), pbx: key() })
    writeFileSync(path, bytes(restored.database), { mode: 0o600, flag: 'wx' })
  }
}
