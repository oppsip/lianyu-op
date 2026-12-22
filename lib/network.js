import { appendFileSync, mkdirSync, existsSync } from 'node:fs'
import { generateKeyPairSync } from 'node:crypto'
import { read, write, key, check, has } from './base.js'
import { operator, moveMailbox, store } from './operator.js'
import { personal } from './personal.js'

function pair(type) {
  return generateKeyPairSync(type, {
    ...(type === 'rsa' ? { modulusLength: 2048 } : {}),
    privateKeyEncoding: { format: 'pem', type: 'pkcs8' },
    publicKeyEncoding: { format: 'pem', type: 'spki' },
  })
}
export function provision(dir, id, personal) {
  mkdirSync(dir + '/' + id, { mode: 0o700 })
  const { publicKey: pub, privateKey: secret } = pair('ed25519')
  const box = personal ? pair('rsa') : null
  write(dir + '/' + id + '/key.json', {
    id,
    secret,
    ...(personal
      ? {
          token: key(),
          pbx: key(),
          vault: key(),
          boxSecret: box.privateKey,
        }
      : {}),
  })
  return { pub, ...(personal ? { box: box.publicKey } : {}) }
}

export function init(dir, base = 8400) {
  if (existsSync(dir + '/network.json')) return false
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const nodes = {},
    users = {}
  nodes.bay = { label: '云湾通信', role: '服务节点', active: true, port: base, ...provision(dir, 'bay') }
  nodes.pine = {
    label: '松屿科技',
    role: '企业节点',
    active: true,
    port: base + 1,
    ...provision(dir, 'pine'),
  }
  nodes.lake = {
    label: '澄湖通信',
    role: '服务节点',
    active: true,
    port: base + 2,
    ...provision(dir, 'lake'),
  }
  for (const [id, name, home] of [
    ['lin', '林澈', 'bay'],
    ['su', '苏遥', 'pine'],
    ['chen', '陈之南', 'lake'],
    ['lu', '陆一鸣', 'bay'],
    ['ye', '叶青', 'pine'],
  ]) {
    users[id] = {
      name,
      home,
      suspended: false,
      port: base + 10 + Object.keys(users).length,
      ...provision(dir, id, true),
    }
  }
  write(dir + '/network.json', { nodes, users })
  return true
}

export function admin(dir, op, id, arg, reason) {
  const path = dir + '/network.json',
    reg = read(path),
    { nodes, users } = reg
  check(!reg.local || reg.mode === 'site', '请在运营方目录执行')
  if (op === 'cases' || op === 'review') {
    check(has(nodes, id) && (!reg.local || reg.local === id), '仅可管理本节点工单')
    const db = store(dir, id)
    try {
      check(!reg.local || reg.mode === 'site', '请在运营方目录执行')
      if (op === 'cases') return db.prepare('SELECT * FROM cases').all()
      check(
        arg &&
          reason &&
          reason.length <= 500 &&
          db.prepare('UPDATE cases SET decision=? WHERE id=?').run(reason, arg).changes,
      )
    } finally {
      db.close()
    }
  } else if (op === 'node') {
    check(has(nodes, id) && ['on', 'off'].includes(arg))
    nodes[id].active = arg === 'on'
  } else {
    check(has(users, id) && (!reg.local || users[id].home === reg.local), '仅可管理本地成员')
    check(!reg.pending?.[id], '成员迁出中，请先完成交接')
    if (op === 'move') {
      check(!reg.local, '独立运营方请使用 transfer 和 accept-transfer')
      check(has(nodes, arg) && nodes[arg].active && users[id].home !== arg)
      moveMailbox(dir, users[id].home, arg, id)
      users[id].home = arg
    } else {
      check(op === 'account' && ['suspend', 'restore'].includes(arg) && reason)
      users[id].suspended = arg === 'suspend'
    }
  }
  appendFileSync(
    dir + '/admin.jsonl',
    JSON.stringify({ op, id, arg, reason, at: new Date().toISOString() }) + '\n',
    { mode: 0o600 },
  )
  if (reg.local) reg.revision++
  write(path, reg)
  return '已更新'
}
export async function run(dir, selected) {
  const reg = read(dir + '/network.json'),
    agents = {},
    servers = []
  if (reg.local) {
    check(!selected || selected.every((id) => id === reg.local), '禁止启动非本地节点')
    check(reg.mode !== 'person' || reg.users[reg.local].home, '个人节点尚未绑定')
    selected = [reg.local]
  }
  async function stop() {
    await Promise.all(
      servers
        .splice(0)
        .reverse()
        .map((s) => new Promise((resolve) => s.close(resolve))),
    )
  }
  try {
    for (const id of Object.keys(reg.nodes)) {
      if (!selected || selected.includes(id)) servers.push(await operator(dir, id))
    }
    for (const id of Object.keys(reg.users)) {
      if (selected && !selected.includes(id)) continue
      const { listener, agent } = await personal(dir, id)
      servers.push(listener)
      agents[id] = agent
    }
  } catch (e) {
    await stop()
    throw e
  }
  return { agents, stop }
}
export async function seed(agents) {
  const { lin, su, lu, chen, ye } = agents
  const send = async (a, to, text) => {
    await a.act({ op: 'chat', text, to })
    await a.sync()
    await agents[to].sync()
  }
  await send(ye, 'lin', '设计稿已经更新到共享空间了。')
  await send(lu, 'lin', '周末一起去看展吗？')
  await send(chen, 'lin', '好，等你确认时间。')
  await send(su, 'lin', '早上好！新版本的交互方案我看完了。')
  await send(lin, 'su', '太好了，我们找个时间一起过一遍吧。')
  const slot = new Date(Date.now() + 32 * 3600000).toISOString().slice(0, 10) + 'T14:30'
  await su.act({ op: 'invite', to: 'lin', text: '产品交互方案评审', slot })
  await su.sync()
  await lin.sync()
}
