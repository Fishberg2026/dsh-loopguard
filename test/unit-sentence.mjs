// Unit checks for the sentence-replay rule. Run: node test/unit-sentence.mjs
// With sessions folders as arguments it replays every recorded reasoning block and prints
// where the default rules fire (positions and numbers only):
//   node test/unit-sentence.mjs <sessions folder>... [--skip <session-id>:<turn>]
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { apply, DEFAULTS } from '../index.js'
import { PhraseWatch, RepetitionWatch, SentenceWatch, WordWatch } from '../lib/detectors.js'
import { fakeCtx, readSession } from './harness.mjs'

let passed = 0
async function check(label, fn) {
  try { await fn(); passed++; console.log('ok   ', label) } catch (error) { console.log('FAIL ', label, '\n     ', error.message); process.exitCode = 1 }
}
const origWarn = console.warn
console.warn = () => {}

const word = i => `w${(i * 7919) % 10007}x${(i * 104729) % 9973}`
const fresh = (n, seed = 0) => Array.from({ length: n }, (_, i) => Array.from({ length: 9 }, (_, j) => word(seed + i * 9 + j)).join(' ') + '.').join(' ')
const cycle = [
  'Maybe the approval is about the script run rather than the file write.',
  'But wait, hold on, let me reconsider what the skill actually says here.',
  'The sandbox blocked the command, so the repair path seems closed.',
  'Actually the default mode is workspace-write, which already failed twice.',
]
function feed(watch, text, step = 25) {
  for (let i = 0; i < text.length; i += step) { const hit = watch.push(text.slice(i, i + step)); if (hit) return { at: i + step, ...hit } }
  return undefined
}

await check('fresh thinking never fires', () => {
  assert.equal(feed(new SentenceWatch(), fresh(2000)), undefined)
})

await check('a cycle is caught during its third pass', () => {
  const lead = fresh(300)
  const loop = Array.from({ length: 10 }, () => cycle.join(' ')).join(' ')
  const hit = feed(new SentenceWatch(), lead + ' ' + loop)
  assert.ok(hit, 'did not fire')
  const passes = (hit.at - lead.length) / (cycle.join(' ').length + 1)
  assert.ok(passes > 2 && passes <= 4.6, `fired after ${passes.toFixed(1)} passes`)
})

await check('a long cycle (longer than the character window) is caught too', () => {
  const body = fresh(120, 50000)                    // ~10k chars per pass
  const hit = feed(new SentenceWatch(), fresh(200) + ' ' + [body, body, body, body].join(' '))
  assert.ok(hit, 'did not fire')
  assert.ok(hit.at - fresh(200).length < body.length * 2 + 2500, 'fired late')
})

await check('saying things twice is not a loop', () => {
  const body = fresh(60, 90000)
  assert.equal(feed(new SentenceWatch(), fresh(200) + ' ' + body + ' ' + body + ' ' + fresh(200, 200000)), undefined)
})

await check('traces and enumerations that differ by a number are not replays', () => {
  const trace = Array.from({ length: 400 }, (_, i) => `For index ${i} the running total becomes ${i * 3} and we continue.`).join('\n')
  assert.equal(feed(new SentenceWatch(), trace), undefined)
})

await check('short fillers repeated many times are ignored', () => {
  const text = Array.from({ length: 300 }, (_, i) => `Let me check. ${fresh(1, i * 100)} Wait, no.`).join(' ')
  assert.equal(feed(new SentenceWatch(), text), undefined)
})

await check('chunk boundaries do not change the result', () => {
  const text = fresh(100) + ' ' + Array.from({ length: 6 }, () => cycle.join(' ')).join(' ')
  const a = feed(new SentenceWatch(), text, 1); const b = feed(new SentenceWatch(), text, 997)
  assert.ok(a && b); assert.equal(a.sentences, b.sentences)
})

await check('word rule: a few short words going round are caught within about 100 words', () => {
  const lead = fresh(300)
  const loop = Array.from({ length: 200 }, () => "Wait. Ok. Let's do it.").join(' ')
  const hit = feed(new WordWatch(), lead + ' ' + loop)
  assert.ok(hit, 'did not fire')
  assert.ok(hit.at - lead.length < 700, `fired ${hit.at - lead.length} chars into the loop`)
})

await check('word rule: fresh prose and a hand trace of small numbers do not fire', () => {
  assert.equal(feed(new WordWatch(), fresh(2000)), undefined)
  const trace = Array.from({ length: 4 }, (_, s) => `Sample ${s}: 1 2 4 3 5\n- i=0: [2,1,4,3,5] no\n- i=1: [1,4,2,3,5] no\n- i=2: [1,2,3,4,5] yes\n- i=3: [1,2,3,5,4] no`).join('\n')
  assert.equal(feed(new WordWatch(), fresh(50) + '\n' + trace + '\n' + fresh(50, 7000)), undefined)
})

await check('word rule: chunk boundaries do not change the result', () => {
  const text = fresh(40) + ' ' + Array.from({ length: 120 }, () => 'ok so wait no').join('. ')
  const a = feed(new WordWatch(), text, 1); const b = feed(new WordWatch(), text, 997)
  assert.ok(a && b)
})

await check('guard: the word rule discards a short-word loop that the sentence rule cannot see', async () => {
  const text = fresh(100) + ' ' + Array.from({ length: 200 }, () => "Wait. Ok. Let's do it.").join(' ')
  const chunks = [{ type: 'block-start', index: 0, blockType: 'reasoning' }]
  for (let i = 0; i < text.length; i += 25) chunks.push({ type: 'reasoning-delta', index: 0, text: text.slice(i, i + 25) })
  chunks.push({ type: 'finish', reason: { kind: 'stop' } })
  const run = async config => {
    async function* provider() { for (const chunk of chunks) yield chunk }
    const ctx = fakeCtx(); apply(ctx, { logFile: null, traceFile: null, reasoningRepetitionTiers: [], phraseRepetition: false, ...config })
    const out = []
    for await (const chunk of ctx.waterfallSync('llm/stream', [{}], () => provider())) out.push(chunk)
    return out.at(-1)
  }
  assert.equal((await run({})).reason.failure?.code, 'LOOP_GUARD_REASONING_LOOP')
  assert.equal((await run({ wordRepetition: false })).reason.kind, 'stop')
})

const restarts = ['Let me act now.', 'Let me check the environment for audio generation capability.', 'Let me look at the MCP resources and the local setup.', 'Okay, let me actually make the tool call now.', 'Let me do a quick environment check.', 'Let me act.']
const restartLoop = n => Array.from({ length: n }, (_, i) => restarts[(i * 5 + (i % 4)) % restarts.length]).join('\n')

await check('phrase rule: "let me" restarts are caught within about 700 characters', () => {
  const lead = fresh(200)
  const hit = feed(new PhraseWatch(), lead + '\n' + restartLoop(80))
  assert.ok(hit, 'did not fire')
  assert.equal(hit.phrase, 'let me')
  assert.ok(hit.at - lead.length < 750, `fired ${hit.at - lead.length} chars in`)
})

await check('phrase rule: a "let me" every dozen words is ordinary thinking', () => {
  const text = Array.from({ length: 300 }, (_, i) => `Let me ${fresh(1, i * 50)} ${word(i)} ${word(i + 7)}.`).join(' ')
  assert.equal(feed(new PhraseWatch(), text), undefined)
  assert.equal(feed(new PhraseWatch(), fresh(2000)), undefined)
})

await check('phrase rule: chunk boundaries do not change the result, other phrases can be listed', () => {
  const text = fresh(50) + '\n' + restartLoop(60)
  const a = feed(new PhraseWatch(), text, 1); const b = feed(new PhraseWatch(), text, 997)
  assert.ok(a && b); assert.equal(a.count, 13); assert.equal(b.count, 13)
  const zh = Array.from({ length: 40 }, () => '让我再检查一遍环境。').join('')
  assert.ok(feed(new PhraseWatch({ phrases: ['让我'], count: 8 }), zh))
})

await check('guard: the phrase rule discards a restart loop early and can be switched off', async () => {
  const text = fresh(100) + '\n' + restartLoop(60)
  const chunks = [{ type: 'block-start', index: 0, blockType: 'reasoning' }]
  for (let i = 0; i < text.length; i += 25) chunks.push({ type: 'reasoning-delta', index: 0, text: text.slice(i, i + 25) })
  chunks.push({ type: 'finish', reason: { kind: 'stop' } })
  const run = async config => {
    async function* provider() { for (const chunk of chunks) yield chunk }
    const ctx = fakeCtx(); apply(ctx, { logFile: null, traceFile: null, sentenceRepetition: false, reasoningRepetitionTiers: [], ...config })
    const out = []
    for await (const chunk of ctx.waterfallSync('llm/stream', [{}], () => provider())) out.push(chunk)
    return out.at(-1)
  }
  assert.equal((await run({})).reason.failure?.code, 'LOOP_GUARD_REASONING_LOOP')
  assert.equal((await run({ phraseRepetition: false })).reason.kind, 'stop')
})

await check('guard: sentence rule is off by default, works for reasoning when switched on, ignores answer text', async () => {
  const text = fresh(100) + ' ' + Array.from({ length: 8 }, () => cycle.join(' ')).join(' ')
  const run = async (config, blockType, deltaType) => {
    const chunks = [{ type: 'block-start', index: 0, blockType }]
    for (let i = 0; i < text.length; i += 25) chunks.push({ type: deltaType, index: 0, text: text.slice(i, i + 25) })
    chunks.push({ type: 'finish', reason: { kind: 'stop' } })
    async function* provider() { for (const chunk of chunks) yield chunk }
    const ctx = fakeCtx(); apply(ctx, { logFile: null, traceFile: null, reasoningRepetitionTiers: [], outputRepetitionRatio: 2, ...config })
    const out = []
    for await (const chunk of ctx.waterfallSync('llm/stream', [{}], () => provider())) out.push(chunk)
    return out
  }
  const on = await run({ sentenceRepetition: true }, 'reasoning', 'reasoning-delta')
  assert.equal(on.at(-1).reason.failure?.code, 'LOOP_GUARD_REASONING_LOOP')
  assert.ok(on.length < 100 + 4.6 * cycle.join(' ').length / 25 + 400)
  assert.equal((await run({}, 'reasoning', 'reasoning-delta')).at(-1).reason.kind, 'stop')
  assert.equal((await run({ sentenceRepetition: true }, 'text', 'text-delta')).at(-1).reason.kind, 'stop')
})

console.warn = origWarn
console.log(`\n${passed} checks passed${process.exitCode ? ', some FAILED' : ''}`)

// ---- optional corpus replay ----
const roots = []; const skips = new Set()
for (let i = 2; i < process.argv.length; i++) { if (process.argv[i] === '--skip') skips.add(process.argv[++i]); else roots.push(process.argv[i]) }
if (roots.length) {
  function* walk(dir) { for (const entry of fs.readdirSync(dir, { withFileTypes: true })) { const full = path.join(dir, entry.name); if (entry.isDirectory()) yield* walk(full); else if (entry.name.endsWith('.jsonl.zstd')) yield full } }
  const totals = { blocks: 0, gramRule: 0, sentenceRule: 0, wordRule: 0, phraseRule: 0, both: 0 }
  const rows = []
  for (const root of roots) for (const file of walk(root)) {
    let events; try { events = readSession(file) } catch { continue }
    const sid = path.basename(path.dirname(file))
    for (const event of events) {
      if (event.type !== 'assistant/message' && event.type !== 'assistant/attempt') continue
      if (skips.has(`${sid}:${event.data.turn}`)) continue
      for (const record of event.data.stream ?? []) {
        if (record.type !== 'reasoning-chunks') continue
        totals.blocks++
        const gram = { tiers: DEFAULTS.reasoningRepetitionTiers.map(tier => new RepetitionWatch({ minChars: tier.windowChars, windowChars: tier.windowChars, gram: DEFAULTS.reasoningRepetitionGram, ratio: tier.ratio, checkEveryChars: DEFAULTS.reasoningRepetitionCheckEveryChars })), push(piece) { let hit; for (const tier of this.tiers) { const value = tier.push(piece); if (value !== undefined && hit === undefined) hit = value } return hit } }
        const sentence = new SentenceWatch({ minTokens: DEFAULTS.sentenceMinTokens, window: DEFAULTS.sentenceWindow, hits: DEFAULTS.sentenceHits, occurrences: DEFAULTS.sentenceOccurrences })
        const word = new WordWatch({ window: DEFAULTS.wordWindow, ratio: DEFAULTS.wordRatio, sustainWords: DEFAULTS.wordSustainWords })
        const phrase = new PhraseWatch({ phrases: DEFAULTS.phraseList, window: DEFAULTS.phraseWindowWords, count: DEFAULTS.phraseCount })
        let a; let b; let w; let p; let chars = 0
        for (const piece of record.texts) {
          chars += piece.length
          if (a === undefined && gram.push(piece) !== undefined) a = chars
          if (b === undefined && sentence.push(piece)) b = chars
          if (w === undefined && word.push(piece)) w = chars
          if (p === undefined && phrase.push(piece)) p = chars
        }
        if (a !== undefined) totals.gramRule++
        if (b !== undefined) totals.sentenceRule++
        if (w !== undefined) totals.wordRule++
        if (p !== undefined) totals.phraseRule++
        if (a !== undefined && b !== undefined) totals.both++
        if (a !== undefined || b !== undefined || w !== undefined || p !== undefined) rows.push({ session: sid.slice(8, 16), turn: event.data.turn, step: event.data.step, kind: event.type === 'assistant/attempt' ? 'discarded' : 'kept', chars, gramRuleAt: a ?? null, sentenceRuleAt: b ?? null, wordRuleAt: w ?? null, phraseRuleAt: p ?? null })
      }
    }
  }
  console.log(JSON.stringify(totals))
  for (const row of rows) console.log(JSON.stringify(row))
}
