import { checkModels } from './lib/model.js'
import { existsSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { read, check, has } from './lib/base.js'
import { archive } from './lib/archive.js'
import { commands, federation } from './lib/federation.js'
import { init, run, admin, seed } from './lib/network.js'

process.umask(0o077)
const dir = resolve(process.env.LIAN_DIR || '.lian')
const [command = 'demo', ...args] = process.argv.slice(2)
try {
  if (['init', 'demo'].includes(command)) {
    if (init(dir, Number(process.env.LIAN_PORT || 8400)) && command === 'demo')
      writeFileSync(dir + '/demo', '')
  }
  if (command === 'run' || command === 'demo') {
    const reg = read(dir + '/network.json')
    check(
      args.every((id) => has(reg.nodes, id) || has(reg.users, id)),
      '未知节点',
    )
    const net = await run(dir, args.length ? args : null)
    if (
      command === 'demo' &&
      !reg.local &&
      existsSync(dir + '/demo') &&
      !net.agents.lin.state().events.length
    )
      await seed(net.agents)
    console.log(
      reg.mode === 'site'
        ? '连屿 · ' + reg.local + ' 已启动，端口 ' + reg.nodes[reg.local].port
        : '连屿 · 本地试点  |  私人登录链接，请勿分享',
    )
    for (const id of Object.keys(net.agents)) {
      console.log(
        reg.users[id].name +
          '  http://127.0.0.1:' +
          reg.users[id].port +
          '/#' +
          read(dir + '/' + id + '/key.json').token,
      )
    }
    for (const signal of ['SIGINT', 'SIGTERM'])
      process.once(signal, async () => {
        await net.stop()
      })
  } else if (command === 'check-models' || commands.includes(command)) {
    const result =
      command === 'check-models' ? await checkModels() : await federation(dir, command, ...args)
    console.log(JSON.stringify(result, null, 2))
    if (result.ok === false) process.exitCode = 1
  } else if (['backup', 'restore'].includes(command)) {
    archive(dir, command, args[0], args[1], process.env.LIAN_PASSPHRASE)
  } else if (command !== 'init') console.log(JSON.stringify(admin(dir, command, ...args), null, 2))
} catch (e) {
  console.error(e.message)
  process.exit(1)
}
