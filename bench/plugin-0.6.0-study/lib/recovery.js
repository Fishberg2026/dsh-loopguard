// The guard never executes a tool. Its only active interventions are another model
// request for an uncommitted attempt, or steering after a committed assistant message.
import { observation } from './outcome.js'
import { writtenToolName } from './detectors.js'

export function newRecovery() {
  return {
    truncated: false, recoveries: 0, stop: false, ownerNotice: false,
    attempt: null, last: null, pending: new Set(),
  }
}

// Neither intervention replays anything: a rethink re-sends the request of a response that was
// never committed (none of its tool calls ran), and a steer only adds a step after results that
// are already in. So an earlier write or shell call in the turn does not block them; a stop
// decision, an owner notice, a cancel, or a call whose result is still unknown does.
export function canResume(s, signal) {
  return !signal?.aborted && !s.stop && !s.ownerNotice && !s.pending.size
}

export function trackFrame(s, frame) {
  if (frame.type === 'start') {
    s.attempt = {
      id: frame.attemptId, turn: frame.turn, step: frame.step,
      text: '', calls: new Map(), finish: undefined, handled: false,
    }
    s.last = null
    return
  }
  const a = s.attempt
  if (!a || a.id !== frame.attemptId) return
  if (frame.type === 'chunk') {
    const c = frame.chunk
    if (c.type === 'text-delta' && a.text.length <= 20000) a.text += (c.text ?? '').slice(0, 20001)
    if ((c.type === 'block-start' && c.blockType === 'tool-call') || c.type === 'tool-call-delta' ||
        (c.type === 'block-end' && c.block?.type === 'tool-call')) {
      const call = a.calls.get(c.index) ?? {}
      call.name = c.block?.name ?? c.name ?? call.name
      call.id = c.block?.id ?? c.id ?? call.id
      call.closed = c.type === 'block-end'
      a.calls.set(c.index, call)
    }
    if (c.type === 'finish') a.finish = c.reason?.kind
    return
  }
  if (frame.type !== 'end') return
  s.attempt = null
  if (frame.outcome?.kind !== 'committed' || frame.outcome.eventType !== 'assistant/message') return
  s.last = a
  // RC2 removes ALL tool blocks on length, even those whose JSON already closed.
  // Record the sticky reason here: a queued user steer can skip turn-stopping entirely.
  if (a.finish === 'max-tokens') s.truncated = true
  else for (const call of a.calls.values()) {
    if (!call.closed || !call.id || s.pending.has(call.id)) s.stop = true
    s.pending.add(call.id)
  }
}

export function observeResult(s, exec, result) {
  if (result?.concludesTurn || exec.signal?.aborted) s.stop = true
  if (exec.parent) return
  if (s.pending.delete(exec.callId) && s.last) {
    // A failed call is a known result the model should see. Only a receipt that does not
    // belong to the call it claims leaves the outcome unknown.
    const matched = [...s.last.calls.values()].find(c => c.id === exec.callId)
    if (!matched || matched.name !== exec.name || !result) s.last.unconfirmed = true
  }
}

export function recoveryAction(s, turn, signal, config) {
  const a = s.last
  if (!a || a.turn !== turn || a.handled || !canResume(s, signal)) return
  a.handled = true
  if (a.finish === 'max-tokens' && config.recoverMaxTokens) {
    // The host drops every tool block of a response cut by the output limit, so none of
    // its calls ran. A cut read may be asked for again; for anything else the model is only
    // told that nothing ran, never to repeat a particular action.
    if (!a.calls.size) return 'truncated-answer'
    return [...a.calls.values()].every(c => observation(c.name, undefined)) ? 'truncated-read' : 'truncated-call'
  }
  if (a.finish !== 'tool-calls' && a.finish !== 'stop') return
  if (a.calls.size) {
    if (config.recoverMaxTokens && s.truncated && !a.unconfirmed) return 'continue'
    return
  }
  if (config.recoverToolCallText && a.finish === 'stop' && observation(writtenToolName(a.text), undefined)) return 'tool-call-as-text'
}
