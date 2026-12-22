import { createServer } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync, writeFileSync, renameSync } from 'node:fs'
import {
  randomBytes,
  sign,
  verify,
  createCipheriv,
  createDecipheriv,
  publicEncrypt,
  privateDecrypt,
} from 'node:crypto'

export const read = (file) => JSON.parse(readFileSync(file, 'utf8'))
export function write(file, data) {
  writeFileSync(file + '.tmp', JSON.stringify(data, null, 2), { mode: 0o600 })
  renameSync(file + '.tmp', file)
}
export function check(ok, msg = '请求无效', status = 400) {
  if (!ok) throw Object.assign(new Error(msg), { status })
}
export const key = () => randomBytes(32).toString('base64url')
export const bytes = (str) => Buffer.from(str, 'base64url')
export const has = (map, id) => typeof id === 'string' && Object.hasOwn(map, id)
export const short = (s, n = 1500) => typeof s === 'string' && s.trim().length && s.length <= n
export function database(file) {
  const db = new DatabaseSync(file)
  db.exec('PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL')
  return db
}
export function tx(db, callback) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const value = callback()
    db.exec('COMMIT')
    return value
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
}

// Sign the exact JSON bytes. The receiver never re-serializes untrusted values to verify.
export function signed(privateKey, data) {
  const body = JSON.stringify(data)
  return { body, sig: sign(null, Buffer.from(body), privateKey).toString('base64url') }
}
export function verified(publicKey, packet) {
  check(
    typeof packet?.body === 'string' &&
      typeof packet.sig === 'string' &&
      verify(null, Buffer.from(packet.body), publicKey, bytes(packet.sig)),
    '签名不可信',
    403,
  )
  return JSON.parse(packet.body)
}
export function seal(secret, value) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', secret, iv)
  const data = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64url')
}
export function open(secret, value) {
  const b = bytes(value)
  const c = createDecipheriv('aes-256-gcm', secret, b.subarray(0, 12))
  c.setAuthTag(b.subarray(12, 28))
  return JSON.parse(Buffer.concat([c.update(b.subarray(28)), c.final()]))
}
export function envelope(to, event, signingKey) {
  const secret = randomBytes(32)
  const wrapped = publicEncrypt({ key: to.box, oaepHash: 'sha256' }, secret).toString('base64url')
  return {
    id: event.id,
    from: event.from,
    to: event.to,
    wrapped,
    data: seal(secret, signed(signingKey, event)),
  }
}
export function unpack(me, sender, env) {
  const secret = privateDecrypt({ key: me.boxSecret, oaepHash: 'sha256' }, bytes(env.wrapped))
  const proof = open(secret, env.data)
  const event = verified(sender.pub, proof)
  check(['to', 'from', 'id'].every((k) => env[k] === event[k]))
  return { event, proof }
}

// Test adapter runs the same HTTP handlers without a network listener.
const local = new Map()
export async function dispatch(port, path, { method = 'POST', headers = {}, body = '' } = {}) {
  const http = local.get(port)
  if (!http) throw new Error('offline')
  const req = {
    url: path,
    method,
    headers: { host: '127.0.0.1:' + port, ...headers },
    setEncoding() {},
    async *[Symbol.asyncIterator]() {
      yield body
    },
  }
  return new Promise((resolve) => {
    const res = {
      statusCode: 200,
      headers: {},
      setHeader(k, v) {
        this.headers[k] = v
      },
      end(data) {
        this.writableEnded = true
        resolve({ status: this.statusCode, body: data, headers: this.headers })
      },
    }
    http.emit('request', req, res)
  })
}
export function server(port, handler) {
  const origin = 'http://127.0.0.1:' + port
  const http = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'",
    )
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    try {
      check(
        req.headers.host === origin.slice(7) && (!req.headers.origin || req.headers.origin === origin),
        '来源不可信',
        403,
      )
      let data
      if (req.method === 'POST') {
        check(req.headers['content-type'] === 'application/json')
        let raw = ''
        req.setEncoding('utf8')
        for await (const chunk of req) {
          raw += chunk
          check(raw.length <= 256000, '请求过大', 413)
        }
        try {
          data = JSON.parse(raw)
        } catch {
          check(false)
        }
        check(data && typeof data === 'object')
      } else check(req.method === 'GET')
      const result = await handler(req, res, data)
      if (!res.writableEnded) res.end(JSON.stringify(result))
    } catch (e) {
      if (!e.status) console.error(e.message)
      res.statusCode = e.status || 500
      res.end(JSON.stringify({ error: e.status ? e.message : '节点内部错误' }))
    }
  })
  if (process.env.LIAN_TEST_TRANSPORT === 'memory') {
    check(!local.has(port), 'port already in use')
    local.set(port, http)
    http.close = (done) => {
      local.delete(port)
      http.emit('close')
      done?.()
    }
    return http
  }
  http.requestTimeout = 10000
  return new Promise((resolve, reject) =>
    http.once('error', reject).listen(port, '127.0.0.1', () => resolve(http)),
  )
}

export async function post(port, path, payload, token, timeout = 4500) {
  const options = {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(timeout),
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: 'Bearer ' + token } : {}),
    },
    body: JSON.stringify(payload),
  }
  if (local.size && (typeof port === 'number' || process.env.LIAN_TEST_TRANSPORT === 'memory')) {
    const reply = await dispatch(port, path, options)
    const value = JSON.parse(reply.body)
    check(reply.status === 200, value.error, reply.status)
    return value
  }
  const address = typeof port === 'number' ? 'http://127.0.0.1:' + port : port
  check(
    typeof port === 'number' ||
      (typeof address === 'string' && address.startsWith('https://') && !token),
    '无效的节点地址',
  )
  const response = await fetch(address + path, options)
  const result = await response.json()
  check(response.ok, result.error, response.status)
  return result
}
