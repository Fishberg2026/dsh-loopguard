// Replay recorded DSH session logs through the guard and report where it would
// have intervened. Prints positions and numbers only, never message text.
//
//   node test/replay.mjs <sessions-root-or-file> [more roots...] [--skip <session-id>:<turn>]
//
// Timing is simulated from the recorded chunk times, so the silence rule is
// evaluated against the real gaps without waiting for them.
import fs from 'node:fs'
import path from 'node:path'
import { DEFAULTS } from '../index.js'
import { RepetitionWatch, WordWatch, PhraseWatch } from '../lib/detectors.js'
import { expandStream, readSession } from './harness.mjs'

const args = process.argv.slice(2)
const skips = new Set()
const skipSessions = []
const roots = []
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--skip') skips.add(args[++i])
  else if (args[i] === '--skip-session') skipSessions.push(args[++i])   // never opened at all
  else roots.push(args[i])
}

function* sessionFiles(root) {
  const stat = fs.statSync(root)
  if (stat.isFile()) { yield root; return }
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const full = path.join(root, entry.name)
    if (skipSessions.some(part => full.includes(part))) continue
    if (entry.isDirectory()) yield* sessionFiles(full)
    else if (entry.name.endsWith('.jsonl.zstd')) yield full
  }
}

const config = DEFAULTS
const totals = { files: 0, unreadable: 0, attempts: 0, reasoningLoop: 0, outputLoop: 0, stalledToolCall: 0, stalled: 0, maxTokens: 0 }
const hits = []

for (const root of roots) {
  for (const file of sessionFiles(root)) {
    let events
    try { events = readSession(file) } catch { totals.unreadable++; continue }
    totals.files++
    const sessionId = path.basename(path.dirname(file))
    for (const event of events) {
      if (event.type !== 'assistant/message' && event.type !== 'assistant/attempt') continue
      const stream = event.data?.stream
      if (!Array.isArray(stream)) continue
      const { turn, step } = event.data
      if (skips.has(`${sessionId}:${turn}`)) continue
      totals.attempts++
      const blocks = new Map()
      let open
      let last = 0
      let first = 0
      let finish
      let tripped
      let outTokens = 0
      for (const { time, chunk } of expandStream(stream)) {
        if (tripped) break
        if (first === 0) first = time
        // Silence rule against the recorded gap before this chunk.
        if (last !== 0 && finish === undefined && chunk.type !== 'usage') {
          const openBlock = open === undefined ? undefined : blocks.get(open)
          const inTool = openBlock?.type === 'tool-call'
          const limit = (inTool ? config.toolCallSilenceSeconds : config.otherSilenceSeconds) * 1000
          if (time - last >= limit) {
            tripped = { kind: inTool ? 'stalledToolCall' : 'stalled', afterMs: last - first + limit, gapMs: time - last, tokensBefore: outTokens }
            break
          }
        }
        last = time
        if (chunk.type === 'block-start') { blocks.set(chunk.index, { type: chunk.blockType }); open = chunk.index }
        else if (chunk.type === 'finish') finish = chunk.reason?.kind
        else if (chunk.type === 'reasoning-delta' || chunk.type === 'text-delta' || chunk.type === 'tool-call-delta') {
          outTokens++
          let block = blocks.get(chunk.index)
          if (!block) blocks.set(chunk.index, block = { type: chunk.type.replace('-delta', '') })
          open = chunk.index
          const delta = chunk.type === 'tool-call-delta' ? chunk.argumentsDelta ?? '' : chunk.text ?? ''
          if (!delta) continue
          block.watches ??= block.type === 'reasoning'
            ? config.reasoningRepetitionTiers.map(tier => new RepetitionWatch({ minChars: tier.windowChars, windowChars: tier.windowChars, gram: config.reasoningRepetitionGram, ratio: tier.ratio, checkEveryChars: config.reasoningRepetitionCheckEveryChars }))
            : [new RepetitionWatch({ minChars: config.repetitionMinChars, windowChars: config.repetitionWindowChars, gram: config.repetitionGram, ratio: config.outputRepetitionRatio, checkEveryChars: config.repetitionCheckEveryChars })]
          let ratio
          for (const watch of block.watches) { const value = watch.push(delta); if (value !== undefined && ratio === undefined) ratio = value }
          if (ratio === undefined && block.type === 'reasoning') {
            block.word ??= new WordWatch({ window: config.wordWindow, ratio: config.wordRatio, sustainWords: config.wordSustainWords })
            block.phrase ??= new PhraseWatch({ phrases: config.phraseList, window: config.phraseWindowWords, count: config.phraseCount })
            const rule = config.wordRepetition && block.word.push(delta) ? 'word'
              : config.phraseRepetition && block.phrase.push(delta) ? 'phrase' : undefined
            if (rule) tripped = { kind: 'reasoningLoop', rule, afterMs: time - first, tokensBefore: outTokens }
          }
          if (ratio !== undefined) {
            tripped = {
              kind: block.type === 'reasoning' ? 'reasoningLoop' : 'outputLoop',
              block: block.type, afterMs: time - first, tokensBefore: outTokens, ratio: Number(ratio.toFixed(2)),
            }
          }
        }
      }
      const recordedOut = event.data.usage?.outputTokens
      if (tripped) {
        totals[tripped.kind]++
        hits.push({ session: sessionId.slice(8, 16), turn, step, ...tripped, recordedOutputTokens: recordedOut ?? null })
      } else if (finish === 'max-tokens') {
        totals.maxTokens++
        hits.push({ session: sessionId.slice(8, 16), turn, step, kind: 'maxTokens(recover at turn end)', recordedOutputTokens: recordedOut ?? null })
      }
    }
  }
}

console.log(JSON.stringify(totals))
for (const hit of hits) console.log(JSON.stringify(hit))
