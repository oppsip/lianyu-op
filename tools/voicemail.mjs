#!/usr/bin/env node
// Local Asterisk AGI entrypoint. Configure a dedicated consented inbound extension.
import { createInterface } from 'node:readline'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { post, check } from '../lib/base.js'

export async function deliver(config, caller, text) {
  check(config.token && Number.isInteger(config.port))
  return post(
    config.port,
    '/v1/voicemail',
    { caller: caller.slice(0, 60), text: text.trim().slice(0, 4000) },
    config.token,
  )
}
export async function agi(input, output, config, transcribe, submit = deliver) {
  const lines = createInterface({ input, crlfDelay: Infinity })
  const reader = lines[Symbol.asyncIterator]()
  const read = async () => (await reader.next()).value
  const send = async (cmd) => {
    output.write(cmd + '\n')
    return await read()
  }
  const success = (s) => /^200 result=\d+/.test(s)
  let dir
  try {
    let caller = '未知号码'
    for (let line; (line = await read());) {
      if (line.startsWith('agi_callerid: ')) caller = line.slice(14) || caller
    }
    check(success(await send('ANSWER')))
    // The operator-supplied prompt identifies the AI assistant, explains recording
    // and asks for opt-in via DTMF 1. No opt-in, no recording.
    if (!/^200 result=1(?:\s|$)/.test(await send('GET DATA lian-consent 6000 1'))) return
    dir = mkdtempSync(tmpdir() + '/lian-pbx-')
    const file = dir + '/message'
    await send('RECORD FILE ' + file + ' wav "#" 60000 0 BEEP s=4')
    if (!existsSync(file + '.wav')) return
    output.write('HANGUP\n')
    const text = await transcribe(file + '.wav')
    if (text.trim()) await submit(config, caller, text)
  } finally {
    lines.close()
    if (dir) rmSync(dir, { force: true, recursive: true })
  }
}
