import { createInterface } from 'node:readline'
import { resolve } from 'node:path'
import { init, run, seed } from '../lib/network.js'
import { check, has } from '../lib/base.js'

process.umask(0o077)
process.env.LIAN_TEST_TRANSPORT = 'memory'
const dir = resolve('.lian-console')
const fresh = init(dir)
const net = await run(dir)
const agents = net.agents
let id = 'lin'
const help = `连屿 · 单机演示，运营节点和个人节点在同一进程内。仅用于测试数据。
身份 lin / su / chen / lu / ye
  use su                           切换身份
  chat lin 你好                     发消息
  grant lin on                     自动回复空闲查询，off 撤销
  invite lin 2099-01-02T14:30 评审  发起预约（北京时间）
  accept 6 | decline 6 | cancel 6  处理第 6 条消息中的邀请
  report 4 原因                     举报第 4 条来信
  block su on                      屏蔽，off 解除
  list | help | quit               查看消息、帮助、退出`
function show() {
  const { events, tasks } = agents[id].state()
  console.log('当前身份 @' + id)
  events.forEach((e, i) => {
    const task = tasks.find((t) => t.id === e.id)
    console.log(
      i + 1,
      e.from + ' → ' + e.to,
      e.type,
      e.text || '',
      task ? [task.slot, task.state, task.hint].join(' ') : '',
      e.status,
    )
  })
}
async function runCommand(line) {
  const [op, to, arg, ...rest] = line.trim().split(/\s+/)
  if (op === 'help') return console.log(help)
  if (op === 'use') {
    check(has(agents, to), '未知身份')
    id = to
  } else if (op !== 'list') {
    let input = { op, to }
    if (['accept', 'decline', 'cancel', 'report'].includes(op)) {
      const e = agents[id].state().events[Number(to) - 1]
      check(e, '消息不存在')
      input = { op, to: e.from === id ? e.to : e.from, ref: e.id, text: [arg, ...rest].join(' ') }
    } else if (op === 'grant' || op === 'block') {
      check(['on', 'off'].includes(arg))
      input.on = arg === 'on'
    } else if (op === 'invite') {
      input.slot = arg
      input.text = rest.join(' ')
    } else if (op === 'chat') input.text = [arg, ...rest].join(' ')
    else throw Error('输入 help 查看命令')
    const result = await agents[id].act(input)
    if (result.caseId) console.log('举报已提交', result.caseId)
    await agents[id].sync()
    await agents[input.to].sync()
    await agents[id].sync()
  }
  show()
}
try {
  if (fresh) await seed(agents)
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  console.log(help)
  show()
  if (process.stdin.isTTY) rl.prompt()
  for await (const line of rl) {
    if (line.trim() === 'quit') break
    try {
      await runCommand(line)
    } catch (e) {
      console.error(e.message)
    }
    if (process.stdin.isTTY) rl.prompt()
  }
} finally {
  await net.stop()
}
