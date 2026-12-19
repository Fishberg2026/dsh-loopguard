// Unit checks for the default reasoning rules: tight loops are cut, long cycles are not.
// Run: node test/unit-tight.mjs
// With sessions folders as arguments it replays every recorded reasoning block through the
// DEFAULT rules and prints which blocks would be cut (positions and numbers only):
//   node test/unit-tight.mjs <sessions folder>... [--skip <session-id>:<turn>]
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { apply, DEFAULTS } from '../index.js'
import { fakeCtx, readSession } from './harness.mjs'

let passed = 0
async function check(label, fn) {
  try { await fn(); passed++; console.log('ok   ', label) } catch (error) { console.log('FAIL ', label, '\n     ', error.message); process.exitCode = 1 }
}
const origWarn = console.warn
console.warn = () => {}

const word = i => `w${(i * 7919) % 10007}x${(i * 104729) % 9973}`
const fresh = (n, seed = 0) => Array.from({ length: n }, (_, i) => Array.from({ length: 9 }, (_, j) => word(seed + i * 9 + j)).join(' ') + '.').join(' ')
const short4 = 'Maybe the approval is about the script run rather than the file write. But wait, hold on, let me reconsider what the skill actually says here. The sandbox blocked the command, so the repair path seems closed. Actually the default mode is workspace-write, which already failed twice. '

/** Runs text through the guard as one reasoning block; returns how the stream ended and where. */
async function guardRun(text, config = {}) {
  const chunks = [{ type: 'block-start', index: 0, blockType: 'reasoning' }]
  for (let i = 0; i < text.length; i += 25) chunks.push({ type: 'reasoning-delta', index: 0, text: text.slice(i, i + 25) })
  chunks.push({ type: 'finish', reason: { kind: 'stop' } })
  async function* provider() { for (const chunk of chunks) yield chunk }
  const ctx = fakeCtx(); apply(ctx, { logFile: null, traceFile: null, ...config })
  let chars = 0; let last
  for await (const chunk of ctx.waterfallSync('llm/stream', [{}], () => provider())) { if (chunk.type === 'reasoning-delta') chars += chunk.text.length; last = chunk }
  return { cut: last.reason.kind === 'error', code: last.reason.failure?.code, chars }
}

await check('one line repeated is cut within about 1100 characters of its start', async () => {
  const lead = fresh(150)
  const result = await guardRun(lead + '\n' + "'-','='?\n\n".repeat(600))
  assert.equal(result.code, 'LOOP_GUARD_REASONING_LOOP')
  assert.ok(result.chars - lead.length < 1200, `cut ${result.chars - lead.length} chars into the loop`)
})

await check('two short sentences going round are cut', async () => {
  const lead = fresh(150)
  const result = await guardRun(lead + '\n' + 'Let me make the tool call now.\n\nOkay, let me actually check the environment for audio generation capability.\n\n'.repeat(120), { phraseRepetition: false, wordRepetition: false })
  assert.ok(result.cut)
  assert.ok(result.chars - lead.length < 1300, `cut ${result.chars - lead.length} chars into the loop`)
})

await check('four short sentences going round (about 50 words) are cut by the wider window', async () => {
  const lead = fresh(150)
  const result = await guardRun(lead + ' ' + short4.repeat(40), { phraseRepetition: false, wordRepetition: false })
  assert.ok(result.cut)
  assert.ok(result.chars - lead.length < 2400, `cut ${result.chars - lead.length} chars into the loop`)
})

await check('a long cycle (about 900 characters a round) is NOT cut', async () => {
  const round = fresh(10, 40000) + ' '
  assert.ok(round.length > 800)
  const result = await guardRun(fresh(100) + ' ' + round.repeat(30))
  assert.equal(result.cut, false)
})

await check('quoting the same paragraph three times is NOT cut', async () => {
  const quote = '"Given an array nums of size n, you can perform the following operation any number of times: eliminate the pair with the minimum sum and replace them with their sum. Return the minimum number of operations to make the array non-decreasing."'
  const text = [fresh(20), quote, fresh(25, 3000), quote, fresh(25, 6000), quote, fresh(20, 9000)].join('\n\n')
  assert.equal((await guardRun(text)).cut, false)
})

await check('ordinary thinking and a hand trace are NOT cut', async () => {
  assert.equal((await guardRun(fresh(1500))).cut, false)
  const trace = Array.from({ length: 60 }, (_, s) => `Sample ${s}: 1 2 4 3 5\n- i=0: [2,1,4,3,${s % 7}] no\n- i=1: [1,4,2,${s % 5},5] no\n- i=2: [1,2,3,4,5] yes -> "Yes" (expected Yes)`).join('\n')
  assert.equal((await guardRun(fresh(30) + '\n' + trace)).cut, false)
})

console.warn = origWarn
console.log(`\n${passed} checks passed${process.exitCode ? ', some FAILED' : ''}`)

// ---- optional corpus replay with the default configuration ----
const roots = []; const skips = new Set()
for (let i = 2; i < process.argv.length; i++) { if (process.argv[i] === '--skip') skips.add(process.argv[++i]); else roots.push(process.argv[i]) }
if (roots.length) {
  console.warn = () => {}
  function* walk(dir) { for (const entry of fs.readdirSync(dir, { withFileTypes: true })) { const full = path.join(dir, entry.name); if (entry.isDirectory()) yield* walk(full); else if (entry.name.endsWith('.jsonl.zstd')) yield full } }
  let blocks = 0; const rows = []
  for (const root of roots) for (const file of walk(root)) {
    let events; try { events = readSession(file) } catch { continue }
    const sid = path.basename(path.dirname(file))
    for (const event of events) {
      if (event.type !== 'assistant/message' && event.type !== 'assistant/attempt') continue
      if (skips.has(`${sid}:${event.data.turn}`)) continue
      for (const record of event.data.stream ?? []) {
        if (record.type !== 'reasoning-chunks') continue
        const text = record.texts.join(''); if (text.length < 1000) continue
        blocks++
        const logged = []
        const ctx = fakeCtx(); apply(ctx, { logFile: null, traceFile: null })
        const chunks = [{ type: 'block-start', index: 0, blockType: 'reasoning' }, ...record.texts.map(piece => ({ type: 'reasoning-delta', index: 0, text: piece })), { type: 'finish', reason: { kind: 'stop' } }]
        async function* provider() { for (const chunk of chunks) yield chunk }
        let chars = 0; let last
        for await (const chunk of ctx.waterfallSync('llm/stream', [{}], () => provider())) { if (chunk.type === 'reasoning-delta') chars += chunk.text.length; last = chunk }
        if (last.reason.kind === 'error') rows.push({ session: sid.slice(8, 16), turn: event.data.turn, step: event.data.step, kind: event.type === 'assistant/attempt' ? 'discarded-then' : 'kept-then', chars: text.length, cutAt: chars, detail: last.reason.failure?.message?.slice(0, 80) })
      }
    }
  }
  console.log(JSON.stringify({ blocks, wouldCut: rows.length }))
  for (const row of rows) console.log(JSON.stringify(row))
}
