// Between-step reminders, as a pure state machine over finished tool calls. The plugin feeds it
// live calls; test/replay-tools.mjs feeds it recorded ones, so both run exactly the same rules.
//
// Two entry points: recordCall for every finished call, closeStep once between two steps. The rules
// that spot a pattern work per call; whether reminders are being ignored is judged per step.

import { createHash } from 'node:crypto'
import { alternatingRun, callKey, cycleRun, errorRecurrence, errorSignature, errorStreak, toolFamily } from './detectors.js'

/** Fresh per-agent state; reset again at every new turn and on a real user message. */
export function newHygiene() {
  return {
    history: [], calls: 0, alternatingRun: 0, alternatingNotified: 0, alternatingPair: '', errorRun: 0, errorNotified: 0, recurrenceNotified: new Map(),
    seen: new Set(), revisits: 0, revisitSteps: new Set(), revisitKeys: new Set(), revisitNotifiedSteps: 0, cycleSince: 0, inCycle: false,
    // what each call returned last time
    results: new Map(),
    // the step being recorded: its calls, whether any brought something new, the reminders due after it
    open: newStep(),
    // escalation: steps in a row that brought nothing new, reminders (per rule) that changed nothing,
    // the last warning, the stop decision
    staleSteps: 0, strikes: {}, final: undefined, stop: undefined,
  }
}

function newStep() {
  return { calls: 0, fresh: false, hits: new Map(), counted: new Set() }
}

/** Forget the previous turn's calls and reminders. */
export function resetHygiene(state) {
  state.history = []
  state.calls = 0
  state.alternatingRun = 0
  state.alternatingNotified = 0
  state.alternatingPair = ''
  state.errorRun = 0
  state.errorNotified = 0
  state.recurrenceNotified.clear()
  state.seen.clear()
  state.revisits = 0
  state.revisitSteps.clear()
  state.revisitKeys.clear()
  state.revisitNotifiedSteps = 0
  state.cycleSince = 0
  state.inCycle = false
  state.results.clear()
  state.open = newStep()
  clearEscalation(state)
}

/**
 * Start counting ignored reminders from zero: something new happened (a call that brought
 * something new, a message from outside), or a reminder was not delivered.
 */
export function clearEscalation(state) {
  state.staleSteps = 0
  state.strikes = {}
  state.final = undefined
  state.stop = undefined
}

/**
 * One history entry for a finished call.
 * @param {string} name
 * @param {unknown} args parsed arguments
 * @param {boolean} isError
 * @param {string} [errorText] the failure's message, when it failed
 * @param {number} [step] the step the call was made in (calls of one step are issued together)
 * @param {string} [out] a digest of what the call returned (see resultDigest); never the text itself
 * @param {number} [ms] how long the call ran
 */
export function callEntry(name, args, isError, errorText, step, out, ms) {
  return { name, key: callKey(name, args), step, isError, family: toolFamily(name), sig: isError ? errorSignature(errorText) : '', out, ms }
}

// A result too large to keep inline carries the host's note naming the file the rest was saved to.
// The file name is random for every call, so what follows the marker is left out of the digest;
// the preview and the counts stay in. Only the host's own notes are recognised, by their place and
// shape, so that a result which merely contains one of these phrases keeps all of its text:
//   the last line of the text, in brackets (dsh-spill-policy, grep, glob):
//     (Omitted N bytes.[ Omitted K images.] Full formatted result stored at: <file>. <hint>)
//     (Full grep result stored at: <file>. <hint>)
//     (Showing N of M paths<basis> Full sorted result stored at: <file>. <hint>)
//   a whole line of its own, anywhere (shell and job tools):
//     [output truncated; full output: <file>]
//     [some output was dropped from memory; full output: <files>]
const SAVED_AT_END = /((?:^|\n)\((?:[^\n]*? )?Full (?:formatted|grep|sorted) result stored at: )[^\n]*\)(\s*)$/
const SAVED_AT_LINE = /^(\[(?:output truncated|some output was dropped from memory); full output: )[^\]\n]*\]$/gm
const withoutSavedAt = text => text.replace(SAVED_AT_END, '$1)$2').replace(SAVED_AT_LINE, '$1]')

/** Length of a trailing run that the history (historySize calls) can no longer show in full. */
function runPastHistory(seen, previous, history, size) {
  return seen > 0 && seen >= history.length && history.length >= size && previous >= seen ? previous + 1 : seen
}

/**
 * A short digest of a call's result, for telling "returned the same again" from "returned
 * something new".
 * @param {string | unknown[]} result the result's text, or its content blocks (blocks that are not
 *   text count too: a screenshot that changed is a new result)
 */
export function resultDigest(result) {
  const hash = createHash('sha1')
  for (const block of Array.isArray(result) ? result : [{ type: 'text', text: typeof result === 'string' ? result : '' }]) {
    if (block?.type === 'text' && typeof block.text === 'string') hash.update('\u0000text\u0000' + withoutSavedAt(block.text))
    else try { hash.update('\u0000' + JSON.stringify(block)) } catch { hash.update('\u0000other') }
  }
  return hash.digest('base64').slice(0, 16)
}

/**
 * Record one finished call and see whether a rule has a reminder for it.
 * At most one reminder per call. When several rules are due, the ones about failures win, since
 * they carry the error: error streak, then error recurrence, then alternating. A rule that was due
 * but lost counts as notified, so it does not repeat on the next call.
 * The reminder is also kept for closeStep, which decides what the model is told.
 * @param {ReturnType<typeof newHygiene>} state
 * @param {ReturnType<typeof callEntry>} entry
 * @param {{ historySize: number, alternatingCycles: number, errorStreak: number,
 *           errorRecurrence: number, errorRecurrenceWindow: number, cyclePeriod: number, cycleRounds: number,
 *           revisitSteps: number, loopStopExemptTools?: string[], loopStopSlowCallSeconds?: number }} config
 * @returns {undefined
 *   | { kind: 'alternating', run: number, a: string, b: string }
 *   | { kind: 'cycle', period: number, run: number }
 *   | { kind: 'revisit', run: number, steps: number }
 *   | { kind: 'error-streak', tool: string, run: number }
 *   | { kind: 'error-recurrence', tool: string, key: string, family?: string, count: number, calls: number, familyCalls?: number }}
 */
export function recordCall(state, entry, config) {
  state.calls++
  const mark = entry.key.length > 80 ? createHash('sha1').update(entry.key).digest('base64') : entry.key
  const repeated = !entry.family && state.seen.has(mark)
  // Whether the call brought nothing new: the same call as one made earlier in this turn, known to
  // have returned what it returned then. Never the case for
  //   MCP tools: pressing the same button again is an action with a new effect;
  //   tools that wait (job_output, wait_agent, ...): "still running" twice is time passing;
  //   a call that ran for seconds: it waited for something or did real work.
  const waited = (config.loopStopExemptTools ?? []).includes(entry.name) ||
    (config.loopStopSlowCallSeconds > 0 && entry.ms >= config.loopStopSlowCallSeconds * 1000)
  const stale = repeated && !waited && entry.out !== undefined && state.results.get(mark) === entry.out
  if (entry.out !== undefined) state.results.set(mark, entry.out)
  state.history.push(entry)
  if (state.history.length > config.historySize) state.history.shift()
  const history = state.history

  let streak
  if (config.errorStreak >= 2) {
    // Counted on past the history's length, so a streak longer than the history keeps being reported.
    const run = state.errorRun = runPastHistory(errorStreak(history), state.errorRun, history, config.historySize)
    if (run === 0) {
      state.errorNotified = 0
    } else if (run >= config.errorStreak && run % config.errorStreak === 0 && run > state.errorNotified) {
      state.errorNotified = run
      streak = { kind: 'error-streak', tool: entry.name, run }
    }
  }

  let recurrence
  if (config.errorRecurrence >= 2) {
    const hit = errorRecurrence(history, Math.min(config.errorRecurrenceWindow, config.historySize))
    if (hit && hit.count >= config.errorRecurrence) {
      const previous = state.recurrenceNotified.get(hit.key)
      // Count new failures, not the change in a sliding total (old failures can expire).
      const since = previous ? history.slice(-Math.min(state.calls - previous, history.length)) : []
      const added = since.filter(item => item.isError && (hit.family
        ? item.family === hit.family : !item.family && item.sig === entry.sig)).length
      if (!previous || added >= config.errorRecurrence || state.calls - previous >= config.errorRecurrenceWindow) {
        state.recurrenceNotified.set(hit.key, state.calls)
        recurrence = { kind: 'error-recurrence', tool: entry.name, ...hit }
      }
    }
  }

  let alternating
  const cycles = config.alternatingCycles
  if (cycles >= 2) {
    // Counted on past the history's length: two calls taking turns for longer than the history
    // holds keep being reported (and counted towards ending the turn).
    const before = state.alternatingRun
    const run = state.alternatingRun = runPastHistory(alternatingRun(history.map(item => item.key)), before, history, config.historySize)
    // A run that did not grow by this call was broken off: what follows is a new run, reported
    // from its own first full cycle count, also when the same two calls take it up again.
    if (run <= before) {
      state.alternatingNotified = 0
      state.alternatingPair = ''
    }
    if (run >= cycles * 2 && run % 2 === 0) {
      // A different pair is a new ping-pong: it is reported from its own first full cycle count.
      const pair = [history[history.length - 2].key, history[history.length - 1].key].sort().join('\u0001')
      if (pair !== state.alternatingPair) state.alternatingNotified = 0
      if (run > state.alternatingNotified) {
        state.alternatingNotified = run
        state.alternatingPair = pair
        alternating = { kind: 'alternating', run, a: history[history.length - 2].name, b: history[history.length - 1].name }
      }
    }
  }

  // A cycle of three or more calls going round (cycleRounds full rounds), reported again after
  // every further cycleRounds rounds.
  let cycle
  if (config.cycleRounds >= 2 && config.cyclePeriod >= 3) {
    // The history holds historySize calls, so a cycle is only seen in full when
    // historySize >= cyclePeriod * cycleRounds; longer ones are counted from where they were first seen.
    const hit = cycleRun(history.map(item => item.key), config.cyclePeriod)
    if (!hit) {
      state.inCycle = false
      state.cycleSince = 0
    } else {
      // Calls of this cycle not yet reported. Counted here because the run length itself stops
      // growing once the cycle fills the history.
      state.cycleSince = state.inCycle ? state.cycleSince + 1 : hit.run
      state.inCycle = true
      if (state.cycleSince >= hit.period * config.cycleRounds) {
        state.cycleSince = 0
        cycle = { kind: 'cycle', period: hit.period, run: hit.run }
      }
    }
  }

  // Nothing new for a long stretch: for revisitSteps steps in a row, every call repeated, argument
  // for argument, a call already made in this turn. Order does not matter, so it also sees
  // wandering over the same files that never settles into a fixed cycle. Steps are counted, not
  // calls: a model checking its answer re-reads thirty files in two steps, and that is fine.
  let revisit
  if (config.revisitSteps >= 2) {
    // MCP tools are left out: clicking the same button or pressing the same key again is an action
    // with a new effect, not a repeated observation.
    if (repeated) {
      state.revisits++
      state.revisitSteps.add(entry.step ?? 'call ' + state.calls)
      state.revisitKeys.add(mark)
    } else {
      state.revisits = 0
      state.revisitSteps.clear()
      state.revisitKeys.clear()
      state.revisitNotifiedSteps = 0
    }
    // Three or more different calls: one call repeated (a button pressed twelve times) or two taking
    // turns are the repeat and alternating rules' cases.
    if (state.revisitKeys.size >= 3 && state.revisitSteps.size - state.revisitNotifiedSteps >= config.revisitSteps) {
      state.revisitNotifiedSteps = state.revisitSteps.size
      revisit = { kind: 'revisit', run: state.revisits, steps: state.revisitSteps.size }
    }
  }

  state.seen.add(mark)
  const hit = streak ?? recurrence ?? alternating ?? cycle ?? revisit

  const open = state.open
  open.calls++
  if (!stale) open.fresh = true
  if (hit) {
    open.hits.set(hit.kind, hit)   // one reminder per rule and step: the newest
    // The alternating rule reports again on every round; towards ending the turn it counts once
    // per alternatingCycles rounds, like its first report and like the cycle rule.
    if (hit.kind !== 'alternating' || hit.run % (config.alternatingCycles * 2) === 0) open.counted.add(hit.kind)
  }
  return hit
}

/**
 * Close the step whose calls have all been recorded; call once before the next step is entered.
 * Returns what the model is to be told, and sets state.stop when the turn is to be ended.
 *
 * Reminders are advice. A reminder counts as ignored when every call of the step it comes from
 * brought nothing new (see recordCall); one call that did starts all counts over. Each rule is
 * counted on its own (two rules reporting the same stretch are not two reminders ignored). When
 * one rule's count reaches loopStopAfterReminders, the last warning ('final') goes out in place of
 * the reminders. If the model then makes nothing but such calls for loopStopGraceSteps more steps
 * (at least one), state.stop is set. A step without calls changes nothing.
 *
 * The caller must call clearEscalation when it does not deliver what this returns, or when
 * something reached the model from outside: a reminder nobody saw was not ignored.
 * @param {ReturnType<typeof newHygiene>} state
 * @param {{ loopStopAfterReminders: number, loopStopGraceSteps: number }} config
 * @returns {{ notices: object[], stop?: { kind: 'loop-ignored', reminders: number, steps: number } }}
 *   notices: the reminders of recordCall, or one { kind: 'final', reminders, steps, after }, where
 *   steps is the number of steps in a row that brought nothing new
 */
export function closeStep(state, config) {
  const step = state.open
  state.open = newStep()
  const notices = [...step.hits.values()]
  if (!(config.loopStopAfterReminders >= 1) || step.calls === 0) return { notices }
  if (step.fresh) {
    clearEscalation(state)
    return { notices }
  }
  state.staleSteps++
  if (state.final) {
    // The last warning has been given: nothing more to say, only to see whether it changed anything.
    if (!state.stop && ++state.final.steps >= Math.max(1, config.loopStopGraceSteps)) {
      state.stop = { kind: 'loop-ignored', reminders: state.final.reminders, steps: state.staleSteps }
    }
    return { notices: [], stop: state.stop }
  }
  let due
  for (const kind of step.counted) {
    const reminders = state.strikes[kind] = (state.strikes[kind] ?? 0) + 1
    if (reminders >= config.loopStopAfterReminders && !(due?.reminders >= reminders)) due = { kind: 'final', reminders, steps: state.staleSteps, after: kind }
  }
  if (!due) return { notices }
  state.final = { reminders: due.reminders, steps: 0 }
  return { notices: [due] }
}
