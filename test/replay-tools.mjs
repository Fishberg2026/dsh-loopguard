// Replay the tool calls of recorded DSH session logs through the between-step reminder rules and
// report what the model would have been told, and which turns would have been ended. Uses
// lib/hygiene.js, the same code the plugin runs, at the same points: reset at a new turn or a real
// user message, one closeStep per step, the count of ignored reminders cleared when a message from
// outside (a finished job, a sub-agent's result, another guard) was taken into a step. Calls a
// program tool call makes (PTC, logged as tool/ptc-dispatch) count as calls of the step that made
// them, as they do live.
//
// What a replay cannot know:
//   - whether a reminder would have changed what the model did next. The "stop" rows say where a
//     turn would have been ended had it gone on exactly as recorded.
//   - how long a call really ran. The log has the time from the call being issued to its result
//     being committed, which includes waiting for approval and for the other calls of the step;
//     the plugin times the execution alone. A quick call that waited two seconds for approval
//     counts as a wait here and would not live, so stops can be under-reported. For an upper bound
//     run again with --set loopStopSlowCallSeconds=0 (no call counts as a wait by its duration).
//   - the guard staying silent after its own recovery stopped; calls made by a program tool call
//     have no duration. Both make the replay report more, never less.
//   - where in the hook order another guard's instruction was added. The replay takes it as seen
//     by the plugin's pre-step (the guard says nothing in that step). When the other guard's hook
//     wraps the plugin's, the plugin has already added its reminder; the replay then shows one
//     reminder fewer. Last warnings and endings are the same either way.
//
//   node test/replay-tools.mjs <sessions-root-or-file> [more roots...] [--skip-session <id-part>] [--set key=value]
//
// Prints counts, and for each reminder the session, turn, call number, rule and (only with --show-errors) a short error excerpt.
import fs from 'node:fs'
import path from 'node:path'
import { classifyResult, textOf } from '../lib/outcome.js'
import { DEFAULTS } from '../index.js'
import { callEntry, clearEscalation, closeStep, newHygiene, recordCall, resetHygiene, resultDigest } from '../lib/hygiene.js'
import { readSession } from './harness.mjs'

const args = process.argv.slice(2)
const skipSessions = []
let showErrors = false
const roots = []
const config = { ...DEFAULTS }
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--show-errors') showErrors = true
  else if (args[i] === '--skip-session') skipSessions.push(args[++i])
  else if (args[i] === '--set') { const [key, value] = args[++i].split('='); config[key] = Number(value) }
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

function parseArgs(raw) {
  if (typeof raw !== 'string') return raw
  try { return JSON.parse(raw) } catch { return raw }
}

const totals = { files: 0, unreadable: 0, turns: 0, calls: 0, failures: 0, mcpCalls: 0, mcpFailures: 0 }
const byKind = {}
const hits = []

for (const root of roots) {
  for (const file of sessionFiles(root)) {
    let events
    try { events = readSession(file) } catch { totals.unreadable++; continue }
    totals.files++
    const session = path.basename(path.dirname(file))
    const state = newHygiene()
    const pending = new Map()
    let turn
    // calls of the running turn, to tell what happened after each reminder
    let turnCalls = []
    let turnHits = []
    let stopReported = false
    const closeTurn = () => {
      for (const hit of turnHits) {
        const after = turnCalls.slice(hit.turnCall)
        hit.after = {
          calls: after.length,
          failures: after.filter(c => c.isError).length,
          sameCause: after.filter(c => c.isError && (hit.familyKey ? c.family === hit.familyKey : c.sig === hit.sig)).length,
          lastOk: after.length ? !after.at(-1).isError : undefined,
        }
        delete hit.familyKey
        delete hit.sig
      }
      turnCalls = []
      turnHits = []
    }
    // ids of messages that went through the agent's inbox (what a step claims), as opposed to
    // what the host or a plugin adds to a step by itself
    const inbox = new Set()
    let step            // the running step, 'turn:step'
    let stepHits = new Map()   // the newest reminder of each rule in the running step
    const row = (base, extra) => ({ session: session.slice(0, 16), turn, call: state.calls, turnCall: turnCalls.length, ...base, ...extra })
    const report = record => {
      // Live, the turn is over where it was ended: what the recorded turn did after that is not counted.
      if (stopReported && record.kind !== 'stop') return
      byKind[record.kind] = (byKind[record.kind] ?? 0) + 1
      hits.push(record)
      turnHits.push(record)
    }
    const STEP_BODY = new Set(['assistant/message', 'tool/call', 'step/end', 'step/start', 'turn/end', 'turn/start'])
    for (let index = 0; index < events.length; index++) {
      const event = events[index]
      if (event.type === 'agent/inbox/spliced') {
        for (const message of event.data?.inserted ?? []) if (message?.id) inbox.add(message.id)
        continue
      }
      if (event.type === 'turn/start') {
        closeTurn()
        resetHygiene(state)
        stepHits = new Map()
        pending.clear()
        totals.turns++
        turn = event.data?.turn ?? turn
        stopReported = false
        continue
      }
      if (event.type === 'step/start') {
        // What this step was given, as the plugin's pre-step sees it: the messages logged between
        // the step's start and the model's response.
        let user = false     // a real user message: the rules start over and the guard stays silent
        let owner = false    // another guard's instruction: the guard stays silent, the count starts over
        let outside = false  // anything else that came through the inbox (a finished job, a sub-agent's result)
        for (let ahead = index + 1; ahead < events.length && !STEP_BODY.has(events[ahead].type); ahead++) {
          if (events[ahead].type !== 'user/message') continue
          const kind = events[ahead].data?.source?.kind
          if (kind === 'user') user = true
          else if (kind === 'melo-guard') owner = true
          else if (kind !== 'loop-guard' && inbox.has(events[ahead].data?.id)) outside = true
        }
        if (user) {
          resetHygiene(state)
          stepHits = new Map()
        }
        // The previous step is complete: what the model is told now, and whether the turn is ended here.
        const closed = closeStep(state, config)
        const news = user || owner || outside
        if (closed.stop && !news) {
          // Reported once: live, the turn would be over here.
          if (!stopReported) {
            report(row({ kind: 'stop', reminders: closed.stop.reminders, steps: closed.stop.steps }))
            stopReported = true
          }
        } else {
          if (news) clearEscalation(state)
          // Next to a user message or another guard's instruction the guard says nothing; a last
          // warning is not sent together with news from outside.
          for (const notice of user || owner ? [] : closed.notices) {
            if (notice.kind === 'final') { if (!news) report(row({ kind: 'final', reminders: notice.reminders, steps: notice.steps, after: notice.after })) }
            else if (stepHits.has(notice.kind)) report(stepHits.get(notice.kind))
          }
        }
        stepHits = new Map()
        step = event.data?.turn + ':' + event.data?.step
        continue
      }
      if (event.type === 'tool/call') {
        pending.set(event.data?.callId, { name: event.data?.name, args: parseArgs(event.data?.arguments), time: event.time })
        continue
      }
      let call
      let isError
      let content
      let ms
      if (event.type === 'tool/ptc-dispatch') {
        call = { name: event.data?.name, args: parseArgs(event.data?.arguments) }
        isError = event.data?.isError === true
        content = event.data?.content
      } else if (event.type === 'tool/result' && event.surfaceOp === 'append') {
        const message = event.data?.message
        const id = message?.toolCallId ?? message?.source?.callId
        call = pending.get(id)
        pending.delete(id)
        isError = message?.isError === true
        content = message?.content
        if (Number.isFinite(call?.time) && Number.isFinite(event.time)) ms = event.time - call.time
      }
      if (!call) continue
      const classified = classifyResult(call.name, { isError, content })
      isError = classified.failed
      const errorText = classified.error
      totals.calls++
      if (isError) totals.failures++
      if (call.name?.startsWith('mcp__')) { totals.mcpCalls++; if (isError) totals.mcpFailures++ }
      const entry = callEntry(call.name, call.args, isError, errorText, step, resultDigest(isError ? String(errorText ?? '') : content), ms)
      turnCalls.push(entry)
      const hit = recordCall(state, entry, config)
      if (!hit) continue
      stepHits.set(hit.kind, row({ kind: hit.kind, tool: call.name }, {
        ...(hit.kind === 'error-recurrence' ? { key: hit.family ?? 'same-error', count: hit.count, calls: hit.calls } : { run: hit.run }),
        error: showErrors && errorText ? errorText.replace(/\s+/g, ' ').slice(0, 120) : undefined,
        familyKey: entry.family, sig: entry.sig,
      }))
    }
    closeTurn()
  }
}

console.log(JSON.stringify({ ...totals, reminders: byKind }))
for (const hit of hits) console.log(JSON.stringify(hit))
