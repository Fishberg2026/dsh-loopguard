// Unit checks for the sustained-recycling rule. Run: node test/unit-recycle.mjs
// With a sessions folder as argument it also replays every recorded reasoning block
// through the rule and prints where it fires (positions and numbers only):
//   node test/unit-recycle.mjs C:\Users\<you>\.dsh\sessions [--skip <session-id>:<turn>]
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { apply, DEFAULTS } from '../index.js'
import { RecycleWatch, RepetitionWatch, recycleRatio } from '../lib/detectors.js'
import { fakeCtx, readSession } from './harness.mjs'

let passed = 0
async function check(label, fn) {
  try { await fn(); passed++; console.log('ok   ', label) } catch (error) { console.log('FAIL ', label, '\n     ', error.message); process.exitCode = 1 }
}
const origWarn = console.warn
console.warn = () => {}

const unique = n => Array.from({ length: n }, (_, i) => `w${(i * 7919) % 10007}x${(i * 104729) % 9973}`).join(' ')
// A paraphrase-style loop: the same handful of sentences come back in changing order.
const sentences = [
  'Maybe the approval is about the script run rather than the file write.',
  'But wait, hold on, let me reconsider what the skill actually says here.',
  'The sandbox blocked the command, so the repair path seems closed.',
  'Actually the default mode is workspace-write, which already failed twice.',
  'So the only remaining option would be to ask the user for confirmation.',
  'Hmm, but the instruction said not to change the sandbox permissions.',
]
const dither = n => Array.from({ length: n }, (_, i) => sentences[(i * 5 + (i % 3)) % sentences.length]).join(' ')
const watchOptions = { recentChars: 2000, historyChars: 12000, gram: 40, ratio: 0.2, sustainChars: 5000, checkEveryChars: 250 }
function feed(watch, text) {
  for (let i = 0; i < text.length; i += 25) { const hit = watch.push(text.slice(i, i + 25)); if (hit) return { at: i + 25, ...hit } }
  return undefined
}

await check('recycleRatio: fresh text scores 0, text copied from just before scores high', () => {
  const fresh = unique(2500)
  assert.ok(recycleRatio(fresh, { recentChars: 2000, historyChars: 12000, gram: 40 }) < 0.02)
  const copied = fresh.slice(0, 14000) + fresh.slice(3000, 5000)
  assert.ok(recycleRatio(copied, { recentChars: 2000, historyChars: 12000, gram: 40 }) > 0.9)
})

await check('RecycleWatch: long fresh thinking never fires', () => {
  assert.equal(feed(new RecycleWatch(watchOptions), unique(8000)), undefined)
})

await check('RecycleWatch: a one-off restatement (a spike) does not fire', () => {
  const fresh = unique(6000)
  const text = fresh.slice(0, 20000) + fresh.slice(2000, 5000) + unique(9000).slice(30000)
  assert.equal(feed(new RecycleWatch(watchOptions), text), undefined)
})

await check('RecycleWatch: sustained circling fires within a few thousand characters of its start', () => {
  const lead = unique(4000)                      // ~44k chars of real thinking first
  const hit = feed(new RecycleWatch(watchOptions), lead + ' ' + dither(400))
  assert.ok(hit, 'did not fire')
  const past = hit.at - lead.length
  assert.ok(past > 5000 && past < 9000, `fired ${past} chars into the circling`)
})

await check('guard: the rule is off by default and discards the response when switched on', async () => {
  const chunks = [{ type: 'block-start', index: 0, blockType: 'reasoning' }]
  const text = unique(1500) + ' ' + dither(400)
  for (let i = 0; i < text.length; i += 25) chunks.push({ type: 'reasoning-delta', index: 0, text: text.slice(i, i + 25) })
  chunks.push({ type: 'finish', reason: { kind: 'stop' } })
  async function* provider() { for (const chunk of chunks) yield chunk }
  const drain = async config => {
    const ctx = fakeCtx(); apply(ctx, { logFile: null, traceFile: null, repetition: true, reasoningRepetitionTiers: [], sentenceRepetition: false, wordRepetition: false, phraseRepetition: false, ...config })
    const out = []
    for await (const chunk of ctx.waterfallSync('llm/stream', [{}], () => provider())) out.push(chunk)
    return out.at(-1)
  }
  assert.equal((await drain({})).reason.kind, 'stop')
  const on = await drain({ recycleRepetition: true })
  assert.equal(on.reason.failure?.code, 'LOOP_GUARD_REASONING_LOOP')
})

console.warn = origWarn
console.log(`\n${passed} checks passed${process.exitCode ? ', some FAILED' : ''}`)

// ---- optional corpus replay ----
const root = process.argv[2]
if (root && fs.existsSync(root)) {
  const skips = new Set()
  for (let i = 3; i < process.argv.length; i++) if (process.argv[i] === '--skip') skips.add(process.argv[++i])
  function* walk(dir) { for (const entry of fs.readdirSync(dir, { withFileTypes: true })) { const full = path.join(dir, entry.name); if (entry.isDirectory()) yield* walk(full); else if (entry.name.endsWith('.jsonl.zstd')) yield full } }
  const totals = { blocks: 0, currentRule: 0, recycleRule: 0, both: 0 }
  const rows = []
  for (const file of walk(root)) {
    let events; try { events = readSession(file) } catch { continue }
    const sid = path.basename(path.dirname(file))
    for (const event of events) {
      if (event.type !== 'assistant/message' && event.type !== 'assistant/attempt') continue
      if (skips.has(`${sid}:${event.data.turn}`)) continue
      for (const record of event.data.stream ?? []) {
        if (record.type !== 'reasoning-chunks') continue
        totals.blocks++
        const current = { tiers: DEFAULTS.reasoningRepetitionTiers.map(tier => new RepetitionWatch({ minChars: tier.windowChars, windowChars: tier.windowChars, gram: DEFAULTS.reasoningRepetitionGram, ratio: tier.ratio, checkEveryChars: DEFAULTS.reasoningRepetitionCheckEveryChars })), push(piece) { let hit; for (const tier of this.tiers) { const value = tier.push(piece); if (value !== undefined && hit === undefined) hit = value } return hit } }
        const recycle = new RecycleWatch({ recentChars: DEFAULTS.recycleRecentChars, historyChars: DEFAULTS.recycleHistoryChars, gram: DEFAULTS.repetitionGram, ratio: DEFAULTS.recycleRatio, sustainChars: DEFAULTS.recycleSustainChars, checkEveryChars: 250 })
        let a; let b; let chars = 0
        for (const piece of record.texts) {
          chars += piece.length
          if (a === undefined && current.push(piece) !== undefined) a = chars
          if (b === undefined && recycle.push(piece)) b = chars
        }
        if (a !== undefined) totals.currentRule++
        if (b !== undefined) totals.recycleRule++
        if (a !== undefined && b !== undefined) totals.both++
        if (a !== undefined || b !== undefined) rows.push({ session: sid.slice(8, 16), turn: event.data.turn, step: event.data.step, chars, currentRuleAt: a ?? null, recycleRuleAt: b ?? null })
      }
    }
  }
  console.log(JSON.stringify(totals))
  for (const row of rows) console.log(JSON.stringify(row))
}
