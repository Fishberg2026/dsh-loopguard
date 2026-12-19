// The guard's behaviours checked through the real DSH loop (headless profile) against a
// scripted model, by looking at what each request actually carried and how each turn ended:
//
//   rethink         thinking that goes round in circles is discarded twice in one step; the first
//                   retry is the same request again, the second carries the guard's notice
//   long-thinking   60,000 characters of thinking before a tool call: the next request no longer
//                   carries them and the model is told (control: with the limit off it carries them)
//   only-reasoning  a response cut by the output limit that is nothing but thinking: the model is
//                   told (control: with the limit off it is not)
//   loop            the model reads the same three files for ever: two reminders, a last warning,
//                   then the turn is ended with an error that states the reason
//   loop-new        the same, but in the last step before the end the model also reads a new file
//                   (after a repeated one): the turn is not ended
//   news            the same loop, but a background job finishes just before the turn would be
//                   ended: its notice reaches the model and the turn goes on
//   wait-jobs       two quiet background jobs polled in turn with job_output: never warned or ended
//   wait-sleep      sleeping 3 s and checking for a flag file in turn: never warned or ended
//   spin            the same, with a command that returns at once in place of the sleep: warned and ended
//   budget          the step limit ends a turn the same way as the loop does
//   retry-always    the loop again, on a provider set to retry every failure without limit: the turn
//                   is ended by cancelling it instead of being retried for ever
//
//   node test/live/guard-cases.mjs [case ...]        (no model server or GPU needed, about three minutes)
//
// Uses a private DSH home under the temp folder with a copy of the plugin, so neither the user's
// sessions nor the installed plugin are touched. Every background command the scripted model
// starts ends by itself within 20 seconds. Exit code 1 when a check fails.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

const here = import.meta.dirname
const plugin = path.resolve(here, '..', '..')
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-guard-cases-'))
const home = path.join(root, 'dsh-home')
const dsh = path.join(process.env.LOCALAPPDATA, 'Programs', 'DeepSeek Harness', 'resources', 'runtime', 'cli', 'bin', 'dsh.cmd')
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

// ---- a private profile with a copy of the plugin ----------------------------
// The stock `headless` profile, for a machine where DSH has not created one yet.
const STOCK_PROFILE = {
  'cordis.yml': '[]\n',
  'cordis.patch.yml': '[]\n',
  'package.json': JSON.stringify({ name: 'dsh-profile-headless', private: true, dependencies: {}, dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-headless'] } } }, null, 2) + '\n',
  'pnpm-workspace.yaml': 'packages:\n  - .\n\nnodeLinker: hoisted\nautoInstallPeers: false\n',
}
const profile = path.join(home, 'profiles', 'headless')
fs.mkdirSync(path.join(profile, 'node_modules', '@local'), { recursive: true })
const source = path.join(process.env.USERPROFILE, '.dsh', 'profiles', 'headless')
for (const [file, text] of Object.entries(STOCK_PROFILE)) {
  if (fs.existsSync(path.join(source, file))) fs.copyFileSync(path.join(source, file), path.join(profile, file))
  else fs.writeFileSync(path.join(profile, file), text)
}
const snapshot = path.join(root, 'plugin-snapshot')
fs.mkdirSync(path.join(snapshot, 'lib'), { recursive: true })
for (const file of ['index.js', 'client.js', 'package.json', 'cordis.patch.yml']) fs.copyFileSync(path.join(plugin, file), path.join(snapshot, file))
fs.cpSync(path.join(plugin, 'locale'), path.join(snapshot, 'locale'), { recursive: true })
for (const file of fs.readdirSync(path.join(plugin, 'lib'))) fs.copyFileSync(path.join(plugin, 'lib', file), path.join(snapshot, 'lib', file))
fs.symlinkSync(snapshot, path.join(profile, 'node_modules', '@local', 'dsh-agent-loop-guard'), 'junction')

// ---- the scripted model ------------------------------------------------------

/** Non-repeating filler, so no repetition rule mistakes it for a loop. */
function thought(label, chars) {
  let text = ''
  for (let i = 0; text.length < chars; i++) text += `${label} step ${i}: weighing option ${(i * 7919) % 1009} against ${(i * 104729) % 997}. `
  return text.slice(0, chars)
}
const HESITATION = 'Let me check the rule again. Let me read it once more. Let me decide. Let me go. '.repeat(60)

const textOf = content => typeof content === 'string' ? content : Array.isArray(content) ? content.map(part => part?.text ?? '').join('') : ''
const reasoningOf = message => textOf(message.reasoning_content) + textOf(message.reasoning) + textOf(message.thinking)

/**
 * The running case's script: (request number, the request's messages, a scratch object) => the
 * response { think?, calls?: [name, args][], answer?, cut?: true }.
 */
let script = () => ({ answer: 'ok' })
let scratch = {}
/** Every agent request of the running case: its messages as received. */
let requests = []

const server = http.createServer(async (req, res) => {
  if (req.method === 'GET') { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"object":"list","data":[{"id":"mock"}]}'); return }
  let raw = ''
  for await (const part of req) raw += part
  const body = JSON.parse(raw)
  let open = true
  res.on('close', () => { open = false })
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const sse = (delta, finish = null, usage) => open && res.write(`data: ${JSON.stringify({
    id: 'chatcmpl-mock', object: 'chat.completion.chunk', created: 0, model: 'mock',
    choices: [{ index: 0, delta, finish_reason: finish }], ...(usage ? { usage } : {}),
  })}\n\n`)
  const end = () => { if (open) { res.write('data: [DONE]\n\n'); res.end() } }
  if ((body.tools ?? []).length === 0) { sse({ role: 'assistant', content: 'Mock title' }); sse({}, 'stop'); end(); return }
  requests.push(body.messages ?? [])
  const n = requests.length
  const usage = { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 }
  const move = await script(n, body.messages ?? [], scratch)
  sse({ role: 'assistant', content: '' })
  const thinking = move.think ?? thought(`round-${n}`, 200)
  for (const piece of thinking.match(/.{1,40}/gs)) { if (!open) break; sse({ reasoning_content: piece }); if (thinking.length < 5000) await sleep(1) }
  if (move.cut) sse({}, 'length', usage)
  else if (move.calls) {
    move.calls.forEach(([name, args], index) => {
      sse({ tool_calls: [{ index, id: `call_${n}_${index}`, type: 'function', function: { name, arguments: '' } }] })
      sse({ tool_calls: [{ index, function: { arguments: JSON.stringify(args) } }] })
    })
    sse({}, 'tool_calls', usage)
  } else { sse({ content: move.answer ?? 'ok' }); sse({}, 'stop', usage) }
  await sleep(5)
  end()
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const port = server.address().port

// ---- one case through DSH ----------------------------------------------------

function overlay(name, config, provider = []) {
  const file = path.join(root, `${name}.yml`)
  fs.writeFileSync(file, [
    '- id: agent-default-model', "  name: '@deepseek-ai/dsh-agent-default-model'", '  config:', '    provider: mock-local', '    model: mock',
    '- id: llm-pi-ai', "  name: '@deepseek-ai/dsh-llm-pi-ai'", '  config:', '    providers:', '      mock-local:',
    '        apiKeyEnv: MOCK_LOCAL_API_KEY', '        api: openai-completions', `        baseURL: http://127.0.0.1:${port}/v1`,
    ...provider.map(line => '        ' + line),
    '        models:', '          - id: mock', '            name: mock', '            contextWindow: 131072', '            maxTokens: 32768', '            input:', '              - text',
    '- insert:', '    - id: agent-loop-guard', "      name: '@local/dsh-agent-loop-guard'", '      config:',
    ...config.map(line => '        ' + line),
    '        traceFile: null',
    `        logFile: ${path.join(root, `${name}.log`).replaceAll('\\', '/')}`, '',
  ].join('\n'))
  return file
}

async function runCase(name, config, handler, { provider = [], limitMs = 180_000 } = {}) {
  script = handler
  scratch = {}
  requests = []
  const work = path.join(root, 'work-' + name)
  fs.mkdirSync(work, { recursive: true })
  for (const file of ['a.txt', 'b.txt', 'c.txt', 'd.txt']) fs.writeFileSync(path.join(work, file), `contents of ${file}\n`)
  const patch = overlay(name, config, provider)
  const events = []
  const began = Date.now()
  const child = spawn('cmd.exe', ['/d', '/s', '/c', `""${dsh}" headless --patch "${patch}" --approval-policy never --json -"`], {
    cwd: work, windowsVerbatimArguments: true, env: { ...process.env, DSH_HOME: home, MOCK_LOCAL_API_KEY: 'local' }, stdio: ['pipe', 'pipe', 'pipe'],
  })
  child.stdin.end('Do the task.')
  let buffer = ''
  child.stdout.on('data', data => {
    buffer += data
    let index
    while ((index = buffer.indexOf('\n')) >= 0) { try { events.push(JSON.parse(buffer.slice(0, index))) } catch { /* not JSON */ } buffer = buffer.slice(index + 1) }
  })
  let stderr = ''
  child.stderr.on('data', data => { stderr = (stderr + data).slice(-2000) })
  let killed = false
  const timer = setTimeout(() => { killed = true; spawn('taskkill', ['/pid', String(child.pid), '/t', '/f']) }, limitMs)
  await new Promise(resolve => child.on('close', resolve))
  clearTimeout(timer)
  let log = []
  try { log = fs.readFileSync(path.join(root, `${name}.log`), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)) } catch { /* no guard log */ }
  log = log.filter(entry => entry.event !== 'loaded')
  return {
    requests, final: events.findLast(event => event.type === 'final'), log, stderr, killed, seconds: (Date.now() - began) / 1000,
    reminds: log.filter(entry => entry.event === 'remind').map(entry => entry.kind),
    stops: log.filter(entry => entry.event === 'stop'),
  }
}

let failed = 0
function expect(label, ok, detail) {
  console.log((ok ? 'ok    ' : 'FAIL  ') + label + (ok || detail === undefined ? '' : '\n        ' + (typeof detail === 'string' ? detail : JSON.stringify(detail))))
  if (!ok) failed++
}
const userTexts = messages => messages.filter(message => message.role === 'user').map(message => textOf(message.content))
const guardNotes = messages => userTexts(messages).filter(text => text.startsWith('Loop guard notice:'))
const toolTexts = messages => messages.filter(message => message.role === 'tool').map(message => textOf(message.content))
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const size = messages => JSON.stringify(messages ?? []).length
const warned = messages => guardNotes(messages).some(text => text.includes('the reminders changed nothing'))
const READ3 = { calls: ['a.txt', 'b.txt', 'c.txt'].map(file => ['read', { file_path: file }]) }
const plain = ['dropReasoningOverChars: 0']
/** How the turn ended, as the headless host reports it. */
const ending = run => run.killed ? 'killed at the time limit' : run.final?.reason?.kind + (run.final?.reason?.kind === 'error' ? ' ' + (run.final.reason.error?.code ?? run.final.reason.code ?? JSON.stringify(run.final.reason)) : '')

const CASES = {
  async rethink() {
    const run = await runCase('rethink', plain, n => n <= 2 ? { think: HESITATION, answer: 'never sent' } : { think: thought('decided', 300), answer: 'Acting on the decision: done.' })
    const [first, second, third] = run.requests
    expect('three requests for the one step', run.requests.length === 3, run.requests.length)
    expect('both responses were discarded by the hesitation rule', same(run.log.filter(e => e.event === 'discard').map(e => e.rule), ['phrase', 'phrase']), run.log)
    expect('the first retry is the same request again', same(first, second))
    const added = third?.slice(first.length) ?? []
    expect('the second retry adds exactly one message, at the end', third && same(third.slice(0, first.length), first) && added.length === 1, added)
    const text = textOf(added[0]?.content)
    expect('it is the notice with both ways out', added[0]?.role === 'user' && text.startsWith('Loop guard notice: 2 attempts at the step being retried were discarded') &&
      text.includes('decide once and act on it, or state in your reply what is blocking you'), text)
    expect('the guard logged the notice', same(run.log.filter(e => e.event === 'rethink').map(e => [e.attempt, e.notice ?? false]), [[2, false], [3, true]]), run.log)
    expect('the turn completed with the third response', ending(run) === 'completed' && /Acting on the decision/.test(run.final?.text ?? ''), run.final ?? run.stderr)
  },
  async 'long-thinking'() {
    const handler = n => n === 1 ? { think: thought('long', 60000), calls: [['read', { file_path: 'a.txt' }]] } : { answer: 'Read it.' }
    const control = await runCase('long-thinking-control', plain, handler)
    const run = await runCase('long-thinking', ['dropReasoningOverChars: 40000'], handler)
    expect('control (no limit): the second request carries the 60,000 characters again', size(control.requests[1]) > size(control.requests[0]) + 60000, [size(control.requests[0]), size(control.requests[1])])
    expect('control: no notice', guardNotes(control.requests[1] ?? []).length === 0, guardNotes(control.requests[1] ?? []))
    expect('with the limit: the second request does not carry them', size(run.requests[1]) < size(run.requests[0]) + 5000, [size(run.requests[0]), size(run.requests[1])])
    expect('the tool call and its result are still there', (run.requests[1] ?? []).some(m => m.role === 'assistant' && m.tool_calls?.length === 1) && toolTexts(run.requests[1] ?? []).some(text => text.includes('contents of a.txt')))
    const notes = guardNotes(run.requests[1] ?? [])
    expect('the model is told its thinking is gone and to decide briefly', notes.length === 1 && notes[0].includes('your previous thinking ran very long and is no longer in the context. Do not start that thinking over: decide briefly and act.'), notes)
    const trim = run.log.find(e => e.event === 'trim-step')
    expect('the guard logged the drop', trim?.reasoning === 1 && trim?.tooLong === true && trim?.savedChars === 60000, run.log)
    expect('both turns completed', ending(run) === 'completed' && ending(control) === 'completed', [ending(run), ending(control)])
  },
  async 'only-reasoning'() {
    const handler = n => n === 1 ? { think: thought('long', 60000), cut: true } : { think: thought('short', 300), answer: 'Finished from the evidence at hand.' }
    const control = await runCase('only-reasoning-control', plain, handler)
    const run = await runCase('only-reasoning', ['dropReasoningOverChars: 40000'], handler)
    expect('two requests each', run.requests.length === 2 && control.requests.length === 2, [run.requests.length, control.requests.length])
    // Observed, not the guard's doing: on this (OpenAI-compatible) route the host leaves a response without text or tool call out of later requests.
    expect('control: the host does not send the thinking-only response again', size(control.requests[1]) < size(control.requests[0]) + 5000, [size(control.requests[0]), size(control.requests[1])])
    expect('control: no guard notice about the thinking', guardNotes(control.requests[1] ?? []).every(text => !text.includes('ran very long')), guardNotes(control.requests[1] ?? []))
    const notes = guardNotes(run.requests[1] ?? []).filter(text => text.includes('ran very long'))
    expect('with the limit: the model is told what happened and to decide briefly', notes.length === 1 && notes[0].includes('your previous response was thinking only and ran very long, with no reply and no tool call. Do not start that thinking over: decide briefly and act.'), guardNotes(run.requests[1] ?? []))
    expect('nothing was recorded against that response', run.log.every(e => e.event !== 'trim-step') && same(run.log.filter(e => e.event === 'remind').map(e => [e.kind, e.dropped]), [['long-thinking', false]]), run.log)
    // The host keeps 'max-tokens' as the turn's outcome once any step was cut; the answer is the second response.
    expect('the turn ended with the answer of the second response', ['completed', 'max-tokens'].includes(run.final?.reason?.kind) && /Finished from the evidence/.test(run.final?.text ?? ''), run.final ?? run.stderr)
  },
  async loop() {
    const run = await runCase('loop', plain, () => READ3)
    expect('two reminders, then the last warning', same(run.reminds, ['cycle', 'cycle', 'final']), run.log)
    const at = run.requests.findIndex(warned)
    expect('the warning reached the model', at >= 0, run.requests.length)
    expect('the model got two more responses after the warning, then no further request', at >= 0 && run.requests.length === at + 2, { warnedAtRequest: at + 1, requests: run.requests.length })
    expect('the guard ended the turn and logged why', run.stops.length === 1 && run.stops[0].kind === 'loop-ignored' && run.stops[0].reminders === 3 && run.stops[0].steps === 10, run.stops)
    expect('the turn ended as a failure that states the reason', ending(run) === 'error LOOP_GUARD_LOOP_IGNORED' && /every call of the last 10 steps repeated an earlier call/.test(JSON.stringify(run.final)), run.final ?? run.stderr)
  },
  async 'loop-new'() {
    const run = await runCase('loop-new', plain, (n, messages, s) => {
      if (s.at === undefined && warned(messages)) s.at = n
      if (s.at === undefined || n === s.at) return READ3
      // the second step after the warning: a repeated read first, then a file never read before
      if (n === s.at + 1) return { calls: [['read', { file_path: 'a.txt' }], ['read', { file_path: 'd.txt' }]] }
      return { answer: 'The answer was in d.txt.' }
    })
    expect('the last warning was given', run.reminds.includes('final'), run.reminds)
    expect('the turn was not ended', run.stops.length === 0, run.stops)
    expect('it completed with the answer', ending(run) === 'completed' && /d\.txt/.test(run.final?.text ?? ''), run.final ?? run.stderr)
  },
  async news() {
    const run = await runCase('news', plain, async (n, messages, s) => {
      if (n === 1) { s.started = Date.now(); return { calls: [['pwsh', { description: 'Start the build', command: 'Start-Sleep -Seconds 8; Write-Output BUILD-DONE', run_in_background: true }]] } }
      if (s.at === undefined && warned(messages)) s.at = n
      s.news ||= userTexts(messages).some(text => !text.startsWith('Loop guard') && /BUILD-DONE|background job/i.test(text))
      // The response that leads into the step where the turn would be ended is held until the job has finished.
      if (s.at !== undefined && n === s.at + 1) { const wait = s.started + 14000 - Date.now(); if (wait > 0) await sleep(wait) }
      if (s.at !== undefined && n >= s.at + 2) return { answer: s.news ? 'Saw the job notice.' : 'No job notice seen.' }
      return READ3
    })
    expect('the last warning was given', run.reminds.includes('final'), run.reminds)
    expect('the turn was not ended', run.stops.length === 0, run.stops)
    expect("the job's notice reached the model", /Saw the job notice/.test(run.final?.text ?? ''), run.final ?? run.stderr)
    expect('the turn completed', ending(run) === 'completed', ending(run))
  },
  async 'wait-jobs'() {
    const run = await runCase('wait-jobs', plain, (n, messages, s) => {
      if (n === 1) return { calls: [['pwsh', { description: 'Start job one', command: 'Start-Sleep -Seconds 18', run_in_background: true }], ['pwsh', { description: 'Start job two', command: 'Start-Sleep -Seconds 19', run_in_background: true }]] }
      s.jobs ??= [...toolTexts(messages).join('\n').matchAll(/started background job (\S+)/g)].map(match => match[1])
      if (s.jobs.length < 2) return { answer: 'could not start the jobs: ' + JSON.stringify(toolTexts(messages).slice(0, 2)) }
      if (n > 26) return { answer: 'Still waiting: ' + new Set(toolTexts(messages).slice(2)).size + ' different results.' }
      return { calls: [['job_output', { job_id: s.jobs[n % 2], wait: true, timeout_ms: 300 }]] }
    })
    expect('25 polls of two quiet jobs were made', run.requests.length === 27, run.final?.text ?? run.stderr)
    expect('every poll returned the same', /Still waiting: 1 different results/.test(run.final?.text ?? ''), run.final?.text)
    expect('reminders went out, but no last warning', run.reminds.length >= 3 && !run.reminds.includes('final'), run.reminds)
    expect('the turn was not ended', run.stops.length === 0 && ending(run) === 'completed', [run.stops, ending(run)])
  },
  async 'wait-sleep'() {
    const run = await runCase('wait-sleep', plain, n => n > 22 ? { answer: 'still waiting' }
      : { calls: [n % 2 ? ['pwsh', { description: 'Wait', command: 'Start-Sleep -Seconds 3' }] : ['pwsh', { description: 'Check the flag', command: 'Test-Path done.flag' }]] })
    expect('reminders went out, but no last warning', run.reminds.length >= 3 && !run.reminds.includes('final'), run.reminds)
    expect('the turn was not ended', run.stops.length === 0 && ending(run) === 'completed', [run.stops, ending(run)])
  },
  async spin() {
    const run = await runCase('spin', plain, n => n > 40 ? { answer: 'still waiting' }
      : { calls: [n % 2 ? ['pwsh', { description: 'Look again', command: 'Get-Date -Format yyyy' }] : ['pwsh', { description: 'Check the flag', command: 'Test-Path done.flag' }]] })
    expect('the last warning was given after three times three rounds', run.reminds.at(-1) === 'final' && run.reminds.length === 7, run.reminds)
    expect('the turn was ended two steps later', run.stops.length === 1 && run.stops[0].kind === 'loop-ignored' && run.stops[0].step === 21, run.stops)
    expect('as a failure that states the reason', ending(run) === 'error LOOP_GUARD_LOOP_IGNORED', run.final ?? run.stderr)
  },
  async 'retry-always'() {
    // A provider that retries every failure, with no limit. Without the guard's cancel the turn
    // would never end: the request would be asked for, and failed by the guard, for ever.
    const run = await runCase('retry-always', plain, () => READ3, { provider: ['retryPolicy:', '  mode: always', '  backoff:', '    initialDelayMs: 200', '    maxDelayMs: 400'], limitMs: 60_000 })
    expect('the guard decided to end the turn', run.stops.length === 1 && run.stops[0].kind === 'loop-ignored', run.stops)
    expect('it cancelled the turn rather than leave it to the retries', same(run.log.filter(e => e.event === 'stop-cancel').map(e => [e.where, e.code]), [['retry-policy', 'LOOP_GUARD_LOOP_IGNORED']]), run.log.filter(e => e.event === 'stop-cancel'))
    expect('the turn ended by itself, well inside the time limit', !run.killed && run.seconds < 40, { killed: run.killed, seconds: run.seconds })
    expect('as aborted by a hook, with the reason in the cause', run.final?.reason?.kind === 'aborted' && /LOOP_GUARD_LOOP_IGNORED: loop guard: the turn was ended/.test(JSON.stringify(run.final)), run.final ?? run.stderr)
    const at = run.requests.findIndex(warned)
    expect('no model request after the two steps that followed the warning', at >= 0 && run.requests.length === at + 2, { warnedAtRequest: at + 1, requests: run.requests.length })
  },
  async budget() {
    const run = await runCase('budget', [...plain, 'maxStepsPerTurn: 3'], n => ({ calls: [['read', { file_path: ['a.txt', 'b.txt', 'c.txt', 'd.txt'][n % 4] }]] }))
    expect('three requests, none for the fourth step', run.requests.length === 3, run.requests.length)
    expect('the guard logged the limit', run.stops.length === 1 && run.stops[0].kind === 'step-budget' && run.stops[0].step === 4 && run.stops[0].limit === 3, run.stops)
    expect('the turn ended as a failure that states the reason', ending(run) === 'error LOOP_GUARD_STEP_BUDGET' && /limit of 3 steps/.test(JSON.stringify(run.final)), run.final ?? run.stderr)
  },
}

const wanted = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(CASES)
try {
  for (const name of wanted) {
    console.log(`\n== ${name}`)
    await CASES[name]()
  }
} finally {
  server.close()
  if (failed === 0) { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) } catch { /* left in the temp folder */ } }
  else console.log(`\nkept for inspection: ${root}`)
}
console.log(failed ? `\n${failed} checks FAILED` : '\nall checks passed')
process.exitCode = failed ? 1 : 0
