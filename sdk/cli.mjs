#!/usr/bin/env node
import { createClient } from './index.js'

try {
  const [cmd = 'session', first, second, third] = process.argv.slice(2)
  const client = createClient({ port: Number(process.env.LIAN_PORT), token: process.env.LIAN_APP_TOKEN })
  const actions = new Map([
    ['session', client.session],
    ['events', () => client.events(Number(first || 0))],
    ['chat', () => client.chat(first, second)],
    ['invite', () => client.invite(first, second, third)],
    ['status', () => client.status(first)],
  ])
  if (!actions.has(cmd)) throw Error('可用命令 session / events / chat / invite / status')
  console.log(JSON.stringify(await actions.get(cmd)(), null, 2))
} catch (e) {
  console.error(e.status || '客户端错误', e.message)
  process.exitCode = 1
}
