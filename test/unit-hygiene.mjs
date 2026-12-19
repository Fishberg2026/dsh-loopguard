// Between-step reminders (error recurrence) and the trace file.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { apply, DEFAULTS } from '../index.js'
import { errorRecurrence, errorSignature, toolFamily } from '../lib/detectors.js'
import { callEntry, newHygiene, recordCall, resetHygiene } from '../lib/hygiene.js'
import { fakeAgent, fakeCtx } from './harness.mjs'

let passed = 0
async function check(label, fn) {
  try { await fn(); passed++; console.log('ok   ', label) } catch (error) { console.log('FAIL ', label, '\n     ', error.message); process.exitCode = 1 }
}
console.warn = () => {}

const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))
const B = JSON.parse(fs.readFileSync(path.join(here, 'fixtures', 'uac-blocked-task.json'), 'utf8'))

/** Run calls through the pure state machine; returns [{ n, kind, ... }] for every reminder. */
function replay(calls, config = DEFAULTS) {
  const state = newHygiene()
  const out = []
  calls.forEach((call, i) => {
    const hit = recordCall(state, callEntry(call.tool, call.args, !call.ok, call.error, call.step), config)
    if (hit) out.push({ n: call.n ?? i + 1, ...hit })
  })
  return out
}

await check('toolFamily: MCP tools group by server', () => {
  assert.equal(toolFamily('mcp__windows__Click'), 'mcp:windows')
  assert.equal(toolFamily('mcp__claude_in_chrome__navigate'), 'mcp:claude_in_chrome')
  assert.equal(toolFamily('pwsh'), undefined)
  assert.equal(toolFamily('mcp__'), undefined)
})

await check('errorSignature: numbers and ids masked, paths kept', () => {
  assert.equal(errorSignature('Error: Click at (640, 410) failed'), errorSignature('click at (12, 7) failed'))
  assert.equal(errorSignature('request 3fa85f64-5717-4562-b3fc-2c963f66afa6 failed'), errorSignature('request 0b1c2d3e-0000-4562-b3fc-2c963f66afa6 failed'))
  assert.notEqual(errorSignature('ENOENT: no such file a.txt'), errorSignature('ENOENT: no such file b.txt'))
  assert.equal(errorSignature(undefined), '')
})

await check('errorSignature: digits inside names and paths stay; bare hex ids and decimals are masked', () => {
  const missing = name => errorSignature(`ENOENT: no such file or directory, open 'D:/notes/${name}'`)
  assert.notEqual(missing('chapter1.md'), missing('chapter2.md'))
  assert.notEqual(missing('report-2026-12-14.md'), missing('report-2025-01-02.md'))
  assert.notEqual(errorSignature('cannot open D:\\2026\\x.txt'), errorSignature('cannot open D:\\2025\\x.txt'))
  assert.equal(errorSignature('upstream failed, trace id 9f86d081884c7d65'), errorSignature('upstream failed, trace id 5feceb66ffc86f38'))
  assert.equal(errorSignature('{"state": "user", "generation": 7, "wait_seconds": 1.087}'), errorSignature('{"state": "user", "generation": 25, "wait_seconds": 9.98}'))
  assert.equal(errorSignature('Win32Error (Win32 5): grantWrite'), 'win32error (win32 #): grantwrite')
  assert.equal(errorSignature('the deadbeef value'), 'the deadbeef value', 'hex-looking words without a digit stay')
})

await check('errorRecurrence: successes in between do not reset the count', () => {
  const e = (tool, ok, error) => callEntry(tool, {}, !ok, error)
  const h = [e('mcp__w__A', false, 'x'), e('pwsh', true), e('mcp__w__B', false, 'y'), e('pwsh', true), e('mcp__w__A', false, 'x')]
  assert.deepEqual(errorRecurrence(h, 12), { key: 'mcp:w', family: 'mcp:w', count: 3, calls: 5, familyCalls: 3 })
  assert.equal(errorRecurrence([...h, e('pwsh', true)], 12), undefined)
  assert.equal(errorRecurrence(h, 2).count, 1)
})

await check('task B (2026-12-15): reminded at call 4 and again at call 11; the old rules stay silent', () => {
  const hits = replay(B.calls)
  assert.deepEqual(hits.map(h => [h.n, h.kind, h.key, h.count]), [[4, 'error-recurrence', 'mcp:windows', 4], [11, 'error-recurrence', 'mcp:windows', 8]])
  const old = replay(B.calls, { ...DEFAULTS, errorRecurrence: 0 })
  assert.deepEqual(old, [], 'errorStreak and alternating did not fire in the incident either')
})

await check('task C shape (13 calls, one failure): no reminder', () => {
  const calls = Array.from({ length: 13 }, (_, i) => ({ tool: i % 3 ? 'mcp__windows__Click' : 'pwsh', args: { i }, ok: i !== 7, error: i === 7 ? 'element not found' : undefined }))
  assert.deepEqual(replay(calls), [])
})

await check('exploring: four different missing files in a row is not a recurrence', () => {
  const calls = ['a', 'b', 'c', 'd', 'e'].map(f => ({ tool: 'read', args: { path: f }, ok: false, error: `ENOENT: no such file or directory '${f}.txt'` }))
  // read with varied arguments failing in a row is the older error-streak rule's case, not this one
  assert.deepEqual(replay(calls).map(h => h.kind), ['error-streak'])
  assert.deepEqual(replay(calls, { ...DEFAULTS, errorStreak: 0 }), [])
})

await check('same error from different built-in tools, with successes between, is a recurrence', () => {
  const deny = 'Access to the path is denied by the sandbox policy'
  const calls = [
    { tool: 'write', args: { p: 1 }, ok: false, error: deny }, { tool: 'read', args: { p: 1 }, ok: true },
    { tool: 'pwsh', args: { c: 1 }, ok: false, error: deny }, { tool: 'read', args: { p: 2 }, ok: true },
    { tool: 'str_replace', args: { p: 1 }, ok: false, error: deny }, { tool: 'read', args: { p: 3 }, ok: true },
    { tool: 'write', args: { p: 2 }, ok: false, error: deny },
  ]
  assert.deepEqual(replay(calls).map(h => [h.n, h.kind, h.count]), [[7, 'error-recurrence', 4]])
})

await check('an error-streak reminder also counts as the recurrence notice for that call', () => {
  const calls = Array.from({ length: 5 }, (_, i) => ({ tool: 'pwsh', args: { c: i }, ok: false, error: 'The term foo is not recognized' }))
  assert.deepEqual(replay(calls).map(h => [h.n, h.kind]), [[4, 'error-streak']])
})

await check('a recurrence that keeps going is repeated a full window later, not on every call', () => {
  // one MCP failure every third call: 4 failures within 12 calls from call 10 on
  const calls = Array.from({ length: 40 }, (_, i) => ({ tool: (i + 1) % 3 === 0 ? 'mcp__w__A' : 'pwsh', args: { i }, ok: (i + 1) % 3 !== 0, error: 'boom' }))
  assert.deepEqual(replay(calls).map(h => h.n), [12, 24, 36])
})

await check('alternating does not swallow the first recurrence notice (identical shell check + failing MCP call)', () => {
  const calls = Array.from({ length: 12 }, (_, i) => i % 2 === 0
    ? { tool: 'pwsh', args: { command: 'Get-Process consent' }, ok: true }
    : { tool: 'mcp__windows__Screenshot', args: {}, ok: false, error: 'access is denied' })
  // alternating is due at 6 (3 failures so far); at 8 both are due and the failure cause wins
  assert.deepEqual(replay(calls).map(h => [h.n, h.kind]), [[6, 'alternating'], [8, 'error-recurrence'], [10, 'alternating'], [12, 'alternating']])
})

await check('alternating: a different pair is reported from its own sixth call', () => {
  const ab = Array.from({ length: 6 }, (_, i) => ({ tool: i % 2 ? 'b' : 'a', args: {}, ok: true }))
  const cd = Array.from({ length: 6 }, (_, i) => ({ tool: i % 2 ? 'd' : 'c', args: {}, ok: true }))
  assert.deepEqual(replay([...ab, ...cd]).map(h => [h.n, h.kind, h.a]), [[6, 'alternating', 'a'], [12, 'alternating', 'c']])
})

await check('resetHygiene forgets counts and notices', () => {
  const state = newHygiene()
  for (const call of B.calls.slice(0, 4)) recordCall(state, callEntry(call.tool, call.args, !call.ok, call.error), DEFAULTS)
  resetHygiene(state)
  assert.equal(state.history.length, 0)
  assert.equal(state.recurrenceNotified.size, 0)
})

// ---- through the plugin hooks ----------------------------------------------

function tmpdir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'loop-guard-test-')) }
function lines(file) { return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)) }

async function runCalls(ctx, agent, calls, { ms = {} } = {}) {
  for (const [i, call] of calls.entries()) {
    const exec = { agent, name: call.tool, arguments: call.args, callId: `c${i}` }
    await ctx.waterfall('tools/pre-execute', [exec], async () => ({ kind: 'allow' }))
    const result = call.ok
      ? { isError: false, content: [{ type: 'text', text: 'done' }] }
      : { isError: true, error: { message: call.error, info: { name: 'E', code: 'TOOL_FAILED' } }, content: [{ type: 'text', text: `Error: ${call.error}` }] }
    await ctx.waterfall('tools/execute', [exec], async () => {
      if (ms[i]) await new Promise(resolve => setTimeout(resolve, ms[i]))
      return result
    })
    ctx.emit('tools/result', exec, result)
  }
}

const userTurn = (agent, turn, text, kind = 'user') => ({ agent, turn, step: 1, messages: [{ source: { kind }, content: [{ type: 'text', text }] }], modelSelection: { provider: 'p', model: 'm' } })
const preStep = (ctx, payload) => ctx.waterfall('agent/pre-step', [payload], async () => ({ kind: 'enter', messages: payload.messages }))
const turnEnd = (ctx, agent, turn, reason = { kind: 'completed' }) => ctx.emit('session/event', agent.session, { type: 'turn/end', data: { turn, reason } })

await check('hook: task B gets count-only MCP reminders at 4 and 11', async () => {
  const ctx = fakeCtx(); apply(ctx, { logFile: null, traceFile: null, dropReasoningOverChars: 0 })
  const agent = fakeAgent()
  await preStep(ctx, userTurn(agent,1,'start'))
  const hits = []
  for (const [i,call] of B.calls.entries()) {
    await runCalls(ctx,agent,[call])
    const decision = await preStep(ctx,{agent,turn:1,step:i+2,messages:[]})
    for(const msg of decision.messages) hits.push([i+1,msg.content[0].text])
  }
  assert.deepEqual(hits.map(h=>h[0]), [4,11])
  assert.match(hits[0][1], /failed 4 times in the last 4 calls \(4 of its 4 calls\)/)
  assert.match(hits[1][1], /failed 8 times in the last 11 calls \(8 of its 8 calls\)/)
  assert.doesNotMatch(hits[0][1], /Click|640|denied|Latest error/)
})

await check('trace: turn start, steps, tool calls, guard events and one turn end; no argument values', async () => {
  const dir = tmpdir()
  const traceFile = path.join(dir, 'trace.jsonl')
  const logFile = path.join(dir, 'guard.log')
  const ctx = fakeCtx(); apply(ctx, { logFile, traceFile, traceErrorChars:500, tracePromptChars:160, dropReasoningOverChars: 0 })
  const agent = fakeAgent('s-trace')
  await preStep(ctx, userTurn(agent, 1, 'Take a screenshot of the desktop'))
  const secret = 'C:/very/private/argument-value-7d1e.txt'
  await runCalls(ctx, agent, [...B.calls.slice(0, 3), { ...B.calls[3], args: { path: secret, note: 'secret-note-value' } }])
  await preStep(ctx, { agent, turn: 1, step: 2, messages: [] })
  await ctx.serial('agent/turn-stopping', { agent, turn: 1 })
  turnEnd(ctx, agent, 1)
  const records = lines(traceFile)
  const kinds = records.map(r => r.event)
  assert.deepEqual(kinds.filter(k => k !== 'loaded'), ['turn-start', 'step', 'tool-start', 'tool', 'tool-start', 'tool', 'tool-start', 'tool', 'tool-start', 'tool', 'step', 'remind', 'turn-end'])
  const start = records.find(r => r.event === 'turn-start')
  assert.equal(start.prompt, 'Take a screenshot of the desktop')
  assert.equal(start.model, 'm')
  assert.equal(start.source, 'user')
  const tool = records.find(r => r.event === 'tool')
  assert.deepEqual(Object.keys(tool).sort(), ['args', 'call', 'code', 'error', 'event', 'ms', 'ok', 'out', 'session', 'step', 'time', 'tool', 'turn'])
  assert.equal(tool.session, 's-trace')
  assert.equal(tool.tool, 'mcp__windows__Snapshot')
  assert.equal(tool.ok, false)
  assert.equal(tool.code, 'TOOL_FAILED')
  assert.equal(tool.error, 'Failed to capture the desktop: access is denied')
  assert.match(tool.args, /^[0-9a-f]{10}$/)
  assert.equal(typeof tool.ms, 'number')
  const raw = fs.readFileSync(traceFile, 'utf8') + fs.readFileSync(logFile, 'utf8')
  assert.ok(!raw.includes('argument-value-7d1e') && !raw.includes('secret-note-value'), 'argument values never reach the files')
  const stop = records.find(r => r.event === 'turn-end')
  assert.deepEqual([stop.turn, stop.reason, stop.steps, stop.calls, stop.failures, stop.reminders], [1, 'completed', 2, 4, 4, 1])
  assert.equal(typeof stop.ms, 'number')
  // the guard log gets the reminder, not the tool lines
  assert.deepEqual(lines(logFile).map(r => r.event).filter(k => k !== 'loaded'), ['remind'])
  fs.rmSync(dir, { recursive: true, force: true })
})

await check('trace: a steered stop is not a turn end; cancelled turns still get one', async () => {
  const dir = tmpdir()
  const traceFile = path.join(dir, 'trace.jsonl')
  const ctx = fakeCtx(); apply(ctx, { logFile: null, traceFile, dropReasoningOverChars: 0 })
  const agent = fakeAgent('s-stop')
  await preStep(ctx, userTurn(agent, 1, 'write it'))
  await ctx.serial('agent/turn-stopping', { agent, turn: 1 })
  await preStep(ctx, { agent, turn: 1, step: 2, messages: [{ source: { kind: 'loop-guard' }, content: [{ type: 'text', text: 'continue' }] }] })
  await ctx.serial('agent/turn-stopping', { agent, turn: 1 })
  turnEnd(ctx, agent, 1, { kind: 'max-tokens' })
  await preStep(ctx, userTurn(agent, 2, 'again'))
  turnEnd(ctx, agent, 2, { kind: 'aborted', reason: { kind: 'hook', reason: 'loop-guard/step-budget' } })
  const ends = lines(traceFile).filter(r => r.event === 'turn-end')
  assert.deepEqual(ends.map(r => [r.turn, r.reason, r.steps, r.abort]), [[1, 'max-tokens', 2, undefined], [2, 'aborted', 1, 'hook']])
  assert.equal(lines(traceFile).filter(r => r.event === 'turn-start').length, 2)
  fs.rmSync(dir, { recursive: true, force: true })
})

await check('turns: a subagent task starts a turn; a user message mid-turn does not start another', async () => {
  const dir = tmpdir()
  const traceFile = path.join(dir, 'trace.jsonl')
  const ctx = fakeCtx(); apply(ctx, { logFile: null, traceFile, dropReasoningOverChars: 0 })
  const child = fakeAgent('s-child')
  await preStep(ctx, userTurn(child, 1, 'check the logs', 'agent-message'))
  await runCalls(ctx, child, B.calls.slice(0, 3))
  turnEnd(ctx, child, 1)
  await preStep(ctx, userTurn(child, 2, 'and the config', 'agent-message'))
  await runCalls(ctx, child, B.calls.slice(0, 1))
  // a desktop steer: kind 'user', same turn
  await preStep(ctx, { ...userTurn(child, 2, 'also look at x'), step: 2 })
  await runCalls(ctx, child, B.calls.slice(0, 1))
  turnEnd(ctx, child, 2)
  const records = lines(traceFile)
  assert.deepEqual(records.filter(r => r.event === 'turn-start').map(r => [r.turn, r.source]), [[1, 'agent-message'], [2, 'agent-message']])
  assert.equal(records.filter(r => r.event === 'user-message').length, 1)
  assert.deepEqual(records.filter(r => r.event === 'turn-end').map(r => [r.turn, r.steps, r.calls]), [[1, 1, 3], [2, 2, 2]])
  fs.rmSync(dir, { recursive: true, force: true })
})

await check('trace: ms is the tool body only, not the wait before it', async () => {
  const dir = tmpdir()
  const traceFile = path.join(dir, 'trace.jsonl')
  const ctx = fakeCtx(); apply(ctx, { logFile: null, traceFile, dropReasoningOverChars: 0 })
  const agent = fakeAgent('s-ms')
  // an approval prompt that takes 150 ms sits in pre-execute, before dispatch
  ctx.on('tools/pre-execute', async (exec, next) => { await new Promise(resolve => setTimeout(resolve, 150)); return next() })
  await runCalls(ctx, agent, [{ tool: 'read', args: {}, ok: true }, { tool: 'web_fetch', args: {}, ok: true }], { ms: { 1: 120 } })
  const tools = lines(traceFile).filter(r => r.event === 'tool')
  assert.ok(tools[0].ms < 100, `read ms ${tools[0].ms}`)
  assert.ok(tools[1].ms >= 100 && tools[1].ms < 250, `web_fetch ms ${tools[1].ms}`)
  fs.rmSync(dir, { recursive: true, force: true })
})

await check('trace: rotation goes by the real size, shared by several writers', async () => {
  const dir = tmpdir()
  const traceFile = path.join(dir, 'trace.jsonl')
  const writers = [0, 1, 2].map(() => { const ctx = fakeCtx(); apply(ctx, { logFile: null, traceFile, logMaxBytes: 2000, dropReasoningOverChars: 0 }); return ctx })
  let peak = 0
  for (let i = 0; i < 60; i++) {
    // multi-byte text, so a writer counting characters instead of bytes would overshoot
    await runCalls(writers[i % 3], fakeAgent(`s-${i % 3}`), [{ tool: 'read', args: { i }, ok: false, error: 'überprüfung fehlgeschlagen — 失败' }])
    peak = Math.max(peak, fs.statSync(traceFile).size)
  }
  assert.ok(fs.existsSync(traceFile + '.1'), 'rotated file exists')
  assert.ok(peak <= 2000, `peak ${peak}`)
  assert.ok(fs.statSync(traceFile + '.1').size <= 2000)
  fs.rmSync(dir, { recursive: true, force: true })
})

await check('trace: a rotation in progress elsewhere is waited for; a stale lock is cleared', async () => {
  const dir = tmpdir()
  const traceFile = path.join(dir, 'trace.jsonl')
  const ctx = fakeCtx(); apply(ctx, { logFile: null, traceFile, logMaxBytes: 1500, dropReasoningOverChars: 0 })
  fs.writeFileSync(traceFile + '.lock', '')
  const calls = n => Array.from({ length: n }, (_, i) => ({ tool: 'read', args: { i }, ok: true }))
  const initial = fs.statSync(traceFile).size
  await runCalls(ctx, fakeAgent(), calls(1))
  assert.equal(fs.statSync(traceFile).size, initial)
  assert.ok(!fs.existsSync(traceFile + '.1'), 'no rotation while another process holds the lock')
  const old = new Date(Date.now() - 60_000)
  fs.utimesSync(traceFile + '.lock', old, old)
  await runCalls(ctx, fakeAgent(), calls(6))
  assert.ok(!fs.existsSync(traceFile + '.lock'), 'stale lock removed')
  assert.ok(fs.existsSync(traceFile + '.1'), 'rotated once the lock was gone')
  fs.rmSync(dir, { recursive: true, force: true })
})

await check('trace off: calls are still timed (waiting is told from spinning by it)', async () => {
  const ctx = fakeCtx(); apply(ctx, { logFile: null, traceFile: null })
  assert.equal(ctx.listeners.get('tools/execute').length, 1)
  assert.equal(ctx.listeners.get('session/event').length, 1, 'owner notices are tracked even when tracing is off')
  const exec = { agent: fakeAgent(), name: 'read', callId: 'c1', arguments: { path: 'a' } }
  assert.equal(await ctx.waterfall('tools/execute', [exec], async () => 'result'), 'result', 'the call itself is passed through')
  assert.equal(await ctx.waterfall('tools/execute', [{ name: 'read' }], async () => 'no agent'), 'no agent')
})

const read = (name, step) => ({ tool: 'read', args: { path: name }, ok: true, step })
// One rule on its own, as advice only (ending the turn is checked in unit-escalation.mjs).
const only = rule => ({ ...DEFAULTS, cycleRounds: 0, revisitSteps: 0, alternatingCycles: 0, loopStopAfterReminders: 0, ...rule })
await check('cycle: ten reads going round are reported after three rounds, then every three more, for as long as it lasts', () => {
  const ring = Array.from({ length: 10 }, (_, i) => read('m' + i))
  const calls = Array.from({ length: 36 }, () => ring).flat()
  const hits = replay(calls, only({ cycleRounds: 3 }))
  assert.deepEqual(hits.map(h => [h.n, h.kind, h.period]), Array.from({ length: 12 }, (_, i) => [30 * (i + 1), 'cycle', 10]))
})
await check('cycle: the longest period is seen in full, and A,A,B going round counts', () => {
  const ring = Array.from({ length: 20 }, (_, i) => read('m' + i))
  assert.deepEqual(replay(Array.from({ length: 7 }, () => ring).flat(), only({ cycleRounds: 3 })).map(h => [h.n, h.period]), [[60, 20], [120, 20]])
  const aab = Array.from({ length: 30 }, (_, i) => read(i % 3 === 2 ? 'b' : 'a'))
  assert.deepEqual(replay(aab, only({ cycleRounds: 3 })).map(h => [h.n, h.period]), [[9, 3], [18, 3], [27, 3]])
})
await check('cycle: new files, a plain repeat and a ping-pong are left to their own rules', () => {
  assert.deepEqual(replay(Array.from({ length: 60 }, (_, i) => read('f' + i))), [])
  assert.deepEqual(replay(Array.from({ length: 20 }, () => read('x')), only({ cycleRounds: 3 })), [])
  assert.deepEqual(replay(Array.from({ length: 12 }, (_, i) => read(i % 2 ? 'a' : 'b')), only({ cycleRounds: 3 })), [])
})
await check('revisit: twelve steps in a row of calls that were all made before, in any order', () => {
  const files = Array.from({ length: 13 }, (_, i) => read('m' + i, i))
  const wander = Array.from({ length: 40 }, (_, i) => read('m' + (i * 5 + (i >> 3)) % 13, 100 + i))
  const hits = replay([...files, ...wander], only({ revisitSteps: 12 }))
  assert.deepEqual(hits.map(h => [h.n, h.kind, h.steps]), [[25, 'revisit', 12], [37, 'revisit', 24], [49, 'revisit', 36]])
  // one new call in between starts the count again
  const broken = [...files, ...wander.slice(0, 10), read('new', 200), ...wander.slice(10, 20)]
  assert.deepEqual(replay(broken, only({ revisitSteps: 12 })), [])
})
await check('revisit: re-reading many files in a few steps (checking an answer) is not reported', () => {
  const first = Array.from({ length: 40 }, (_, i) => read('m' + i, i))
  const again = Array.from({ length: 40 }, (_, i) => read('m' + i, 100 + (i >> 4)))   // 40 repeats in 3 steps
  assert.deepEqual(replay([...first, ...again], only({ revisitSteps: 12 })), [])
})

console.log(`${passed} checks passed`)
