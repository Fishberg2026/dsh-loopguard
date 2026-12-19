// Unit checks for the context-trimming layer. Run: node test/unit-trim.mjs
import assert from 'node:assert/strict'
import { trimProjection, TRIM_RECORD_TYPE as RECORD_TYPE, DEFAULTS } from '../index.js'
import { applyTarget, chooseTrim, dropReasoning, planTrim } from '../lib/trim.js'

let passed = 0
function check(label, fn) {
  try { fn(); passed++; console.log('ok   ', label) } catch (error) { console.log('FAIL ', label, '\n     ', error.message); process.exitCode = 1 }
}

const assistant = (blocks, replayBlocks) => ({
  id: 'm1', role: 'assistant', content: blocks,
  source: { kind: 'model', provider: 'p', model: 'm', ...(replayBlocks ? { replayState: { response: { kind: 'pi-ai' }, blocks: replayBlocks } } : {}) },
})
const R = text => ({ type: 'reasoning', text })
const T = text => ({ type: 'text', text })
const C = () => ({ type: 'tool-call', id: 'c1', name: 'read', arguments: '{}' })
const tool = (text, isError = false) => ({ id: 't1', role: 'tool', toolCallId: 'c1', isError, content: [T(text)], source: { kind: 'tool', callId: 'c1' } })
const user = text => ({ id: 'u', role: 'user', content: [T(text)], source: { kind: 'user' } })

check('dropReasoning: removes reasoning, keeps text and tool calls, keeps identity', () => {
  const out = dropReasoning(assistant([R('long thought'), T('answer'), C()]))
  assert.deepEqual(out.content.map(b => b.type), ['text', 'tool-call'])
  assert.equal(out.id, 'm1')
  assert.ok(Object.isFrozen(out) && Object.isFrozen(out.content))
})

check('dropReasoning: replay metadata stays aligned with the remaining blocks', () => {
  const out = dropReasoning(assistant([R('t'), T('a'), C()], [{ type: 'reasoning', thinkingSignature: 's' }, { type: 'text' }, { type: 'tool-call' }]))
  assert.deepEqual(out.source.replayState.blocks.map(b => b.type), ['text', 'tool-call'])
  const misaligned = dropReasoning(assistant([R('t'), T('a')], [{ type: 'text' }]))
  assert.equal(misaligned.source.replayState, undefined)
})

check('dropReasoning: leaves messages with no reasoning or only reasoning untouched', () => {
  assert.equal(dropReasoning(assistant([T('a')])), undefined)
  assert.equal(dropReasoning(assistant([R('only')])), undefined)
})

const node = (seq, type, message) => ({ seq, type, message })

check('planTrim: reasoning dropped from every assistant message; tool output never touched', () => {
  const nodes = [
    node(1, 'user/message', user('turn 1')),
    node(2, 'assistant/message', assistant([R('r'.repeat(3000)), C()])),
    node(3, 'tool/result', tool('o'.repeat(5000))),
    node(4, 'assistant/message', assistant([R('r'.repeat(1000)), T('done 1')])),
    node(5, 'user/message', user('turn 2')),
    node(6, 'assistant/message', assistant([R('r'.repeat(2000)), C()])),
    node(7, 'tool/result', tool('o'.repeat(6000))),
    node(8, 'assistant/message', assistant([T('done 2')])),
  ]
  const plan = planTrim(nodes, { dropReasoning: true })
  assert.deepEqual(plan.targets, [{ seq: 2, op: 'drop-reasoning' }, { seq: 4, op: 'drop-reasoning' }, { seq: 6, op: 'drop-reasoning' }])
  assert.equal(plan.savedChars, 3000 + 1000 + 2000)
})

check('planTrim: a second pass over already trimmed nodes plans nothing', () => {
  const nodes = [
    node(1, 'user/message', user('turn 1')),
    node(2, 'assistant/message', dropReasoning(assistant([R('r'.repeat(3000)), C()]))),
    node(3, 'tool/result', tool('o'.repeat(5000))),
  ]
  assert.deepEqual(planTrim(nodes, { dropReasoning: true }).targets, [])
})

check('planTrim: switch respected', () => {
  const nodes = [node(2, 'assistant/message', assistant([R('r'.repeat(3000)), T('a')])), node(3, 'tool/result', tool('o'.repeat(5000)))]
  assert.deepEqual(planTrim(nodes, { dropReasoning: false }).targets, [])
  // earlier thinking is kept; only very long blocks are dropped (bench/STUDY.md)
  for (const key of ['trimReasoningEveryStep', 'keepRecentReasoning', 'reasoningNote']) assert.equal(key in DEFAULTS, false, key + ' was removed in 0.6.2')
  assert.equal(DEFAULTS.dropReasoningOverChars, 40000)
})

check('projection: applies recorded targets, skips stale or mismatched ones without throwing', () => {
  const a = assistant([R('r'.repeat(3000)), T('a')])
  const t = tool('o'.repeat(5000))
  const events = [
    { seq: 10, type: 'user/message', data: user('q') },
    { seq: 11, type: 'assistant/message', data: { message: a } },
    { seq: 12, type: 'tool/result', data: { message: t } },
  ]
  const context = { nodes: [10, 11, 12], events, baseSeq: 10, messages: new Map() }
  const record = { type: RECORD_TYPE, seq: 13, data: { targets: [
    { seq: 11, op: 'drop-reasoning' },
    { seq: 12, op: 'mask-tool-result' },        // left by the removed tool-output trimming: ignored
    { seq: 99, op: 'drop-reasoning' },          // not a current node
    { seq: 10, op: 'drop-reasoning' },          // wrong node type
  ] } }
  const out = trimProjection.project(record, context)
  assert.deepEqual([...out.keys()], [11])
  assert.deepEqual(out.get(11).content.map(b => b.type), ['text'])
  assert.equal(trimProjection.project({ type: RECORD_TYPE, seq: 13, data: {} }, context).size, 0)
})

const turnNode = (seq, blocks, turn = 1) => ({ seq, type: 'assistant/message', turn, message: assistant(blocks) })
const call = { type: 'tool-call', id: 'c', name: 'read', arguments: {} }
const long = 'x'.repeat(50)
const seqs = plan => plan.targets.map(target => target.seq)
check('chooseTrim: with no limit nothing is dropped, however many responses hold reasoning', () => {
  const nodes = [turnNode(1, [R('a'), call]), turnNode(2, [R('b'), call]), turnNode(3, [call]), turnNode(4, [R(long), call]), turnNode(5, [call])]
  assert.deepEqual(seqs(chooseTrim(nodes, {})), [])
  assert.deepEqual(seqs(chooseTrim(nodes, { overChars: 0, turn: 1 })), [])
  assert.deepEqual(seqs(chooseTrim(nodes, { overChars: 40, turn: 1 })), [4], 'short reasoning stays')
  assert.deepEqual(seqs(chooseTrim(nodes, { everyStep: true, keepRecent: 1, overChars: 40, turn: 1 })), [4], 'the options removed in 0.6.2 change nothing')
})
check('chooseTrim: only blocks over the limit go when reasoning is otherwise kept, and the newest one is reported', () => {
  const nodes = [turnNode(1, [R('a'), call]), turnNode(2, [R(long), call]), turnNode(3, [R('b'), call]), turnNode(4, [R(long), call])]
  const plan = chooseTrim(nodes, { overChars: 40, turn: 1 })
  assert.deepEqual(seqs(plan), [2, 4])
  assert.deepEqual([plan.newestOverLimit, plan.newestDropped], [true, true])
  const short = chooseTrim(nodes.slice(0, 3), { overChars: 40, turn: 1 })
  assert.deepEqual([short.newestOverLimit, short.newestDropped], [false, false], 'the newest response is short')
  const finished = chooseTrim(nodes, { overChars: 40, turn: 2 })
  assert.deepEqual([finished.newestOverLimit, finished.newestDropped], [false, false], 'it belongs to the finished turn')
})
check('a response that is only reasoning is left as it is, and reported when it is over the limit', () => {
  const signed = [{ type: 'reasoning', thinkingSignature: 's' }]
  const only = { seq: 1, type: 'assistant/message', turn: 1, message: assistant([R('y'.repeat(400))], signed) }
  assert.equal(dropReasoning(only.message), undefined, 'an empty message is not sendable')
  const plan = chooseTrim([only], { overChars: 40, turn: 1 })
  assert.deepEqual(plan.targets, [])
  assert.equal(plan.savedChars, 0)
  assert.deepEqual([plan.newestOverLimit, plan.newestDropped], [true, false])
  const under = chooseTrim([only], { overChars: 400, turn: 1 })
  assert.deepEqual([under.newestOverLimit, under.newestDropped], [false, false], 'exactly at the limit is not over it')
  assert.equal(chooseTrim([only], { overChars: 0, turn: 1 }).newestOverLimit, false, 'no limit set')
  assert.equal(chooseTrim([only], { overChars: 40, turn: 2 }).newestOverLimit, false, 'a finished turn')
  assert.equal(chooseTrim([], { overChars: 40, turn: 1 }).newestOverLimit, false)
})
check('dropReasoning: replay metadata that cannot be aligned is removed with the reasoning', () => {
  const out = dropReasoning(assistant([R('t'), T('a')], [{ type: 'reasoning', thinkingSignature: 's' }]))
  assert.equal(out.source.replayState, undefined)
  assert.deepEqual(out.content.map(b => b.type), ['text'])
})
check('decisions of kinds this version does not make are ignored, and the session stays loadable', () => {
  const message = assistant([R('y'.repeat(400))])
  assert.equal(applyTarget('stub-reasoning', message), undefined)
  assert.equal(applyTarget('mask-tool-result', message), undefined)
  const events = [{ type: 'assistant/message', data: { message } }, { type: 'assistant/message', data: { message: assistant([R('r'), T('a')]) } }]
  const context = { nodes: [20, 21], baseSeq: 20, events, messages: new Map() }
  const out = trimProjection.project({ type: RECORD_TYPE, seq: 22, data: { targets: [{ seq: 20, op: 'stub-reasoning' }, { seq: 21, op: 'drop-reasoning' }] } }, context)
  assert.deepEqual([...out.keys()], [21])
})
check('the projection works on the message as earlier records left it, and only on current nodes', () => {
  const original = assistant([R('r'.repeat(300)), T('a')])
  const events = [{ type: 'assistant/message', data: { message: original } }, { type: 'assistant/message', data: { message: assistant([R('q'), T('b')]) } }]
  const record = { type: RECORD_TYPE, seq: 32, data: { targets: [{ seq: 30, op: 'drop-reasoning' }, { seq: 31, op: 'drop-reasoning' }] } }
  // An earlier record already took the reasoning out of 30: nothing is left to do there.
  const already = { nodes: [30, 31], baseSeq: 30, events, messages: new Map([[30, dropReasoning(original)]]) }
  assert.deepEqual([...trimProjection.project(record, already).keys()], [31])
  // 31 has an event but is no longer a node (compaction replaced it): skipped.
  const replaced = { nodes: [30], baseSeq: 30, events, messages: new Map() }
  assert.deepEqual([...trimProjection.project(record, replaced).keys()], [30])
})

console.log(`\n${passed} checks passed${process.exitCode ? ', some FAILED' : ''}`)
