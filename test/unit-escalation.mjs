// Reminders that change nothing end the turn; a second discard for hesitation is retried with a notice.
// Run: node test/unit-escalation.mjs
import assert from 'node:assert/strict'
import { apply, DEFAULTS, testHooks } from '../index.js'
import { callEntry, clearEscalation, closeStep, newHygiene, recordCall, resetHygiene, resultDigest } from '../lib/hygiene.js'
import { fakeAgent, fakeCtx, sleep } from './harness.mjs'

let passed = 0
async function check(label, fn) {
  try { await fn(); passed++; console.log('ok   ', label) } catch (error) { console.log('FAIL ', label, '\n     ', error.stack ?? error.message); process.exitCode = 1 }
}
const warnings = []
console.warn = (...args) => warnings.push(args.join(' '))
const logged = event => warnings.filter(line => line.includes('"event":"' + event + '"')).map(line => JSON.parse(line.slice(line.indexOf('{'))))

const LIMITS = ' Existing instructions, permissions, corrections and stop decisions take priority. Never replay a write or an action with an uncertain result.'

// ---- the rules alone -------------------------------------------------------

/**
 * Play steps (each a list of calls { tool, args, out, ms, failed, error }) through the rules, closing
 * every step as the plugin does. Returns what the model would be told after each step that drew
 * something ([step, kind, ...]), and the step after which the turn would be ended.
 */
function play(steps, config = DEFAULTS, state = newHygiene(), firstStep = 1) {
  const told = []
  let stopAfter
  steps.forEach((calls, index) => {
    const step = firstStep + index
    for (const call of calls) {
      recordCall(state, callEntry(call.tool ?? 'read', call.args, Boolean(call.failed), call.error, step, call.out, call.ms), config)
    }
    const closed = closeStep(state, config)
    for (const hit of closed.notices) told.push([step, hit.kind, hit.after].filter(value => value !== undefined))
    if (closed.stop && stopAfter === undefined) stopAfter = step
  })
  return { told, stopAfter, state }
}

/** `count` rounds over the same `period` files, `perStep` calls to a step (default: one round a step). */
function rounds(period, count, { out = file => 'same f' + file, perStep = period } = {}) {
  const steps = []
  for (let round = 0; round < count; round++) {
    for (let file = 0; file < period; file++) {
      if (!steps.length || steps.at(-1).length >= perStep) steps.push([])
      steps.at(-1).push({ args: { path: 'f' + file }, out: out(file, round) })
    }
  }
  return steps
}
const read = (file, out = 'same ' + file) => ({ args: { path: file }, out })

await check('a cycle that returns the same every time: two reminders, then the last warning, then the stop', () => {
  const { told, stopAfter, state } = play(rounds(10, 12))
  // The first round is new. The cycle is reported at 30 calls and after every further 30.
  assert.deepEqual(told, [[3, 'cycle'], [6, 'cycle'], [9, 'final', 'cycle']])
  assert.equal(stopAfter, 11, 'two more steps of the same after the warning')
  // Steps 2..11 brought nothing new.
  assert.deepEqual(state.stop, { kind: 'loop-ignored', reminders: 3, steps: 10 })
})

await check('the last warning says how many steps brought nothing new', () => {
  const state = newHygiene()
  let final
  rounds(10, 9).forEach((calls, index) => {
    for (const call of calls) recordCall(state, callEntry('read', call.args, false, undefined, index + 1, call.out), DEFAULTS)
    final = closeStep(state, DEFAULTS).notices.find(hit => hit.kind === 'final') ?? final
  })
  assert.deepEqual(final, { kind: 'final', reminders: 3, steps: 8, after: 'cycle' })
})

await check('the stop needs loopStopGraceSteps further steps of the same, counted in steps, not calls', () => {
  const { state } = play(rounds(10, 9))
  assert.equal(state.final.reminders, 3)
  assert.equal(state.stop, undefined, 'the warning has only just been issued')
  assert.equal(play([[read('f2'), read('f3'), read('f4')]], DEFAULTS, state, 10).stopAfter, undefined, 'one step, however many calls')
  assert.equal(play([[read('f5')]], DEFAULTS, state, 11).stopAfter, 11)
})

await check('after the last warning one call that brings something new calls it off, wherever it comes in its step', () => {
  const fresh = [read('never read before', 'x'), read('f0', 'changed')]
  for (const next of fresh) {
    for (const step of [[next], [read('f1'), next], [next, read('f1')], [read('f1'), next, read('f2')]]) {
      const { state } = play(rounds(10, 9))
      assert.ok(state.final)
      play([step], DEFAULTS, state, 10)
      assert.deepEqual([state.final, state.stop, state.strikes, state.staleSteps], [undefined, undefined, {}, 0])
      assert.equal(play(rounds(10, 2), DEFAULTS, state, 11).stopAfter, undefined, 'going back to the old files afterwards starts the count again')
    }
  }
})

await check('the second step after the warning: a repeated call and a new one, in either order, do not end the turn', () => {
  for (const last of [[read('f1'), read('new file', 'x')], [read('new file', 'x'), read('f1')], [read('f1'), read('f0', 'changed')]]) {
    const { state } = play(rounds(10, 9))
    play([[read('f0')]], DEFAULTS, state, 10)
    const { stopAfter } = play([last], DEFAULTS, state, 11)
    assert.equal(stopAfter, undefined)
    assert.equal(state.stop, undefined)
  }
})

await check('two rules reporting the same stretch are counted apart', () => {
  // One call per step: the revisit rule (12 steps) and the cycle rule (30 calls) both report it.
  const { told, stopAfter, state } = play(rounds(10, 6, { perStep: 1 }))
  assert.deepEqual(told, [[22, 'revisit'], [30, 'cycle'], [34, 'revisit'], [46, 'final', 'revisit']])
  assert.equal(stopAfter, 48)
  assert.equal(state.stop.reminders, 3)
})

await check('several reminders of one rule inside a step are one reminder', () => {
  // Step 1: twelve identical failing calls (the first is new, so the step is not counted at all).
  // Steps 2..4: twelve more each. Every step draws the rule two or three times.
  const failing = Array.from({ length: 12 }, () => ({ tool: 'apply_patch', args: { file: 'a' }, failed: true, error: 'no match', out: 'no match' }))
  const { told, stopAfter } = play([failing, failing, failing, failing, failing, failing])
  assert.deepEqual(told, [[1, 'error-recurrence'], [2, 'error-recurrence'], [3, 'error-recurrence'], [4, 'final', 'error-recurrence']])
  assert.equal(stopAfter, 6)
})

await check('a polling loop whose results keep changing gets reminders but is never warned or stopped', () => {
  for (const every of [1, 2]) {
    const { told, stopAfter, state } = play(rounds(4, 60, { out: (file, round) => file === 0 ? 'log at round ' + Math.floor(round / every) : 'same f' + file }))
    assert.ok(told.length >= 10)
    assert.ok(told.every(([, kind]) => kind === 'cycle' || kind === 'revisit'), JSON.stringify(told))
    assert.deepEqual([state.final, stopAfter], [undefined, undefined])
  }
})

await check('a poll that stays the same for a long stretch is warned, and the next change calls the warning off', () => {
  // The log changes every ninth round: three reminders and the warning fit in, the two steps after it do not.
  const quiet = every => play(rounds(4, 28, { out: (file, round) => file === 0 ? 'log ' + Math.floor(round / every) : 'same f' + file }))
  const { told, stopAfter, state } = quiet(9)
  assert.deepEqual(told.filter(([, kind]) => kind === 'final').map(([step]) => step), [9, 18, 27])
  assert.equal(stopAfter, undefined)
  assert.equal(state.stop, undefined)
  // Eleven steps with nothing new is where the turn is ended (reads are not waits: see the next checks).
  assert.equal(quiet(12).stopAfter, 11)
})

await check('one new call between reminders starts the count again', () => {
  const steps = [...rounds(10, 6), [read('something else', 'x')], ...rounds(10, 7)]
  const { told, stopAfter, state } = play(steps)
  assert.deepEqual(told, [[3, 'cycle'], [6, 'cycle'], [10, 'cycle'], [13, 'cycle']])
  assert.deepEqual(state.strikes, { cycle: 2 })
  assert.equal(stopAfter, undefined)
})

await check('MCP tools never count as unchanged, so a GUI routine is reminded but not stopped', () => {
  const steps = []
  for (let round = 0; round < 40; round++) {
    for (const [tool, args] of [['mcp__windows__Snapshot', {}], ['mcp__windows__Click', { x: 10, y: 20 }], ['mcp__windows__Wait', { ms: 500 }]]) {
      steps.push([{ tool, args, out: 'ok' }])
    }
  }
  const { told, stopAfter } = play(steps)
  assert.ok(told.length >= 10 && told.every(([, kind]) => kind === 'cycle'))
  assert.equal(stopAfter, undefined)
})

await check('waiting is not looping: quiet background jobs polled in turn are never warned or stopped', () => {
  const quiet = '(no new output)\n[status: running]'
  for (const jobs of [2, 3]) {
    for (const tool of ['job_output', 'wait_agent']) {
      const steps = Array.from({ length: 60 }, (_, n) => [{ tool, args: { job_id: 'job' + n % jobs, wait: true }, out: quiet, ms: 3 }])
      const { told, stopAfter, state } = play(steps)
      assert.ok(told.length >= 5, 'the reminders still go out')
      assert.ok(told.every(([, kind]) => kind !== 'final'))
      assert.deepEqual([state.final, stopAfter], [undefined, undefined])
    }
  }
})

await check('waiting is not looping: sleeping and checking a flag in turn is never warned or stopped', () => {
  const steps = Array.from({ length: 60 }, (_, n) => n % 2
    ? [{ tool: 'pwsh', args: { command: 'Test-Path done.flag' }, out: 'False', ms: 560 }]
    : [{ tool: 'pwsh', args: { command: 'Start-Sleep -Seconds 30' }, out: '(no output)', ms: 30400 }])
  const { told, stopAfter, state } = play(steps)
  assert.ok(told.length >= 5 && told.every(([, kind]) => kind === 'alternating'))
  assert.deepEqual([state.final, stopAfter], [undefined, undefined])
  // With no limit on the running time, the same sequence is two calls spinning.
  assert.ok(play(steps, { ...DEFAULTS, loopStopSlowCallSeconds: 0 }).stopAfter > 0)
})

await check('two quick calls taking turns with unchanged results: warned after three times three rounds, not after three', () => {
  const steps = Array.from({ length: 40 }, (_, n) => [{ tool: 'pwsh', args: { command: n % 2 ? 'git status' : 'git diff' }, out: 'same ' + n % 2, ms: 500 }])
  const { told, stopAfter } = play(steps)
  // The rule reminds at 6 calls and then every round; towards the stop it counts at 6, 12 and 18.
  assert.deepEqual(told.map(([step]) => step), [6, 8, 10, 12, 14, 16, 18])
  assert.deepEqual(told.at(-1), [18, 'final', 'alternating'])
  assert.equal(stopAfter, 20)
})

await check('the same with alternatingCycles 4: counted every four rounds, so the warning comes after three times four', () => {
  const steps = Array.from({ length: 40 }, (_, n) => [{ tool: 'pwsh', args: { command: n % 2 ? 'git status' : 'git diff' }, out: 'same ' + n % 2, ms: 500 }])
  const { told, stopAfter } = play(steps, { ...DEFAULTS, alternatingCycles: 4 })
  assert.deepEqual(told.map(([step]) => step), [8, 10, 12, 14, 16, 18, 20, 22, 24])
  assert.deepEqual(told.at(-1), [24, 'final', 'alternating'])
  assert.equal(stopAfter, 26)
})

await check('two calls taking turns for longer than the history holds are still reported, warned and stopped', () => {
  // One call a step; the log read changes until step 100 and never again. The history holds 80 calls.
  const steps = Array.from({ length: 140 }, (_, n) => [{ args: { path: n % 2 ? 'build.log' : 'config.json' }, out: n % 2 && n < 100 ? 'log ' + n : 'same' }])
  const { told, stopAfter } = play(steps)
  assert.deepEqual(told.slice(0, -1).map(([step, kind]) => [step, kind]), Array.from({ length: 57 }, (_, i) => [6 + 2 * i, 'alternating']), 'a reminder every round, past call 80 too')
  assert.deepEqual(told.at(-1), [120, 'final', 'alternating'])
  assert.equal(stopAfter, 122)
  // Waiting on two jobs in turn: reminded for as long as it lasts, never warned.
  const waiting = play(Array.from({ length: 120 }, (_, n) => [{ tool: 'job_output', args: { job_id: 'j' + n % 2 }, out: 'running' }]))
  assert.deepEqual(waiting.told, Array.from({ length: 58 }, (_, i) => [6 + 2 * i, 'alternating']))
  assert.equal(waiting.stopAfter, undefined)
})

await check('two calls that take turns again after something else came between are a new run, however long the earlier one was', () => {
  for (const earlier of [60, 200]) {
    // The log changes during the first stretch (reminders only), then one other call, then the
    // same two reads again, returning the same every time.
    const steps = Array.from({ length: earlier }, (_, n) => [{ args: { path: n % 2 ? 'build.log' : 'config.json' }, out: n % 2 ? 'log ' + n : 'same' }])
    steps.push([read('notes.md')])
    for (let n = 0; n < 40; n++) steps.push([{ args: { path: n % 2 ? 'build.log' : 'config.json' }, out: 'same' }])
    const { told, stopAfter } = play(steps)
    const after = told.filter(([step]) => step > earlier)
    assert.deepEqual(after.map(([step]) => step - earlier), [7, 9, 11, 13, 15, 17, 19], 'reported from its own first three rounds')
    assert.deepEqual(after.at(-1).slice(1), ['final', 'alternating'])
    assert.equal(stopAfter, earlier + 21)
  }
})

await check('a streak of failures longer than the history is still reported every four calls', () => {
  const steps = Array.from({ length: 100 }, (_, n) => [{ tool: 'apply_patch', args: { file: 'f' + n }, failed: true, error: 'no match ' + n, out: 'e' + n }])
  const { told, stopAfter } = play(steps)
  assert.deepEqual(told, Array.from({ length: 25 }, (_, i) => [4 * (i + 1), 'error-streak']))
  assert.equal(stopAfter, undefined, 'every call was a new one')
  // The streak rule is for different calls failing in a row. 80 failures of one call fill the
  // history without drawing it; the first different one makes all of them a streak at once, and
  // the count goes on from the length that was seen, not from one.
  const state = newHygiene()
  const streak = []
  for (let n = 1; n <= 96; n++) {
    const hit = recordCall(state, callEntry('apply_patch', { file: n <= 80 ? 'same' : 'f' + n }, true, n <= 80 ? 'no match' : 'no match ' + n, n, 'e' + n), DEFAULTS)
    if (hit?.kind === 'error-streak') streak.push([n, hit.run])
    closeStep(state, DEFAULTS)
  }
  assert.deepEqual(streak, [[81, 80], [85, 84], [89, 88], [93, 92]])
})

await check('a call counts as a wait from exactly loopStopSlowCallSeconds on', () => {
  const steps = ms => Array.from({ length: 40 }, (_, n) => [{ tool: 'pwsh', args: { command: n % 2 ? 'check' : 'look' }, out: 'same ' + n % 2, ms: n % 2 ? ms : 10 }])
  assert.equal(play(steps(1999)).stopAfter, 20)
  const atLimit = play(steps(2000))
  assert.equal(atLimit.stopAfter, undefined)
  assert.ok(atLimit.told.every(([, kind]) => kind === 'alternating'))
})

await check('revisiting without a fixed order: reminders at 12 and 24 steps, the warning at 36, the stop two steps on', () => {
  // 30 files read once, then re-read one per step in an order that never settles into a cycle.
  const steps = Array.from({ length: 30 }, (_, i) => [read('f' + i)])
  let seed = 7
  for (let step = 31; step <= 70; step++) {
    seed = (seed * 1103515245 + 12345) % 2147483648
    steps.push([read('f' + seed % 30)])
  }
  const { told, stopAfter } = play(steps, { ...DEFAULTS, cycleRounds: 0 })
  assert.deepEqual(told, [[42, 'revisit'], [54, 'revisit'], [66, 'final', 'revisit']])
  assert.equal(stopAfter, 68)
})

await check('one failing call repeated with the same error is warned and stopped as well', () => {
  const steps = Array.from({ length: 16 }, () => [{ tool: 'apply_patch', args: { file: 'a.js' }, failed: true, error: 'the text to replace was not found', out: 'the text to replace was not found' }])
  const { told, stopAfter } = play(steps)
  // Call 1 is new; the failure reminders at 4 and 8 count, and the third becomes the warning.
  assert.deepEqual(told.map(([step, kind]) => [step, kind.startsWith('error-') ? 'error' : kind]), [[4, 'error'], [8, 'error'], [12, 'final']])
  assert.equal(stopAfter, 14)
})

await check('known limit: one successful call repeated draws no rule here, so it is never stopped by this', () => {
  // A shell command that exits non-zero is a successful call to the host, with the exit code in its text.
  const steps = Array.from({ length: 300 }, () => [{ tool: 'pwsh', args: { command: 'npm test' }, out: 'FAIL src/a.test.js\n[exit code: 1]', ms: 600 }])
  const { told, stopAfter } = play(steps)
  assert.deepEqual([told, stopAfter], [[], undefined])
})

await check('a failing call whose error text changes every time is reminded, never warned', () => {
  const steps = Array.from({ length: 60 }, (_, n) => [{ tool: 'apply_patch', args: { file: 'a.js' }, failed: true, error: 'failed after ' + n + ' ms', out: 'failed after ' + n + ' ms' }])
  const { told, stopAfter } = play(steps)
  assert.ok(told.length >= 10 && told.every(([, kind]) => kind.startsWith('error-')))
  assert.equal(stopAfter, undefined)
})

await check('loopStopAfterReminders 0: reminders stay advice', () => {
  const { told, stopAfter, state } = play(rounds(10, 30), { ...DEFAULTS, loopStopAfterReminders: 0 })
  assert.ok(told.length >= 9)
  assert.ok(told.every(([, kind]) => kind !== 'final'))
  assert.deepEqual([state.final, state.stop, stopAfter], [undefined, undefined, undefined])
})

await check('loopStopAfterReminders 1: the first ignored reminder is the last warning', () => {
  const { told, stopAfter } = play(rounds(10, 8), { ...DEFAULTS, loopStopAfterReminders: 1 })
  assert.deepEqual(told, [[3, 'final', 'cycle']])
  assert.equal(stopAfter, 5)
})

await check('loopStopGraceSteps 0 and 1: there is always one step between the warning and the stop', () => {
  for (const grace of [0, 1]) {
    const { told, stopAfter } = play(rounds(10, 12), { ...DEFAULTS, loopStopGraceSteps: grace })
    assert.deepEqual(told.at(-1), [9, 'final', 'cycle'])
    assert.equal(stopAfter, 10)
  }
})

await check('a step without calls changes nothing', () => {
  const { state } = play(rounds(10, 9))
  assert.deepEqual(closeStep(state, DEFAULTS), { notices: [] })
  assert.equal(state.final.steps, 0)
  assert.equal(state.stop, undefined)
})

await check('"the same as last time": against the latest result of that call, and never without a digest', () => {
  const stale = outs => {
    const state = newHygiene()
    return outs.map((out, index) => {
      recordCall(state, callEntry('read', { path: 'log' }, false, undefined, index + 1, out), DEFAULTS)
      closeStep(state, DEFAULTS)
      return state.staleSteps
    })
  }
  assert.deepEqual(stale(['A', 'B', 'B', 'B']), [0, 0, 1, 2])
  assert.deepEqual(stale(['A', 'B', 'A', 'B']), [0, 0, 0, 0])
  assert.deepEqual(stale(['A', 'A', 'B', 'A', 'A']), [0, 1, 0, 0, 1])
  assert.deepEqual(stale([undefined, undefined, undefined]), [0, 0, 0], 'unknown is not "the same"')
  const { told, stopAfter } = play(rounds(10, 30, { out: () => undefined }))
  assert.ok(told.length >= 9 && told.every(([, kind]) => kind !== 'final'))
  assert.equal(stopAfter, undefined)
})

await check('a new turn and clearEscalation forget what they should', () => {
  const { state } = play(rounds(10, 12))
  assert.ok(state.stop)
  clearEscalation(state)
  assert.deepEqual([state.strikes, state.final, state.stop, state.staleSteps], [{}, undefined, undefined, 0])
  assert.ok(state.seen.size > 0, 'only the count: the calls made in this turn stay known')
  play(rounds(10, 12), DEFAULTS, state)
  recordCall(state, callEntry('read', { path: 'f0' }, false, undefined, 99, 'same f0'), DEFAULTS)
  resetHygiene(state)
  assert.deepEqual([state.strikes, state.final, state.stop, state.staleSteps, state.results.size, state.seen.size, state.open.calls],
    [{}, undefined, undefined, 0, 0, 0, 0])
  assert.deepEqual([state.revisits, state.revisitSteps.size, state.revisitKeys.size, state.revisitNotifiedSteps, state.history.length], [0, 0, 0, 0, 0])
  // The first pass of the new turn over the same files is new again.
  assert.deepEqual(play(rounds(10, 2), DEFAULTS, state).told, [])
})

await check('resultDigest: equal for equal results, different otherwise, never the text', () => {
  assert.equal(resultDigest('abc'), resultDigest('abc'))
  assert.notEqual(resultDigest('abc'), resultDigest('abd'))
  assert.equal(resultDigest(undefined), resultDigest(''))
  assert.equal(resultDigest('secret output').includes('secret'), false)
  assert.equal(resultDigest('x'.repeat(100000)).length, 16)
  // content blocks: text, and anything else by its whole value
  const text = value => ({ type: 'text', text: value })
  assert.equal(resultDigest([text('abc')]), resultDigest('abc'))
  assert.notEqual(resultDigest([text('a'), text('b')]), resultDigest([text('ab')]))
  const image = data => ({ type: 'image', mediaType: 'image/png', data })
  assert.equal(resultDigest([text('shot'), image('AAAA')]), resultDigest([text('shot'), image('AAAA')]))
  assert.notEqual(resultDigest([text('shot'), image('AAAA')]), resultDigest([text('shot'), image('BBBB')]))
  assert.notEqual(resultDigest([text('shot'), image('AAAA')]), resultDigest([text('shot')]))
  // a result too large to keep inline: the random file name in the host's note does not count
  const spilled = (preview, bytes, file) => preview + '\n\n(Omitted ' + bytes + ' bytes. Full formatted result stored at: C:\\Temp\\dsh-spill-x\\s1\\' + file + '-pwsh.txt. Read it with the read tool.)'
  assert.equal(resultDigest(spilled('head', 40000, '58f8746f16f7')), resultDigest(spilled('head', 40000, '94660b173f0e')))
  assert.notEqual(resultDigest(spilled('head', 40000, '58f8746f16f7')), resultDigest(spilled('head', 40001, '58f8746f16f7')))
  assert.notEqual(resultDigest(spilled('head', 40000, '58f8746f16f7')), resultDigest(spilled('heat', 40000, '58f8746f16f7')))
  assert.equal(resultDigest([text(spilled('head', 9, 'aaaaaaaaaaaa'))]), resultDigest([text(spilled('head', 9, 'bbbbbbbbbbbb'))]))
  // the same note when images were left out too
  const withImages = file => 'head\n\n(Omitted 123456 bytes. Omitted 3 images. Full formatted result stored at: C:\\Temp\\s1\\' + file + '-shot.txt. Read it with the read tool.)'
  assert.equal(resultDigest(withImages('58f8746f16f7')), resultDigest(withImages('94660b173f0e')))
  assert.notEqual(resultDigest(withImages('58f8746f16f7')), resultDigest(withImages('58f8746f16f7').replace('3 images', '4 images')))
  // the notes of grep, glob and the shell tools name a random file as well
  for (const note of [
    file => 'Found 100 of 900 matches\n\na.txt:1: x\n\n(Full grep result stored at: C:\\Temp\\s1\\' + file + '-grep.txt. Read it with the read tool.)',
    file => 'a.txt\nb.txt\n\n(Showing 2 of 900 paths, in modification-time order. Full sorted result stored at: C:\\Temp\\s1\\' + file + '-glob.txt. Read it with the read tool.)',
    file => 'a.txt\nb.txt\n\n(Showing 2 of 900 paths, sampled across 2 of the 40 top-level entries this pattern matched instead of taken in modification-time order. Narrow path to inspect a specific subtree. Full sorted result stored at: C:\\Temp\\s1\\' + file + '-glob.txt. Read it with the read tool.)',
    file => 'line 1\nline 2\n[output truncated; full output: C:\\Temp\\s1\\' + file + '-pwsh.txt]\n[exit code: 1]',
    file => 'line 1\n[some output was dropped from memory; full output: C:\\Temp\\s1\\' + file + '-a.txt, C:\\Temp\\s1\\' + file + '-b.txt]',
  ]) {
    assert.equal(resultDigest(note('58f8746f16f7')), resultDigest(note('94660b173f0e')), note('x'))
    assert.notEqual(resultDigest(note('58f8746f16f7')), resultDigest('one more line\n' + note('58f8746f16f7')), 'what was shown still counts')
  }
  assert.notEqual(resultDigest('line 1\n[output truncated; full output: C:\\x.txt]\n[exit code: 1]'), resultDigest('line 1\n[output truncated; full output: C:\\x.txt]\n[exit code: 2]'), 'the lines after the note still count')
  assert.notEqual(resultDigest('a.txt\n\n(Showing 2 of 900 paths. Full sorted result stored at: C:\\x.txt. Read it.)'), resultDigest('a.txt\n\n(Showing 2 of 901 paths. Full sorted result stored at: C:\\x.txt. Read it.)'), 'the counts in the note still count')
  // Only the host's notes are treated so. Text that merely contains one of the phrases keeps all of it:
  for (const [one, other] of [
    // a status file polled for progress
    ['{"step":"build; full output: see build.log","progress":41}', '{"step":"build; full output: see build.log","progress":42}'],
    ['state: ok; full output: 17 of 40 done', 'state: ok; full output: 18 of 40 done'],
    // a search hit in source that prints such a note
    ['Found 1 match\n\nsrc/render.ts:14:  const notice = `[output truncated; full output: ${a}]`', 'Found 1 match\n\nsrc/render.ts:14:  const notice = `[output truncated; full output: ${b}]`'],
    // a line of that shape that is not the last one of the text
    ['(Omitted 5 bytes. Full formatted result stored at: A. Read it.)\nthen 41', '(Omitted 5 bytes. Full formatted result stored at: B. Read it.)\nthen 41'],
    ['log: Full sorted result stored at: run 41', 'log: Full sorted result stored at: run 42'],
    // a note line with something else on it
    ['x [output truncated; full output: C:\\a.txt]', 'x [output truncated; full output: C:\\b.txt]'],
  ]) assert.notEqual(resultDigest(one), resultDigest(other), one)
})

// ---- through the plugin ----------------------------------------------------

function plugin(options = {}) {
  const ctx = fakeCtx()
  const appended = []
  const session = { id: 'session-esc', append: (type, data, opts) => { appended.push({ type, data, opts }); return { seq: appended.length } } }
  const agent = { ...fakeAgent('session-esc'), session }
  apply(ctx, { traceFile: null, logFile: null, dropReasoningOverChars: 0, ...options })
  let turn = 1
  let step = 0
  let provided = 0
  const h = {
    ctx, agent, appended,
    /** The pre-step of the next step; `added` are messages another hook adds on the way. */
    pre: (messages = [], added = []) => ctx.waterfall('agent/pre-step', [{ agent, turn, step: ++step, messages }], async () => ({ kind: 'enter', messages: [...messages, ...added] })),
    result: (name, args, text, isError = false) => ctx.emit('tools/result', { agent, name, callId: String(Math.random()), arguments: args }, { isError, content: [{ type: 'text', text }] }),
    read: (file, text) => h.result('read', { path: file }, text),
    /** A call through the execute hook, taking `ms` to run. */
    async timed(name, args, text, ms) {
      const exec = { agent, name, callId: String(Math.random()), arguments: args }
      await ctx.waterfall('tools/execute', [exec], async () => { await sleep(ms) })
      ctx.emit('tools/result', exec, { isError: false, content: [{ type: 'text', text }] })
    },
    get step() { return step },
    get provided() { return provided },
    endTurn(reason = { kind: 'completed' }) { ctx.emit('session/event', session, { type: 'turn/end', data: { turn, reason } }) },
    newTurn() { turn++; step = 0 },
    /** One response through the stream hook; returns the finish chunk. */
    async respond(text, sessionId = 'session-esc') {
      async function* provider() {
        provided++
        yield { type: 'block-start', index: 0, blockType: 'reasoning' }
        for (let i = 0; i < text.length; i += 40) yield { type: 'reasoning-delta', index: 0, text: text.slice(i, i + 40) }
        yield { type: 'finish', reason: { kind: 'stop' } }
      }
      let last
      for await (const chunk of ctx.waterfallSync('llm/stream', [{ sessionId, model: 'm' }], () => provider())) last = chunk
      return last
    },
    failed: (finish, more = {}) => ctx.waterfall('agent/request-error', [{ agent, turn, step, provider: 'p', failure: finish.reason.failure, ...more }], async () => undefined),
    /** The host committing a message of the running step to the session (what an observer of the session sees). */
    commit: message => ctx.emit('session/event', session, { type: 'user/message', data: message }),
  }
  return h
}

const hesitating = 'Let me check the rule again. Let me read it once more. Let me decide. Let me go. '.repeat(40)
// One long line going round: tight repetition, with enough different words to stay under the word rule.
const lineLoop = 'Next comes memo M-0042 from the audit ledger of the northern branch office, then the total is carried over.\n'.repeat(60)
const kindsOf = decision => decision.messages.filter(message => message.source?.kind === 'loop-guard').map(message => message.source.summary.replace('loop guard: ', ''))
const userSays = text => ({ source: { kind: 'user' }, content: [{ type: 'text', text }] })

/** One step: the guard's decision, then a round of ten reads that return what they returned before. */
async function roundStep(h, messages, added) {
  const decision = await h.pre(messages, added)
  for (let file = 0; file < 10; file++) h.read('f' + file, 'same ' + file)
  return decision
}

/** Rounds until the step in which the guard ends the turn; returns what was delivered on the way. */
async function untilEnded(h, limit = 30) {
  const delivered = []
  for (let n = 0; n < limit; n++) {
    const decision = await roundStep(h)
    for (const kind of kindsOf(decision)) delivered.push([h.step, kind])
    const finish = await h.respond('thinking about the next call')
    if (finish.reason.kind === 'error') return { delivered, endedAt: h.step, finish, decision }
  }
  return { delivered }
}

await check('through the plugin: the warning is delivered once, then the turn is ended with a stated reason', async () => {
  warnings.length = 0
  const h = plugin()
  const { delivered, endedAt, finish, decision } = await untilEnded(h)
  // Rounds are steps 1..9; the warning arrives with step 10; steps 10 and 11 repeat; step 12 is ended.
  assert.deepEqual(delivered, [[4, 'cycle'], [7, 'cycle'], [10, 'final']])
  assert.equal(endedAt, 12)
  assert.equal(decision.kind, 'enter', 'the step is entered, so nothing it claimed is lost')
  assert.deepEqual(finish.reason.failure, {
    code: 'LOOP_GUARD_LOOP_IGNORED',
    message: 'loop guard: the turn was ended because every call of the last 10 steps repeated an earlier call and returned nothing new, after reminders and a last warning',
  })
  const provided = h.provided
  assert.equal(await h.failed(finish), undefined, 'this failure is final: no retry')
  assert.equal((await h.respond('x')).reason.kind, 'error', 'a retry some other handler asks for fails the same way')
  assert.equal(h.provided, provided, 'no model is called for an ended turn')
  assert.deepEqual(logged('stop').map(({ kind, step, reminders, steps }) => ({ kind, step, reminders, steps })), [{ kind: 'loop-ignored', step: 12, reminders: 3, steps: 10 }])
  assert.deepEqual(logged('remind').map(entry => entry.kind), ['cycle', 'cycle', 'final'])
  h.endTurn({ kind: 'error' })
  h.newTurn()
  assert.equal((await h.pre([userSays('again')])).kind, 'enter')
  assert.equal((await h.respond('fine')).reason.kind, 'stop', 'the next turn starts clean')
})

await check('through the plugin: every notice is one fixed text with numbers', async () => {
  const h = plugin()
  let final
  for (let n = 0; n < 12 && !final; n++) final = (await roundStep(h)).messages.find(message => message.source.summary === 'loop guard: final')
  assert.equal(final.content[0].text, 'Loop guard notice: the reminders changed nothing. Every call of the last 8 steps repeated an earlier call of this turn and returned the same result as before. Do not make these calls again. Make a call you have not made yet, or reply now with what you have established, what is still missing, and what is blocking you. If the next steps only repeat again, this turn will be ended.' + LIMITS)
  assert.deepEqual(Object.keys(final.source).sort(), ['form', 'kind', 'summary'])
})

await check('through the plugin: a reply after the warning ends the turn the ordinary way, and the next turn starts from zero', async () => {
  warnings.length = 0
  const h = plugin()
  for (let n = 0; n < 10; n++) await roundStep(h)   // step 10 carried the warning and repeated the round once more
  h.endTurn()
  h.newTurn()
  const delivered = []
  for (let n = 0; n < 9; n++) for (const kind of kindsOf(await roundStep(h, n ? [] : [userSays('next task')]))) delivered.push([h.step, kind])
  assert.deepEqual(delivered, [[4, 'cycle'], [7, 'cycle']], 'the old files are new again, and the count starts over')
  assert.equal((await h.respond('ok')).reason.kind, 'stop')
  assert.equal(logged('stop').length, 0)
})

await check('through the plugin: a warning that a user message displaces does not count', async () => {
  const h = plugin()
  for (let n = 0; n < 9; n++) await roundStep(h)
  // The warning is due with this step, but the user has just written: the guard adds nothing and forgets it.
  const decision = await roundStep(h, [userSays('carry on')])
  assert.equal(decision.messages.length, 1)
  for (let n = 0; n < 4; n++) {
    await roundStep(h)
    assert.equal((await h.respond('ok')).reason.kind, 'stop')
  }
})

await check("through the plugin: a warning withheld for another guard's instruction is not counted either", async () => {
  warnings.length = 0
  const h = plugin()
  const owner = { source: { kind: 'melo-guard' }, content: [{ type: 'text', text: 'owner instruction' }] }
  const delivered = []
  for (let n = 0; n < 16; n++) {
    // Step 10 is where the warning is due.
    for (const kind of kindsOf(await roundStep(h, [], h.step === 9 ? [owner] : []))) delivered.push([h.step, kind])
    assert.equal((await h.respond('ok')).reason.kind, 'stop', 'step ' + h.step)
  }
  // Nothing at step 10, and the count starts over from there: the reminders go on as ordinary ones.
  assert.deepEqual(delivered, [[4, 'cycle'], [7, 'cycle'], [13, 'cycle'], [14, 'revisit'], [16, 'cycle']])
  assert.equal(logged('stop').length, 0)
})

await check("through the plugin: another guard's instruction at the step where the turn was to be ended rescues it", async () => {
  const owner = { source: { kind: 'melo-guard' }, content: [{ type: 'text', text: 'owner instruction' }] }
  // (a) added by a hook this plugin's pre-step wraps: seen in the decision on the way back
  warnings.length = 0
  let h = plugin()
  for (let n = 0; n < 16; n++) {
    await roundStep(h, [], h.step === 11 ? [owner] : [])
    assert.equal((await h.respond('ok')).reason.kind, 'stop', 'step ' + h.step)
  }
  assert.equal(logged('stop').length, 0)
  // (b) added by a hook that wraps this plugin: only seen when the host commits the step's messages,
  // which is after the pre-step and before the request
  warnings.length = 0
  h = plugin()
  let provided
  for (let n = 0; n < 12; n++) {
    await roundStep(h)
    if (h.step === 12) { provided = h.provided; h.commit(owner) }
    assert.equal((await h.respond('ok')).reason.kind, 'stop', 'step ' + h.step)
  }
  assert.equal(h.provided, provided + 1, 'the model was called for step 12')
  assert.deepEqual(logged('stop').map(entry => entry.step), [12])
  assert.deepEqual(logged('stop-withdrawn').map(entry => entry.step), [12])
  // The count starts over: three reminders again (13, 16 and, as the last warning, 19), the end at 21.
  const later = []
  for (let n = 0; n < 8; n++) {
    for (const kind of kindsOf(await roundStep(h))) later.push([h.step, kind])
    if (h.step === 13) {
      // With the ending withdrawn the watchdog retries a discarded response again, as in any step.
      const discarded = await h.respond(hesitating)
      assert.equal(discarded.reason.failure.code, 'LOOP_GUARD_REASONING_LOOP')
      assert.deepEqual(await h.failed(discarded), { kind: 'retry' })
      assert.equal(logged('rethink-refused').length, 0)
    }
    assert.equal((await h.respond('ok')).reason.kind, 'stop', 'step ' + h.step)
  }
  assert.deepEqual(later.filter(([, kind]) => kind !== 'revisit'), [[13, 'cycle'], [16, 'cycle'], [19, 'final']])
  await roundStep(h)
  assert.equal((await h.respond('ok')).reason.failure.code, 'LOOP_GUARD_LOOP_IGNORED', 'step 21')
  assert.deepEqual(logged('stop').map(entry => entry.step), [12, 21], 'the later ending is logged as well')
  // (c) the same instruction one step earlier, in the first step after the warning
  warnings.length = 0
  h = plugin()
  for (let n = 0; n < 16; n++) {
    await roundStep(h)
    if (h.step === 11) h.commit(owner)
    assert.equal((await h.respond('ok')).reason.kind, 'stop', 'step ' + h.step)
  }
  assert.equal(logged('stop').length, 0)
})

await check("through the plugin: another guard's instruction does not lift the step limit", async () => {
  warnings.length = 0
  const h = plugin({ maxStepsPerTurn: 3 })
  for (let n = 0; n < 3; n++) { await h.pre(); assert.equal((await h.respond('ok')).reason.kind, 'stop') }
  await h.pre()
  h.commit({ source: { kind: 'melo-guard' }, content: [{ type: 'text', text: 'owner instruction' }] })
  assert.equal((await h.respond('ok')).reason.failure.code, 'LOOP_GUARD_STEP_BUDGET')
  assert.equal(logged('stop-withdrawn').length, 0)
})

await check('through the plugin: where something retries every failure, the turn is ended by cancelling it', async () => {
  // (a) the provider's retry policy says so: cancelled at the first failure
  warnings.length = 0
  let h = plugin()
  let { finish } = await untilEnded(h)
  assert.equal(await h.failed(finish, { retryPolicy: { mode: 'always' } }), undefined)
  assert.deepEqual(h.agent.calls, [{
    op: 'cancel',
    cause: { kind: 'hook', reason: 'LOOP_GUARD_LOOP_IGNORED: loop guard: the turn was ended because every call of the last 10 steps repeated an earlier call and returned nothing new, after reminders and a last warning' },
    options: { keepInbox: true },
  }])
  assert.deepEqual(logged('stop-cancel').map(({ where, code }) => [where, code]), [['retry-policy', 'LOOP_GUARD_LOOP_IGNORED']])
  await h.failed(finish, { retryPolicy: { mode: 'always' } })
  assert.equal(h.agent.calls.length, 1, 'once')
  // (b) an ordinary policy: the failure is final by itself, nothing is cancelled
  warnings.length = 0
  h = plugin()
  ;({ finish } = await untilEnded(h))
  assert.equal(await h.failed(finish, { retryPolicy: { mode: 'normal', maxRetries: 3, retryableCodes: ['RATE_LIMIT'] } }), undefined)
  assert.equal(await h.failed(finish), undefined)
  assert.deepEqual(h.agent.calls, [])
  // (c) ... unless the request comes again all the same: then someone did retry it
  const provided = h.provided
  assert.equal((await h.respond('x')).reason.failure.code, 'LOOP_GUARD_LOOP_IGNORED')
  assert.equal((await h.respond('x')).reason.failure.code, 'LOOP_GUARD_LOOP_IGNORED')
  assert.equal(h.provided, provided, 'still no model call')
  assert.deepEqual(h.agent.calls.map(call => [call.op, call.cause.kind, call.options.keepInbox]), [['cancel', 'hook', true]])
  assert.deepEqual(logged('stop-cancel').map(({ where }) => where), ['request'])
  // (d) the step limit is ended the same way
  warnings.length = 0
  h = plugin({ maxStepsPerTurn: 1 })
  await h.pre(); await h.respond('ok'); await h.pre()
  finish = await h.respond('ok')
  await h.failed(finish, { retryPolicy: { mode: 'always' } })
  assert.equal(h.agent.calls[0].cause.reason, 'LOOP_GUARD_STEP_BUDGET: loop guard: the turn was ended at its limit of 1 steps')
  // A watchdog discard is not such a failure: it is retried, never cancelled.
  h = plugin()
  await h.pre()
  finish = await h.respond(hesitating)
  assert.deepEqual(await h.failed(finish, { retryPolicy: { mode: 'always' } }), { kind: 'retry' })
  assert.deepEqual(h.agent.calls, [])
})

await check('through the plugin: with loopStopAfterReminders 1 the texts do not speak of reminders that never came', async () => {
  warnings.length = 0
  const h = plugin({ loopStopAfterReminders: 1 })
  const texts = []
  let finish
  for (let n = 0; n < 8 && finish?.reason.kind !== 'error'; n++) {
    const decision = await roundStep(h)
    texts.push(...decision.messages.map(message => message.content[0].text))
    finish = await h.respond('ok')
  }
  assert.deepEqual(texts, ['Loop guard notice: Every call of the last 2 steps repeated an earlier call of this turn and returned the same result as before. Do not make these calls again. Make a call you have not made yet, or reply now with what you have established, what is still missing, and what is blocking you. If the next steps only repeat again, this turn will be ended.' + LIMITS])
  assert.equal(finish.reason.failure.message, 'loop guard: the turn was ended because every call of the last 4 steps repeated an earlier call and returned nothing new, after a last warning')
})

await check('through the plugin: reminders the model never saw are not counted as ignored', async () => {
  const h = plugin()
  const owner = { source: { kind: 'melo-guard' }, content: [{ type: 'text', text: 'owner instruction' }] }
  const delivered = []
  for (let n = 0; n < 12; n++) {
    // Steps 4 and 7 are where the two reminders are due.
    for (const kind of kindsOf(await roundStep(h, [], [3, 6].includes(h.step) ? [owner] : []))) delivered.push([h.step, kind])
    assert.equal((await h.respond('ok')).reason.kind, 'stop')
  }
  assert.deepEqual(delivered, [[10, 'cycle']], 'the first reminder that reaches the model is an ordinary one')
})

await check('through the plugin: a user message at the step where the turn was to be ended rescues it', async () => {
  warnings.length = 0
  const h = plugin()
  for (let n = 0; n < 11; n++) await roundStep(h)
  const decision = await roundStep(h, [userSays('try the other folder')])
  assert.equal(decision.messages.length, 1)
  assert.equal((await h.respond('ok')).reason.kind, 'stop')
  for (let n = 0; n < 2; n++) { await roundStep(h); assert.equal((await h.respond('ok')).reason.kind, 'stop') }
  assert.equal(logged('stop').length, 0)
})

await check('through the plugin: a finished job or a sub-agent result at that step rescues the turn too, and is passed on', async () => {
  warnings.length = 0
  for (const kind of ['tool-jobs', 'subagent']) {
    const h = plugin()
    for (let n = 0; n < 11; n++) await roundStep(h)
    const news = { source: { kind }, content: [{ type: 'text', text: 'Background job finished: BUILD-DONE' }] }
    const decision = await roundStep(h, [news])
    assert.deepEqual(decision.messages, [news])
    assert.equal((await h.respond('ok')).reason.kind, 'stop')
    // The count starts over: the next reminders are ordinary ones.
    const delivered = []
    for (let n = 0; n < 6; n++) for (const k of kindsOf(await roundStep(h))) delivered.push(k)
    assert.deepEqual(delivered, ['cycle', 'revisit', 'cycle'])
  }
  assert.equal(logged('stop').length, 0)
})

await check('through the plugin: a last warning is not sent together with news from outside', async () => {
  const h = plugin()
  for (let n = 0; n < 9; n++) await roundStep(h)
  const news = { source: { kind: 'tool-jobs' }, content: [{ type: 'text', text: 'job done' }] }
  assert.deepEqual(kindsOf(await roundStep(h, [news])), [])
})

await check('through the plugin: the result of each call counts, not only the call (reads)', async () => {
  warnings.length = 0
  const h = plugin()
  const delivered = new Set()
  for (let round = 0; round < 40; round++) {
    for (const kind of kindsOf(await h.pre())) delivered.add(kind)
    h.read('build.log', 'line ' + round)
    for (const file of ['a', 'b', 'c']) h.read(file, 'same ' + file)
    assert.equal((await h.respond('ok')).reason.kind, 'stop')
  }
  assert.ok(delivered.has('cycle'))
  assert.equal(delivered.has('final'), false)
  assert.equal(logged('stop').length, 0)
})

await check('through the plugin: the result of each call counts, not only the call (failures)', async () => {
  warnings.length = 0
  const h = plugin()
  const delivered = new Set()
  for (let n = 0; n < 40; n++) {
    for (const kind of kindsOf(await h.pre())) delivered.add(kind)
    h.result('apply_patch', { file: 'a.js' }, 'failed at attempt ' + n, true)
    assert.equal((await h.respond('ok')).reason.kind, 'stop')
  }
  assert.ok([...delivered].some(kind => kind.startsWith('error-')))
  assert.equal(delivered.has('final'), false)
  // The same with an error text that never changes is ended.
  const same = plugin()
  let ended
  for (let n = 0; n < 40 && !ended; n++) {
    await same.pre()
    same.result('apply_patch', { file: 'a.js' }, 'the text to replace was not found', true)
    ended = (await same.respond('ok')).reason.kind === 'error' ? same.step : undefined
  }
  assert.equal(ended, 15)
})

await check('through the plugin: a call that ran for a while is a wait, however often it returns the same', async () => {
  warnings.length = 0
  const h = plugin({ loopStopSlowCallSeconds: 0.03 })
  for (let n = 0; n < 30; n++) {
    await h.pre()
    if (n % 2) await h.timed('pwsh', { command: 'Test-Path done.flag' }, 'False', 0)
    else await h.timed('pwsh', { command: 'Start-Sleep 30' }, '(no output)', 45)
    assert.equal((await h.respond('ok')).reason.kind, 'stop')
  }
  assert.ok(logged('remind').some(entry => entry.kind === 'alternating'))
  assert.equal(logged('remind').some(entry => entry.kind === 'final'), false)
  assert.equal(logged('stop').length, 0)
})

await check('through the plugin: two rules due in one step are both delivered', async () => {
  const h = plugin()
  await h.pre()
  for (let n = 0; n < 4; n++) h.result('apply_patch', { file: 'f' + n }, 'no match in file ' + n, true)
  for (let n = 0; n < 6; n++) h.read(n % 2 ? 'a' : 'b', 'same')
  assert.deepEqual(kindsOf(await h.pre()).sort(), ['alternating', 'error-streak'])
})

await check('the step limit ends the turn the same way, and a message claimed at that step is still passed on', async () => {
  warnings.length = 0
  const h = plugin({ maxStepsPerTurn: 3 })
  for (let n = 0; n < 3; n++) {
    assert.equal((await h.pre()).kind, 'enter')
    assert.equal((await h.respond('ok')).reason.kind, 'stop')
  }
  const steering = userSays('one more thing')
  const decision = await h.pre([steering])
  assert.deepEqual(decision, { kind: 'enter', messages: [steering] })
  const finish = await h.respond('ok')
  assert.deepEqual(finish.reason.failure, { code: 'LOOP_GUARD_STEP_BUDGET', message: 'loop guard: the turn was ended at its limit of 3 steps' })
  assert.equal(await h.failed(finish), undefined)
  assert.deepEqual(logged('stop').map(({ kind, step, limit }) => ({ kind, step, limit })), [{ kind: 'step-budget', step: 4, limit: 3 }])
})

await check('hesitation discarded twice in one step: the first retry is unchanged, the second carries the notice', async () => {
  warnings.length = 0
  const h = plugin()
  await h.pre()
  const first = await h.respond(hesitating)
  assert.equal(first.reason.failure.code, 'LOOP_GUARD_REASONING_LOOP')
  assert.deepEqual(await h.failed(first), { kind: 'retry' })
  assert.equal(h.appended.length, 0, 'a fresh sample first')
  const second = await h.respond(hesitating)
  assert.deepEqual(await h.failed(second), { kind: 'retry' })
  assert.equal(h.appended.length, 1)
  const { type, data, opts } = h.appended[0]
  assert.equal(type, 'user/message')
  assert.deepEqual(opts, { surfaceOp: 'append' })
  assert.equal(data.role, 'user')
  assert.equal(data.source.kind, 'loop-guard')
  assert.equal(data.source.summary, 'loop guard: rethink')
  assert.equal(data.content[0].text, 'Loop guard notice: 2 attempts at the step being retried were discarded because the thinking went round in circles instead of acting. In this retry do one of two things: decide once and act on it, or state in your reply what is blocking you. Do not plan it again from the start.' + LIMITS)
  assert.deepEqual(logged('rethink').map(({ rule, attempt, notice }) => [rule, attempt, notice]),
    [['phrase', 2, undefined], ['phrase', 3, true]])
  const third = await h.respond(hesitating)
  assert.equal(await h.failed(third), undefined, 'the third discard is final, as before')
  assert.equal(h.appended.length, 1)
})

await check('a line going round is retried unchanged both times', async () => {
  warnings.length = 0
  const h = plugin()
  await h.pre()
  for (let attempt = 0; attempt < 2; attempt++) {
    const finish = await h.respond(lineLoop)
    assert.equal(finish.reason.failure.code, 'LOOP_GUARD_REASONING_LOOP')
    assert.deepEqual(await h.failed(finish), { kind: 'retry' })
  }
  assert.equal(h.appended.length, 0)
  assert.deepEqual(logged('rethink').map(entry => entry.rule), ['tight', 'tight'])
})

await check('one of each: the hesitation rule has fired once, so no notice', async () => {
  const h = plugin()
  await h.pre()
  assert.deepEqual(await h.failed(await h.respond(lineLoop)), { kind: 'retry' })
  assert.deepEqual(await h.failed(await h.respond(hesitating)), { kind: 'retry' })
  assert.equal(h.appended.length, 0)
})

await check('more retries allowed: still one notice per step, and it counts the hesitation discards only', async () => {
  const h = plugin({ maxRethinks: 4 })
  await h.pre()
  assert.deepEqual(await h.failed(await h.respond(lineLoop)), { kind: 'retry' })
  assert.deepEqual(await h.failed(await h.respond(hesitating)), { kind: 'retry' })
  assert.equal(h.appended.length, 0)
  assert.deepEqual(await h.failed(await h.respond(hesitating)), { kind: 'retry' })
  assert.equal(h.appended.length, 1)
  assert.match(h.appended[0].data.content[0].text, /^Loop guard notice: 2 attempts at the step being retried/)
  assert.deepEqual(await h.failed(await h.respond(hesitating)), { kind: 'retry' })
  assert.equal(h.appended.length, 1, 'no second notice')
  assert.equal(await h.failed(await h.respond(hesitating)), undefined)
})

await check('maxRethinks 1: the only retry is unchanged, so the notice is never sent', async () => {
  const h = plugin({ maxRethinks: 1 })
  await h.pre()
  assert.deepEqual(await h.failed(await h.respond(hesitating)), { kind: 'retry' })
  assert.equal(await h.failed(await h.respond(hesitating)), undefined)
  assert.equal(h.appended.length, 0)
})

await check('the count is per step: a second hesitation discard in a later step starts with a plain retry', async () => {
  const h = plugin()
  await h.pre()
  assert.deepEqual(await h.failed(await h.respond(hesitating)), { kind: 'retry' })
  await h.pre()
  assert.deepEqual(await h.failed(await h.respond(hesitating)), { kind: 'retry' })
  assert.equal(h.appended.length, 0)
  assert.deepEqual(await h.failed(await h.respond(hesitating)), { kind: 'retry' })
  assert.equal(h.appended.length, 1)
})

await check('rethinkNoticeRules empty: every retry unchanged', async () => {
  const h = plugin({ rethinkNoticeRules: [] })
  await h.pre()
  assert.deepEqual(await h.failed(await h.respond(hesitating)), { kind: 'retry' })
  assert.deepEqual(await h.failed(await h.respond(hesitating)), { kind: 'retry' })
  assert.equal(h.appended.length, 0)
})

await check('a host that refuses the append still gets the retry, and the refusal is logged', async () => {
  warnings.length = 0
  const h = plugin()
  h.agent.session.append = () => { throw new Error('append reentered') }
  await h.pre()
  assert.deepEqual(await h.failed(await h.respond(hesitating)), { kind: 'retry' })
  assert.deepEqual(await h.failed(await h.respond(hesitating)), { kind: 'retry' })
  assert.equal(logged('rethink-notice-failed').length, 1)
  assert.equal(logged('rethink').at(-1).notice, undefined)
})

await check('a discard in another session does not lend its rule', async () => {
  warnings.length = 0
  const h = plugin()
  await h.pre()
  // Session B is discarded for hesitation, session A's own response stalled: twice, interleaved.
  const stalled = { reason: { failure: { code: 'LOOP_GUARD_STALLED', message: 'm' } } }
  for (let n = 0; n < 2; n++) {
    assert.equal((await h.respond(hesitating, 'session-B')).reason.failure.code, 'LOOP_GUARD_REASONING_LOOP')
    assert.deepEqual(await h.failed(stalled), { kind: 'retry' })
  }
  assert.deepEqual(logged('discard').map(entry => [entry.session, entry.rule]), [['session-B', 'phrase'], ['session-B', 'phrase']])
  assert.deepEqual(logged('rethink').map(entry => entry.rule), [undefined, undefined])
  assert.equal(h.appended.length, 0)
})

// ---- the length limit on kept thinking, with a stand-in for the host's record append ----

/** A session whose surface holds the given assistant messages (seq 1, 2, ...). */
function surface(messages, turn = 1) {
  const events = new Map(messages.map((message, index) => [index + 1, { type: 'assistant/message', data: { turn, message } }]))
  return { id: 'session-esc', surface: { nodes: [...events.keys()] }, eventAt: seq => events.get(seq), deriveEventMessage: event => event.data.message, append: () => ({ seq: 0 }) }
}
const thinking = chars => ({ type: 'reasoning', text: 'y'.repeat(chars) })
const assistant = (...content) => ({ id: 'm' + Math.random(), role: 'assistant', content, source: { provider: 'p', model: 'm' } })
const call = { type: 'tool-call', id: 'c1', name: 'read', arguments: { path: 'a' } }

await check('thinking over the limit: dropped and the model is told; a response that is only thinking is left alone and the model is told that', async () => {
  warnings.length = 0
  const records = []
  testHooks.appendRecord = (session, type, data) => records.push({ type, data })
  try {
    const h = plugin({ dropReasoningOverChars: 100 })
    const says = async messages => {
      h.agent.session = surface(messages)
      const decision = await h.pre()
      return decision.messages.map(message => message.content[0].text)
    }
    // Step 1: nothing yet.
    assert.deepEqual(await says([]), [])
    // Step 2: the previous response thought for 500 characters and made a call.
    assert.deepEqual(await says([assistant(thinking(500), call)]),
      ['Loop guard notice: your previous thinking ran very long and is no longer in the context. Do not start that thinking over: decide briefly and act. If a requirement cannot be met as written, take the closest workable approach and say so in your reply.' + LIMITS])
    assert.deepEqual(records, [{ type: 'plugin:dsh-agent-loop-guard/trim', data: { targets: [{ seq: 1, op: 'drop-reasoning' }] } }])
    // Step 3: the next response was nothing but thinking (cut by the output limit). Nothing is recorded for it.
    assert.deepEqual(await says([assistant(call), assistant(thinking(900))]),
      ['Loop guard notice: your previous response was thinking only and ran very long (2 steps in a row), with no reply and no tool call. Do not start that thinking over: decide briefly and act. If a requirement cannot be met as written, take the closest workable approach and say so in your reply.' + LIMITS])
    assert.equal(records.length, 1)
    // Step 4: a short response. Step 5: long again, counted from one.
    assert.deepEqual(await says([assistant(call), assistant(thinking(900)), assistant(thinking(50), call)]), [])
    const history = [assistant(call), assistant(thinking(900)), assistant(thinking(50), call), assistant(thinking(300), call)]
    const again = await says(history)
    assert.equal(again.length, 1)
    assert.equal(again[0].includes('in a row'), false)
    // Step 6: long once more, and dropped once more: the second in a row.
    assert.deepEqual(await says([...history.slice(0, 3), assistant(call), assistant(thinking(400), call)]),
      ['Loop guard notice: your previous thinking ran very long (2 steps in a row) and is no longer in the context. Do not start that thinking over: decide briefly and act. If a requirement cannot be met as written, take the closest workable approach and say so in your reply.' + LIMITS])
    assert.deepEqual(logged('remind').map(({ kind, run, dropped }) => [kind, run, dropped]), [['long-thinking', 1, true], ['long-thinking', 2, false], ['long-thinking', 1, true], ['long-thinking', 2, true]])
    assert.deepEqual(logged('trim-step').map(({ reasoning, tooLong }) => [reasoning, tooLong]), [[1, true], [1, true], [1, true]])
  } finally { testHooks.appendRecord = undefined }
})

await check('a setting removed in 0.6.2 is ignored: earlier thinking under the limit stays, and the log says so', async () => {
  const records = []
  testHooks.appendRecord = (session, type, data) => records.push(data)
  try {
    const h = plugin({ trimReasoningEveryStep: true, keepRecentReasoning: 1, reasoningNote: 'note', dropReasoningOverChars: 40000 })
    h.agent.session = surface([assistant(thinking(500), call), assistant(thinking(900), call)])
    assert.deepEqual((await h.pre()).messages, [], 'no note is added')
    assert.deepEqual(records, [], 'nothing is dropped')
    assert.deepEqual(logged('setting-ignored').map(entry => entry.settings), [['trimReasoningEveryStep', 'keepRecentReasoning', 'reasoningNote']])
  } finally { testHooks.appendRecord = undefined }
})

// ---- the host reloads the plugin in the middle of a turn (a save on the settings page) ----

/** What the host does when this plugin's config changes: the old instance's hooks go, a new instance starts. */
function reload(h, options = {}) {
  h.ctx.listeners.clear()
  apply(h.ctx, { traceFile: null, logFile: null, dropReasoningOverChars: 0, ...options })
}

await check('a reload in the middle of a loop loses nothing: the same reminders, warning and end, at the same steps', async () => {
  for (const reloadBefore of [3, 5, 8, 10, 11]) {
    warnings.length = 0
    const h = plugin()
    const delivered = []
    let endedAt
    for (let n = 0; n < 30 && endedAt === undefined; n++) {
      if (h.step + 1 === reloadBefore) reload(h)
      const decision = await roundStep(h)
      for (const kind of kindsOf(decision)) delivered.push([h.step, kind])
      if ((await h.respond('thinking about the next call')).reason.kind === 'error') endedAt = h.step
    }
    assert.deepEqual(delivered, [[4, 'cycle'], [7, 'cycle'], [10, 'final']], 'reload before step ' + reloadBefore)
    assert.equal(endedAt, 12, 'reload before step ' + reloadBefore)
  }
})

await check('a reload between two discards of one step keeps the count: the second retry still carries the notice, the third ends the step', async () => {
  const h = plugin()
  await h.pre([userSays('go')])
  assert.deepEqual(await h.failed(await h.respond(hesitating)), { kind: 'retry' })
  reload(h)
  assert.equal(h.appended.length, 0, 'the first retry is unchanged')
  assert.deepEqual(await h.failed(await h.respond(hesitating)), { kind: 'retry' })
  assert.equal(h.appended.length, 1)
  assert.ok(h.appended[0].data.content[0].text.startsWith('Loop guard notice: 2 attempts'))
  reload(h)
  assert.equal(await h.failed(await h.respond(hesitating)), undefined, 'the limit of two retries holds across reloads')
})

await check('a reload applies the new settings from the next step on', async () => {
  const h = plugin()
  await roundStep(h)
  await h.respond('thinking')
  reload(h, { maxStepsPerTurn: 2 })
  await roundStep(h)
  assert.equal((await h.respond('thinking')).reason.kind, 'stop', 'step 2 is within the new limit')
  await roundStep(h)
  const finish = await h.respond('thinking')
  assert.equal(finish.reason.failure?.code, 'LOOP_GUARD_STEP_BUDGET', 'step 3 is past it, counted from the start of the turn')
})

await check('switching the guard off in the middle of an ended turn leaves nothing behind for a later switch-on', async () => {
  const h = plugin()
  const { finish } = await untilEnded(h)
  assert.equal(finish.reason.failure.code, 'LOOP_GUARD_LOOP_IGNORED')
  reload(h, { enabled: false })
  assert.equal(h.ctx.listeners.size, 0, 'switched off: no hooks')
  reload(h)
  assert.equal((await h.respond('fine')).reason.kind, 'stop', 'the request of the same session is no longer failed')
})

await check('switching the guard off and on again within one turn starts empty: an earlier last warning does not end the turn', async () => {
  warnings.length = 0
  const h = plugin()
  const delivered = []
  while (!delivered.includes('final')) {
    delivered.push(...kindsOf(await roundStep(h)))
    assert.equal((await h.respond('thinking about the next call')).reason.kind, 'stop')
  }
  reload(h, { enabled: false })
  reload(h)
  // Without the reset the turn would be ended two steps after the switch-on.
  for (let n = 0; n < 3; n++) {
    const decision = await roundStep(h)
    assert.ok(!kindsOf(decision).includes('final'), 'no last warning straight after the switch-on')
    assert.equal((await h.respond('thinking about the next call')).reason.kind, 'stop', 'step ' + h.step + ' is not ended')
  }
})

console.log(`\n${passed} checks passed${process.exitCode ? ', some FAILED' : ''}`)
