// Unit checks for the guard. Run: node test/unit.mjs
import assert from 'node:assert/strict'
import { apply } from '../index.js'
import {
  repetitionRatio, alternatingRun, errorStreak, callKey, looksLikeToolCallText,
} from '../lib/detectors.js'
import { fakeAgent, fakeCtx, sleep } from './harness.mjs'

let passed = 0
async function check(label, fn) {
  try { await fn(); passed++; console.log('ok   ', label) } catch (error) { console.log('FAIL ', label, '\n     ', error.message); process.exitCode = 1 }
}

const quiet = { logFile: null, traceFile: null }
const origWarn = console.warn
console.warn = () => {}

// Non-repeating filler: every 40-character window differs because each word embeds a changing number.
const prose = Array.from({ length: 3000 }, (_, i) => `w${(i * 7919) % 10007}x${(i * 104729) % 9973}`).join(' ')
const loopy = 'Let me make the tool call now.\n\nOkay, let me actually check the environment for audio generation capability.\n\n'.repeat(120)

/** A provider stream built from chunks; records whether the consumer closed it early. */
function provider(chunks, { delayAfter, delayMs = 0 } = {}) {
  const state = { closed: false, served: 0 }
  async function* generate() {
    try {
      for (let i = 0; i < chunks.length; i++) {
        if (delayAfter !== undefined && i === delayAfter) await sleep(delayMs)
        state.served++
        yield chunks[i]
      }
    } finally {
      state.closed = true
    }
  }
  return { stream: generate(), state }
}

function deltas(type, index, text, size = 20) {
  const out = []
  for (let i = 0; i < text.length; i += size) out.push({ type, index, text: text.slice(i, i + size) })
  return out
}

async function drain(ctx, source, options = {}) {
  const out = []
  for await (const chunk of ctx.waterfallSync('llm/stream', [options], () => source.stream)) out.push(chunk)
  return out
}

function start(ctx, agent, turn = 1, step = 1, id = `a${turn}.${step}`) {
  ctx.emit('agent/assistant-stream', { agent, frame: { type: 'start', attemptId: id, turn, step } })
  return id
}
function chunk(ctx, agent, id, c) {
  ctx.emit('agent/assistant-stream', { agent, frame: { type: 'chunk', attemptId: id, chunk: c } })
}
function end(ctx, agent, id) {
  ctx.emit('agent/assistant-stream', { agent, frame: { type: 'end', attemptId: id, outcome: { kind: 'committed', eventType: 'assistant/message' } } })
}
const requestError = (ctx, agent, code, turn = 1, step = 1) =>
  ctx.waterfall('agent/request-error', [{ agent, turn, step, provider: 'p', failure: { code, message: 'm' } }], async () => undefined)

// ---- detectors ----

await check('repetitionRatio: distinct prose scores low, looped text scores high', () => {
  assert.ok(repetitionRatio(prose, { windowChars: 6000, gram: 40 }) < 0.05)
  assert.ok(repetitionRatio(loopy, { windowChars: 6000, gram: 40 }) > 0.9)
  assert.equal(repetitionRatio('short', { windowChars: 6000, gram: 40 }), 0)
})

await check('alternatingRun: counts A,B,A,B tail only', () => {
  assert.equal(alternatingRun(['a', 'b', 'a', 'b', 'a', 'b']), 6)
  assert.equal(alternatingRun(['x', 'a', 'b', 'a', 'b']), 4)
  assert.equal(alternatingRun(['a', 'a', 'a', 'a']), 0)
  assert.equal(alternatingRun(['a', 'b', 'c', 'a', 'b']), 2)
  assert.equal(alternatingRun(['a', 'b', 'a']), 0)
})

await check('errorStreak: same tool failing with varied arguments', () => {
  const e = (name, key, isError = true) => ({ name, key, isError })
  assert.equal(errorStreak([e('pwsh', '1'), e('pwsh', '2'), e('pwsh', '3'), e('pwsh', '4')]), 4)
  assert.equal(errorStreak([e('pwsh', '1'), e('pwsh', '1'), e('pwsh', '1')]), 0)
  assert.equal(errorStreak([e('pwsh', '1'), e('read', '2'), e('pwsh', '3')]), 0)
  assert.equal(errorStreak([e('pwsh', '1'), e('pwsh', '2', false)]), 0)
})

await check('callKey: key order does not matter', () => {
  assert.equal(callKey('t', { a: 1, b: { c: 2, d: 3 } }), callKey('t', { b: { d: 3, c: 2 }, a: 1 }))
  assert.notEqual(callKey('t', { a: 1 }), callKey('t', { a: 2 }))
})

await check('looksLikeToolCallText: recognises written-out calls, ignores prose', () => {
  assert.ok(looksLikeToolCallText('<tool_call>\n{"name":"read","arguments":{"path":"a"}}\n</tool_call>'))
  assert.ok(!looksLikeToolCallText('Sure.\n```json\n{"name": "pwsh", "arguments": {"command": "ls"}}\n```'))
  assert.ok(looksLikeToolCallText('[TOOL_CALLS]read{"path":"a"}'))
  assert.ok(!looksLikeToolCallText('The answer is 42. Here is some JSON: {"a": 1}'))
  assert.ok(!looksLikeToolCallText(''))
})

// ---- 1. stream watchdog ----

await check('stream: looping reasoning ends as a failed attempt and the provider stream is closed', async () => {
  const ctx = fakeCtx()
  apply(ctx, quiet)
  const source = provider([
    { type: 'block-start', index: 0, blockType: 'reasoning' },
    ...deltas('reasoning-delta', 0, loopy),
    { type: 'finish', reason: { kind: 'stop' } },
  ])
  const out = await drain(ctx, source)
  const last = out.at(-1)
  assert.equal(last.type, 'finish')
  assert.equal(last.reason.kind, 'error')
  assert.equal(last.reason.failure.code, 'LOOP_GUARD_REASONING_LOOP')
  assert.ok(out.length < 420, `passed ${out.length} chunks before stopping`)
  await sleep(20)
  assert.equal(source.state.closed, true)
  ctx.dispose()
})

await check('stream: ordinary long reasoning passes through unchanged', async () => {
  const ctx = fakeCtx()
  apply(ctx, quiet)
  const chunks = [
    { type: 'block-start', index: 0, blockType: 'reasoning' },
    ...deltas('reasoning-delta', 0, prose),
    { type: 'finish', reason: { kind: 'stop' } },
  ]
  const out = await drain(ctx, provider(chunks))
  assert.deepEqual(out, chunks)
  ctx.dispose()
})

await check('stream: repetitive text output needs the stronger threshold', async () => {
  const ctx = fakeCtx()
  apply(ctx, quiet)
  const table = Array.from({ length: 300 }, (_, i) => `| row ${i} | value ${i * 31 % 977} | status ok | owner team-${i % 17} |\n`).join('')
  const tableChunks = [{ type: 'block-start', index: 0, blockType: 'text' }, ...deltas('text-delta', 0, table), { type: 'finish', reason: { kind: 'stop' } }]
  assert.equal((await drain(ctx, provider(tableChunks))).at(-1).reason.kind, 'stop')
  const same = 'The quick brown fox jumps over the lazy dog again.\n'.repeat(300)
  const sameChunks = [{ type: 'block-start', index: 0, blockType: 'text' }, ...deltas('text-delta', 0, same), { type: 'finish', reason: { kind: 'stop' } }]
  assert.equal((await drain(ctx, provider(sameChunks))).at(-1).reason.failure?.code, 'LOOP_GUARD_OUTPUT_LOOP')
  ctx.dispose()
})

await check('stream: requests with a purpose (titles, compaction) are not wrapped', async () => {
  const ctx = fakeCtx()
  apply(ctx, quiet)
  const chunks = [{ type: 'block-start', index: 0, blockType: 'reasoning' }, ...deltas('reasoning-delta', 0, loopy), { type: 'finish', reason: { kind: 'stop' } }]
  const out = await drain(ctx, provider(chunks), { purpose: 'compaction' })
  assert.equal(out.length, chunks.length)
  ctx.dispose()
})

await check('silence: a tool call that stalls mid-arguments ends as a failed attempt without waiting for the provider', async () => {
  const ctx = fakeCtx()
  apply(ctx, { ...quiet, toolCallSilenceSeconds: 0.2 })
  const source = provider([
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text: 'Which one do you want?' },
    { type: 'block-start', index: 1, blockType: 'tool-call' },
    { type: 'tool-call-delta', index: 1, id: 'c1', name: 'read', argumentsDelta: '{"file_path":' },
    { type: 'finish', reason: { kind: 'max-tokens' } },
  ], { delayAfter: 4, delayMs: 3000 })
  const began = Date.now()
  const out = await drain(ctx, source)
  assert.ok(Date.now() - began < 1500, 'did not wait for the stalled provider')
  assert.equal(out.at(-1).reason.failure.code, 'LOOP_GUARD_STALLED_TOOL_CALL')
  assert.equal(out.length, 5)
  ctx.dispose()
})

await check('silence: slow first token and a finished stream are not treated as stalls', async () => {
  const ctx = fakeCtx()
  apply(ctx, { ...quiet, toolCallSilenceSeconds: 0.2, otherSilenceSeconds: 0.2 })
  const chunks = [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text: 'done' },
    { type: 'finish', reason: { kind: 'stop' } },
    { type: 'usage', usage: { inputTokens: 1, outputTokens: 1 } },
  ]
  // Long wait before the first chunk, and again after finish.
  const slowFirst = await drain(ctx, provider(chunks, { delayAfter: 0, delayMs: 600 }))
  assert.equal(slowFirst.length, chunks.length)
  const slowTail = await drain(ctx, provider(chunks, { delayAfter: 3, delayMs: 600 }))
  assert.equal(slowTail.length, chunks.length)
  ctx.dispose()
})

await check('rethink: a discarded response is retried up to maxRethinks per step, then left terminal', async () => {
  const ctx = fakeCtx(); const agent = fakeAgent()
  apply(ctx, { ...quiet, maxRethinks: 2 })
  assert.deepEqual(await requestError(ctx, agent, 'LOOP_GUARD_REASONING_LOOP'), { kind: 'retry' })
  assert.deepEqual(await requestError(ctx, agent, 'LOOP_GUARD_STALLED'), { kind: 'retry' })
  assert.equal(await requestError(ctx, agent, 'LOOP_GUARD_REASONING_LOOP'), undefined)
  // Another step has its own allowance; nothing was injected or cancelled.
  assert.deepEqual(await requestError(ctx, agent, 'LOOP_GUARD_REASONING_LOOP', 1, 2), { kind: 'retry' })
  assert.equal(agent.calls.length, 0)
  ctx.dispose()
})

await check('rethink: other provider failures are left to their own handlers', async () => {
  const ctx = fakeCtx(); const agent = fakeAgent()
  apply(ctx, quiet)
  assert.equal(await requestError(ctx, agent, 'RATE_LIMITED'), undefined)
  ctx.dispose()
})

// ---- 2. turn-end recovery ----

await check('recovery: max-tokens during a tool call steers one retry, once', async () => {
  const ctx = fakeCtx(); const agent = fakeAgent()
  apply(ctx, quiet)
  const id = start(ctx, agent, 2, 8)
  chunk(ctx, agent, id, { type: 'block-start', index: 0, blockType: 'tool-call' })
  chunk(ctx, agent, id, { type: 'tool-call-delta', index: 0, id: 'c1', name: 'read', argumentsDelta: '{"questions":' })
  chunk(ctx, agent, id, { type: 'finish', reason: { kind: 'max-tokens' } })
  end(ctx, agent, id)
  await ctx.serial('agent/turn-stopping', { agent, turn: 2 })
  assert.deepEqual(agent.calls.map(c => c.op), ['steer'])
  assert.match(agent.calls[0].message.content[0].text, /read-only/)
  assert.equal(agent.calls[0].message.source.kind, 'loop-guard')
  await ctx.serial('agent/turn-stopping', { agent, turn: 2 })
  assert.equal(agent.calls.length, 1)
  ctx.dispose()
})

await check('recovery: after a max-tokens recovery, the turn goes on past the retried tool call', async () => {
  const ctx = fakeCtx(); const agent = fakeAgent()
  apply(ctx, quiet)
  let id = start(ctx, agent, 3, 1)
  chunk(ctx, agent, id, { type: 'block-start', index: 0, blockType: 'tool-call' })
  chunk(ctx, agent, id, { type: 'tool-call-delta', index: 0, id: 'c1', name: 'read', argumentsDelta: '{"content":"' })
  chunk(ctx, agent, id, { type: 'finish', reason: { kind: 'max-tokens' } })
  end(ctx, agent, id)
  await ctx.serial('agent/turn-stopping', { agent, turn: 3 })
  // step 2 re-issues the call in full; DSH still reports the turn as max-tokens and asks to stop
  id = start(ctx, agent, 3, 2)
  chunk(ctx, agent, id, { type: 'block-start', index: 0, blockType: 'tool-call' })
  chunk(ctx, agent, id, { type: 'tool-call-delta', index: 0, id: 'c2', name: 'read', argumentsDelta: '{"file_path":"short"}' })
  chunk(ctx, agent, id, { type: 'block-end', index: 0, block: { type: 'tool-call', name: 'read' } })
  chunk(ctx, agent, id, { type: 'finish', reason: { kind: 'tool-calls' } })
  end(ctx, agent, id)
  ctx.emit('tools/result', { agent, callId: 'c2', name: 'read', arguments: {} }, {isError:false})
  await ctx.serial('agent/turn-stopping', { agent, turn: 3 })
  assert.deepEqual(agent.calls.map(c => c.op), ['steer', 'steer'])
  assert.match(agent.calls[1].message.content[0].text, /results of your tool calls are above/)
  // step 3 answers in text: the turn may end
  id = start(ctx, agent, 3, 3)
  chunk(ctx, agent, id, { type: 'text-delta', index: 0, text: 'Read.' })
  chunk(ctx, agent, id, { type: 'finish', reason: { kind: 'stop' } })
  end(ctx, agent, id)
  await ctx.serial('agent/turn-stopping', { agent, turn: 3 })
  assert.equal(agent.calls.length, 2)
  // a later turn without a recovery is not continued after its tool calls
  await ctx.waterfall('agent/pre-step', [{ agent, turn: 4, step: 1, messages: [] }], async () => ({}))
  id = start(ctx, agent, 4, 1)
  chunk(ctx, agent, id, { type: 'block-end', index: 0, block: { type: 'tool-call', name: 'read' } })
  chunk(ctx, agent, id, { type: 'finish', reason: { kind: 'tool-calls' } })
  end(ctx, agent, id)
  await ctx.serial('agent/turn-stopping', { agent, turn: 4 })
  assert.equal(agent.calls.length, 2)
  ctx.dispose()
})

await check('recovery: a normal completed turn is not touched', async () => {
  const ctx = fakeCtx(); const agent = fakeAgent()
  apply(ctx, quiet)
  const id = start(ctx, agent)
  chunk(ctx, agent, id, { type: 'block-start', index: 0, blockType: 'text' })
  chunk(ctx, agent, id, { type: 'text-delta', index: 0, text: 'All done. The file is saved.' })
  chunk(ctx, agent, id, { type: 'finish', reason: { kind: 'stop' } })
  end(ctx, agent, id)
  await ctx.serial('agent/turn-stopping', { agent, turn: 1 })
  assert.equal(agent.calls.length, 0)
  ctx.dispose()
})

await check('recovery: tool call written as text is steered', async () => {
  const ctx = fakeCtx(); const agent = fakeAgent()
  apply(ctx, quiet)
  const id = start(ctx, agent)
  chunk(ctx, agent, id, { type: 'block-start', index: 0, blockType: 'text' })
  chunk(ctx, agent, id, { type: 'text-delta', index: 0, text: '<tool_call>{"name":"read","arguments":{"path":"a.txt"}}</tool_call>' })
  chunk(ctx, agent, id, { type: 'finish', reason: { kind: 'stop' } })
  end(ctx, agent, id)
  await ctx.serial('agent/turn-stopping', { agent, turn: 1 })
  assert.deepEqual(agent.calls.map(c => c.op), ['steer'])
  ctx.dispose()
})

await check('recovery: stops after maxRecoveries and resets on a user message', async () => {
  const ctx = fakeCtx(); const agent = fakeAgent()
  apply(ctx, { ...quiet, maxRecoveries: 2 })
  const truncated = async step => {
    const id = start(ctx, agent, 1, step)
    chunk(ctx, agent, id, { type: 'block-start', index: 0, blockType: 'text' })
    chunk(ctx, agent, id, { type: 'finish', reason: { kind: 'max-tokens' } })
    end(ctx, agent, id)
    await ctx.serial('agent/turn-stopping', { agent, turn: 1 })
  }
  await truncated(1); await truncated(2); await truncated(3)
  assert.equal(agent.calls.filter(c => c.op === 'steer').length, 2)
  await ctx.waterfall('agent/pre-step', [{ agent, messages: [{ source: { kind: 'user' } }], turn: 2, step: 1 }], async () => ({ kind: 'enter', messages: [] }))
  await truncated(4)
  assert.equal(agent.calls.filter(c => c.op === 'steer').length, 3)
  ctx.dispose()
})

// ---- 3. between-step hygiene ----

async function nextMessages(ctx, agent, step, messages = []) {
  return (await ctx.waterfall('agent/pre-step', [{ agent, turn: 1, step, messages: [] }],
    async () => ({kind:'enter', messages}))).messages
}

await check('tools: A/B ping-pong gets one reminder at 3 cycles', async () => {
  const ctx = fakeCtx(); const agent = fakeAgent()
  apply(ctx, quiet)
  await nextMessages(ctx, agent, 1)
  for (let i = 0; i < 7; i++) {
    ctx.emit('tools/result', {agent, name:i % 2 ? 'read' : 'pwsh', arguments:{x:i%2}}, {isError:false})
    const out = await nextMessages(ctx, agent, i+2)
    if (i===5) assert.match(out[0].content[0].text, /alternate/)
    else assert.deepEqual(out, [])
  }
})

await check('tools: four varied failures remind on the next admitted step, leaving host context last', async () => {
  const ctx = fakeCtx(); const agent = fakeAgent()
  apply(ctx, quiet)
  await nextMessages(ctx, agent, 1)
  for (let i = 0; i < 4; i++) {
    ctx.emit('tools/result', { agent, name:'pwsh', arguments:{command:'try '+i} }, {isError:true})
    const out = await nextMessages(ctx, agent, i+2, [{id:'host'}])
    assert.equal(out.length, i===3 ? 2 : 1)
    assert.equal(out.at(-1).id, 'host')
  }
  assert.equal(agent.calls.length, 0)
})

await check('step budget: past the limit the request fails before any model is called, without a delayed cancel', async () => {
  const ctx = fakeCtx(); const agent = fakeAgent()
  apply(ctx, { ...quiet, maxStepsPerTurn: 5 })
  const pre = (step, turn = 1) => ctx.waterfall('agent/pre-step', [{ agent, messages: [], turn, step }], async () => ({ kind: 'enter', messages: [] }))
  let modelCalls = 0
  async function* provider() { modelCalls++; yield { type: 'finish', reason: { kind: 'stop' } } }
  const request = async () => { let last; for await (const chunk of ctx.waterfallSync('llm/stream', [{ sessionId: agent.session.id }], () => provider())) last = chunk; return last }
  assert.equal((await pre(5)).kind, 'enter')
  assert.equal((await request()).reason.kind, 'stop')
  // The step is entered (a refused step would end the turn as 'blocked' and lose what it had claimed) ...
  assert.equal((await pre(6)).kind, 'enter')
  // ... and its request ends the turn with the reason.
  const finish = await request()
  assert.deepEqual(finish.reason, { kind: 'error', failure: { code: 'LOOP_GUARD_STEP_BUDGET', message: 'loop guard: the turn was ended at its limit of 5 steps' } })
  assert.equal(modelCalls, 1)
  const action = await ctx.waterfall('agent/request-error', [{ agent, turn: 1, step: 6, provider: 'p', failure: finish.reason.failure }], async () => undefined)
  assert.equal(action, undefined, 'not retried')
  // Requests with a purpose (title, compaction) and other sessions are not touched.
  let other; for await (const chunk of ctx.waterfallSync('llm/stream', [{ sessionId: agent.session.id, purpose: 'title' }], () => provider())) other = chunk
  assert.equal(other.reason.kind, 'stop')
  for await (const chunk of ctx.waterfallSync('llm/stream', [{ sessionId: 'another session' }], () => provider())) other = chunk
  assert.equal(other.reason.kind, 'stop')
  assert.equal(agent.calls.length, 0)
  // The next turn is a new start.
  assert.equal((await pre(1, 2)).kind, 'enter')
  assert.equal((await request()).reason.kind, 'stop')
})

await check('disabled: registers nothing', () => {
  const ctx = fakeCtx()
  apply(ctx, { enabled: false })
  assert.equal(ctx.listeners.size, 0)
})

console.warn = origWarn
console.log(`\n${passed} checks passed${process.exitCode ? ', some FAILED' : ''}`)
