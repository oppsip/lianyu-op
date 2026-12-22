#!/usr/bin/env node
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { read } from '../lib/base.js'
import { agi } from './voicemail.mjs'

process.umask(0o077)
try {
  const config = read(process.argv[2])
  await agi(process.stdin, process.stdout, config, async (file) => {
    const { stdout } = await promisify(execFile)(config.transcriber, [file], {
      timeout: 90000,
      maxBuffer: 65536,
    })
    return stdout
  })
} catch {
  console.error('连屿电话转写投递失败')
  process.exitCode = 1
}
