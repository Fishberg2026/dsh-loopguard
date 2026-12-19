// Benchmark of how the guard handles the model's earlier thinking, on multi-step tasks run through
// the real DSH agent loop (headless profile). Tasks come from gen_suite.py (or the older
// gen_tasks.py / gen_trail.py) and have exact answer keys; grade.py scores each run; analyze.py
// makes the tables.
//
//   node bench/longtask_bench.mjs --set <set-dir> --base <model overlay.yml> --tag <name>
//        [--arms off,step,keep1note,big] [--repeats 3] [--workers 4] [--tasks "ledger_*,missing_1"]
//        [--timeout-min 20] [--records <dir>] [--root <dir>] [--plugin <dir>] [--account] [--key-cred <name>]
//
// Arms (ALL_ARMS below gives each arm's plugin settings):
//   off        every response's thinking stays in context (what DSH does without the plugin's trimming)
//   step       all earlier thinking is dropped before each step
//   keep1note  as step, but the newest thinking is kept, and the model is told so once per turn
//   big        as off, but a thinking block over 40,000 characters is dropped, with a notice
//   stepnoesc  as step, with reminders left as advice (the guard never ends the turn)
//   none       the plugin switched off: no watchdog, no reminders, no trimming
// Everything else in the plugin is at its defaults in every arm.
//
// Each run gets a work folder of its own under the temp folder (a copy of the task's files, removed
// after grading) and a time limit; nothing a tested agent starts outlives its run (agent_guard.mjs).
// The plugin is copied once per tag, so editing it during a benchmark does not change what is tested.
// Records: <records>/runs/<arm>/<task>__s<n>.json (default bench/results/<tag>/), with
// a manifest of what was run and the guard's logs. Resumable: a run whose record exists is skipped.
// --account copies the DSH account sign-in into the benchmark's own DSH home (official route).
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { pathToFileURL } from 'node:url'

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, value, index, all) => {
  if (value.startsWith('--')) acc.push([value.slice(2), all[index + 1]?.startsWith('--') || all[index + 1] === undefined ? 'true' : all[index + 1]])
  return acc
}, []))
const set = path.resolve(args.set)
const base = path.resolve(args.base)
const tag = args.tag
const repeats = Number(args.repeats ?? 3)
const workers = Number(args.workers ?? 4)
const timeoutMs = Number(args['timeout-min'] ?? 20) * 60_000
const scriptLimitSec = 120
// Mandatory for agent benchmarks: nothing a tested agent starts may outlive its time limit or its
// run. agent_guard.mjs next to this script does that (--bench <dir> uses <dir>/scripts/agent_guard.mjs).
const { watchTree, shutdownGuard } = await import(pathToFileURL(args.bench ? path.join(args.bench, 'scripts', 'agent_guard.mjs') : path.join(import.meta.dirname, 'agent_guard.mjs')).href)

// Under the user's temp folder: the DSH sandbox cannot grant itself access everywhere (for
// example on other drives or under Documents).
const root = path.resolve(args.root ?? path.join(process.env.LOCALAPPDATA, 'Temp', 'dsh-longtask'), tag)
const home = path.join(root, 'dsh-home')
const dsh = path.join(process.env.LOCALAPPDATA, 'Programs', 'DeepSeek Harness', 'resources', 'runtime', 'cli', 'bin', 'dsh.cmd')
const NOTE_KEEP = 'Only your most recent thinking is kept between steps; older thinking is removed. At the start of each thinking, first restate every intermediate result you still need (running totals, items collected so far, what remains to do), then continue.'
const NOTE_TEXT = 'Your thinking is not kept between steps. Before each tool call, write in your visible reply every intermediate result you will need later (running totals, items collected so far, what remains to do).'
const NOTE_STATE = 'Only your two most recent thinkings are kept between steps; older thinking is removed, while your visible replies are always kept. So before every tool call, write one line in your visible reply with the state you will need later (for example running totals, what you just found, and what you will do next).'
// Config lines per arm; --arms picks which to run (default off,step).
// Every setting an arm depends on is written out: the plugin's defaults changed after the 2026-12-18
// study (trimReasoningEveryStep false, dropReasoningOverChars 40000), and an arm must not change with them.
// At the time of that study dropReasoningOverChars defaulted to 0, so the arms below are what was run.
const ALL_ARMS = {
  off: ['trimReasoningEveryStep: false', 'dropReasoningOverChars: 0'],
  step: ['trimReasoningEveryStep: true', 'dropReasoningOverChars: 0'],
  keep1: ['trimReasoningEveryStep: true', 'keepRecentReasoning: 1', 'dropReasoningOverChars: 0'],
  keep1note: ['trimReasoningEveryStep: true', 'keepRecentReasoning: 1', `reasoningNote: '${NOTE_KEEP}'`, 'dropReasoningOverChars: 0'],
  keep1ne: ['trimReasoningEveryStep: true', 'keepRecentReasoning: 1', `reasoningNote: '${NOTE_KEEP}'`, 'dropReasoningOverChars: 0'],   // after keepRecentReasoning began skipping responses without reasoning
  keep2text: ['trimReasoningEveryStep: true', 'keepRecentReasoning: 2', `reasoningNote: '${NOTE_STATE}'`, 'dropReasoningOverChars: 0'],
  // keep all reasoning except blocks over 40,000 characters (thinking that ran to the server's limit)
  big: ['trimReasoningEveryStep: false', 'dropReasoningOverChars: 40000'],
  stepnote: ['trimReasoningEveryStep: true', `reasoningNote: '${NOTE_TEXT}'`, 'dropReasoningOverChars: 0'],
  // 'step' with reminders left as advice (never ending the turn), to measure what ending it changes
  stepnoesc: ['trimReasoningEveryStep: true', 'loopStopAfterReminders: 0', 'dropReasoningOverChars: 0'],
  // the plugin switched off altogether: DSH as shipped
  none: ['enabled: false'],
}
const ARMS = Object.fromEntries((args.arms ?? 'off,step').split(',').map(name => [name, ALL_ARMS[name]]))
const here = import.meta.dirname

// The stock `headless` profile, for a machine where DSH has not created one yet.
const STOCK_PROFILE = {
  'cordis.yml': '[]\n',
  'cordis.patch.yml': '[]\n',
  'package.json': JSON.stringify({ name: 'dsh-profile-headless', private: true, dependencies: {}, dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-headless'] } } }, null, 2) + '\n',
  'pnpm-workspace.yaml': 'packages:\n  - .\n\nnodeLinker: hoisted\nautoInstallPeers: false\n',
}
const profile = path.join(home, 'profiles', 'headless')
if (!fs.existsSync(path.join(profile, 'package.json'))) {
  fs.mkdirSync(path.join(profile, 'node_modules', '@local'), { recursive: true })
  const source = path.join(process.env.USERPROFILE, '.dsh', 'profiles', 'headless')
  for (const [file, text] of Object.entries(STOCK_PROFILE)) {
    if (fs.existsSync(path.join(source, file))) fs.copyFileSync(path.join(source, file), path.join(profile, file))
    else fs.writeFileSync(path.join(profile, file), text)
  }
  // A copy, so edits made while the benchmark runs cannot change the code under test.
  // Which plugin is tested. Default: the copy the 2026-12-18 study ran (0.6.0, sha 589d728e2178015c),
  // because most arms use settings that 0.6.2 removed. --plugin <dir> tests another copy, for
  // example --plugin .. for the current plugin (there only off, big and none still differ).
  const plugin = path.resolve(args.plugin ?? path.join(here, 'plugin-0.6.0-study'))
  const snapshot = path.join(root, 'plugin-snapshot')
  fs.mkdirSync(path.join(snapshot, 'lib'), { recursive: true })
  for (const file of ['index.js', 'package.json', 'cordis.patch.yml']) fs.copyFileSync(path.join(plugin, file), path.join(snapshot, file))
  for (const file of fs.readdirSync(path.join(plugin, 'lib'))) fs.copyFileSync(path.join(plugin, 'lib', file), path.join(snapshot, 'lib', file))
  fs.symlinkSync(snapshot, path.join(profile, 'node_modules', '@local', 'dsh-agent-loop-guard'), 'junction')
}
if (args.account && !fs.existsSync(path.join(home, '.credentials.yaml'))) {
  fs.copyFileSync(path.join(process.env.USERPROFILE, '.dsh', '.credentials.yaml'), path.join(home, '.credentials.yaml'))
}
// --key-cred <target>: the official API key, read from Windows Credential Manager and passed to the
// tested agent only through its environment (never written to a file or the log).
const apiKey = args['key-cred'] ? spawnSync('python', [path.join(here, 'cred_read.py'), args['key-cred']], { encoding: 'utf8' }).stdout : ''
if (args['key-cred'] && !apiKey) throw new Error('no credential named ' + args['key-cred'])
const overlays = {}
for (const [arm, lines] of Object.entries(ARMS)) {
  overlays[arm] = path.join(root, `guard-${arm}.yml`)
  fs.writeFileSync(overlays[arm], [
    '- insert:', '    - id: agent-loop-guard', "      name: '@local/dsh-agent-loop-guard'", '      config:',
    ...lines.map(line => '        ' + line),
    `        traceFile: ${path.join(root, `trace-${arm}.jsonl`).replaceAll('\\', '/')}`,
    `        logFile: ${path.join(root, `guard-${arm}.log`).replaceAll('\\', '/')}`, '',
  ].join('\n'))
}

// --tasks: names, or prefixes ending in '*' (for example --tasks "ledger_*,missing_*")
const allTasks = fs.readdirSync(path.join(set, 'prompts')).map(name => name.replace(/\.txt$/, '')).sort()
const wanted = args.tasks ? args.tasks.split(',') : null
const tasks = wanted ? allTasks.filter(task => wanted.some(w => w.endsWith('*') ? task.startsWith(w.slice(0, -1)) : task === w)) : allTasks
// Records (they hold answers and scores) go where the tested agent's sandbox cannot read: --records, by
// default results/<tag>/ next to this script. Keep the set (its keys/) outside the temp folder too.
const records = path.resolve(args.records ?? path.join(here, 'results', tag))
const recordPath = job => path.join(records, 'runs', job.arm, `${job.task}__s${job.sample}.json`)
const queue = []
for (let sample = 0; sample < repeats; sample++) for (const task of tasks) for (const arm of Object.keys(ARMS)) queue.push({ arm, task, sample })
// Alternate the arms through time so both see the same server load.
const pending = queue.filter(job => !fs.existsSync(recordPath(job)))
console.log(JSON.stringify({ event: 'start', tag, tasks, repeats, total: queue.length, pending: pending.length, workers, time: new Date().toISOString() }))

// What exactly was run: written once per invocation next to the records.
function sha(file) { return createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, 16) }
/**
 * The installed host's version. The desktop app updates itself, also while a benchmark is running,
 * so every run records the version it ran on; it is read again whenever the app archive changed.
 * The version is in package.json at the root of the archive (asar: a JSON header, then the files).
 */
let hostSeen
function hostVersion() {
  try {
    const archive = path.join(process.env.LOCALAPPDATA, 'Programs', 'DeepSeek Harness', 'resources', 'app.asar')
    const stat = fs.statSync(archive)
    const mark = stat.mtimeMs + ':' + stat.size
    if (hostSeen?.mark === mark) return hostSeen.version
    const fd = fs.openSync(archive, 'r')
    let version
    try {
      const head = Buffer.alloc(16); fs.readSync(fd, head, 0, 16, 0)
      const header = Buffer.alloc(head.readUInt32LE(12)); fs.readSync(fd, header, 0, header.length, 16)
      const entry = JSON.parse(header.toString('utf8')).files['package.json']
      const body = Buffer.alloc(entry.size); fs.readSync(fd, body, 0, entry.size, 8 + head.readUInt32LE(4) + Number(entry.offset))
      version = JSON.parse(body.toString('utf8')).version
    } finally { fs.closeSync(fd) }
    hostSeen = { mark, version }
    return version
  } catch { return null /* layout changed, or the archive is being replaced right now */ }
}
function shaTree(dir) {
  const hash = createHash('sha256')
  const walk = folder => {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : 1)) {
      const full = path.join(folder, entry.name)
      if (entry.isDirectory()) walk(full)
      else hash.update(path.relative(dir, full).replaceAll('\\', '/')).update(fs.readFileSync(full))
    }
  }
  walk(dir)
  return hash.digest('hex').slice(0, 16)
}
{
  const snapshot = path.join(root, 'plugin-snapshot')
  let server = null
  try { server = await (await fetch('http://127.0.0.1:8794/health', { signal: AbortSignal.timeout(3000) })).json() } catch { /* not a local Basalt run */ }
  const dshVersion = hostVersion()
  const manifest = {
    tag, time: new Date().toISOString(), node: process.version, platform: process.platform,
    command: process.argv.slice(2).join(' ').replace(/--key-cred \S+/, '--key-cred <name>'),
    arms: ARMS, tasks, repeats, workers, timeoutMinutes: timeoutMs / 60_000, scriptLimitSec,
    set: { path: set, sha256: shaTree(set) },
    base: { file: path.basename(base), sha256: sha(base), text: fs.readFileSync(base, 'utf8') },
    plugin: { version: JSON.parse(fs.readFileSync(path.join(snapshot, 'package.json'), 'utf8')).version, sha256: shaTree(snapshot) },
    runner: { sha256: sha(path.join(here, 'longtask_bench.mjs')), grader: sha(path.join(here, 'grade.py')) },
    dsh: dshVersion, server,
    profile: Object.fromEntries(Object.keys(STOCK_PROFILE).map(file => [file, fs.readFileSync(path.join(profile, file), 'utf8')])),
  }
  fs.mkdirSync(records, { recursive: true })
  fs.writeFileSync(path.join(records, `manifest-${manifest.time.replace(/[:.]/g, '-')}.json`), JSON.stringify(manifest, null, 1))
}

function runOne(job) {
  // Each run works in a folder of its own with a random name directly under the temp folder, removed
  // after grading: a run once listed its sibling folders and copied their answers.
  const work = path.join(fs.mkdtempSync(path.join(process.env.LOCALAPPDATA, 'Temp', 'w')), 'w')
  fs.cpSync(path.join(set, 'tasks', job.task), work, { recursive: true })
  const prompt = fs.readFileSync(path.join(set, 'prompts', job.task + '.txt'), 'utf8')
  const began = Date.now()
  const hostAtStart = hostVersion()
  return new Promise(resolve => {
    const child = spawn('cmd.exe', ['/d', '/s', '/c', `""${dsh}" headless --patch "${base}" --patch "${overlays[job.arm]}" --approval-policy never --json -"`], {
      cwd: work, windowsVerbatimArguments: true,
      env: { ...process.env, DSH_HOME: home, QWEN_LOCAL_STRATA_API_KEY: 'local', ...(apiKey ? { DEEPSEEK_API_KEY: apiKey } : {}) },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    child.stdin.end(prompt)
    const guard = watchTree(child.pid, { limitSec: scriptLimitSec, label: `${job.arm}:${job.task}:s${job.sample}`, log: line => console.error(line) })
    const now = { think: 0, text: 0, calls: 0 }
    const meta = { stepLog: [], memoIds: [], sessionId: null, thinkingBlocks: 0, thinkingChars: 0, textChars: 0, toolCalls: 0, toolErrors: 0, calls: [], steps: 0, usage: {}, peakInput: 0, stepsWithoutUsage: 0, final: null, error: null }
    let buffer = ''
    let stderrTail = ''
    child.stdout.on('data', data => {
      buffer += data
      let index
      while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index); buffer = buffer.slice(index + 1)
        let event; try { event = JSON.parse(line) } catch { continue }
        if (event.sessionId) meta.sessionId = event.sessionId
        if (event.type === 'thinking') { meta.thinkingBlocks++; meta.thinkingChars += (event.text ?? '').length; now.think += (event.text ?? '').length }
        else if (event.type === 'text') { meta.textChars += (event.text ?? '').length; now.text += (event.text ?? '').length }
        else if (event.type === 'tool_call') { now.calls++; meta.toolCalls++; meta.memoIds.push(...(JSON.stringify(event.input ?? null).match(/M-\d{4}/g) ?? [])); meta.calls.push(`${event.tool} ${JSON.stringify(event.input ?? null)}`.slice(0, 2000)) }
        else if (event.type === 'tool_result' && event.status === 'error') meta.toolErrors++
        else if (event.type === 'status' && event.phase === 'step_end') {
          meta.steps++
          // per step: thinking chars, visible text chars, tool calls, output tokens, prompt tokens, cached prompt tokens
          meta.stepLog.push([now.think, now.text, now.calls, event.usage?.outputTokens ?? 0, (event.usage?.inputTokens ?? 0) + (event.usage?.cacheReadTokens ?? 0), event.usage?.cacheReadTokens ?? 0])
          now.think = now.text = now.calls = 0
          if (!event.usage) meta.stepsWithoutUsage++
          for (const [key, value] of Object.entries(event.usage ?? {})) if (typeof value === 'number') meta.usage[key] = (meta.usage[key] ?? 0) + value
          meta.peakInput = Math.max(meta.peakInput, event.usage?.inputTokens ?? 0)
          meta.peakPrompt = Math.max(meta.peakPrompt ?? 0, (event.usage?.inputTokens ?? 0) + (event.usage?.cacheReadTokens ?? 0))
        }
        else if (event.type === 'final') { meta.final = event.reason?.kind ?? null; meta.error = event.reason?.error?.code ?? event.reason?.reason?.reason ?? null }
      }
    })
    child.stderr.on('data', data => { stderrTail = (stderrTail + data).slice(-400) })
    const timer = setTimeout(() => { meta.final ??= 'timeout'; spawn('taskkill', ['/pid', String(child.pid), '/t', '/f']) }, timeoutMs)
    child.on('close', async code => {
      clearTimeout(timer)
      const swept = await guard.stop()
      const graded = spawnSync('python', [path.join(here, 'grade.py'), set, job.task, work], { encoding: 'utf8', timeout: 90_000 })
      let grade; try { grade = JSON.parse(graded.stdout.trim().split('\n').at(-1)) } catch { grade = { score: 0, detail: { graderError: (graded.stderr ?? '').slice(-200) } } }
      const repeated = meta.calls.length - new Set(meta.calls).size
      // Step metrics and rule keeping, so a pass obtained by breaking the task's rules can be told apart.
      // A step cut off before its end (time limit, crash) still counts: marked by a seventh field.
      if (now.think || now.text || now.calls) meta.stepLog.push([now.think, now.text, now.calls, 0, 0, 0, 'partial'])
      const steps = meta.stepLog
      const prompt = steps.reduce((sum, s) => sum + s[4], 0)
      let key = {}; try { key = JSON.parse(fs.readFileSync(path.join(set, 'keys', job.task + '.json'), 'utf8')) } catch {}
      const read = meta.memoIds
      // What the guard did in this session, from its own log.
      const guardEvents = {}
      try {
        for (const line of fs.readFileSync(path.join(root, `guard-${job.arm}.log`), 'utf8').split('\n')) {
          if (!meta.sessionId || !line.includes(meta.sessionId)) continue
          const entry = JSON.parse(line)
          const name = entry.event === 'remind' ? 'remind:' + entry.kind : entry.event === 'trim-step' ? (entry.tooLong ? 'dropped-long' : 'trim-step')
            : entry.event === 'stop' ? 'stop:' + entry.kind : entry.event === 'discard' ? 'discard:' + (entry.rule ?? entry.kind) : entry.event
          guardEvents[name] = (guardEvents[name] ?? 0) + 1
          if (entry.event === 'rethink' && entry.notice) guardEvents['rethink-notice'] = (guardEvents['rethink-notice'] ?? 0) + 1
        }
      } catch {}
      const onChain = new Set(key.chain ?? [])
      const metrics = {
        family: key.family,
        emptySteps: steps.filter(s => s[2] > 0 && s[0] === 0 && s[1] === 0).length,
        noThinkingSteps: steps.filter(s => s[2] > 0 && s[0] === 0).length,
        // By output tokens: the thinking text in the headless event stream is cut at about 8,000
        // characters per block, so its length cannot be used for long blocks.
        longOutputSteps: steps.filter(s => s[3] >= 10000).length,
        cappedSteps: steps.filter(s => s[3] >= 24576).length,
        cacheHit: prompt ? Math.round(steps.reduce((sum, s) => sum + s[5], 0) / prompt * 1000) / 1000 : null,
        memoReads: read.length, distinctMemos: new Set(read).size,
        offChainMemos: key.chain ? new Set(read.filter(id => !onChain.has(id))).size : null,
        usedSearchOrShell: meta.calls.filter(call => /^(grep|glob|pwsh|bash|shell)\b/.test(call)).length,
        delegated: meta.calls.filter(call => /^(subagent|wait_agent|task)\b/.test(call)).length,
        guardEvents, armConfig: ARMS[job.arm], base: path.basename(base), set, startedAt: new Date(began).toISOString(), dsh: hostAtStart,
        // calls that name a path outside the run's own folder (its own absolute path is fine)
        leftWorkFolder: meta.calls.filter(call => /\.\.[\\/]|AppData|[\\/]Temp[\\/]|[A-Za-z]:[\\/]/i.test(
          call.replaceAll('\\\\', '\\').replaceAll('/', '\\').toLowerCase().replaceAll(work.toLowerCase(), '.'))).length,
      }
      let answerText = null; try { answerText = fs.readFileSync(path.join(work, 'answer.json'), 'utf8').slice(0, 4000) } catch {}
      const record = {
        ...job, score: grade.score, detail: grade.detail, seconds: Math.round((Date.now() - began) / 100) / 10, exit: code,
        answerWritten: fs.existsSync(path.join(work, 'answer.json')), repeatedCalls: repeated,
        scriptsKilledOverLimit: swept.killedOverLimit.length, leftoversKilledAtEnd: swept.killedAtEnd.length,
        ...metrics, answerText, ...meta, ...(meta.final === 'completed' ? {} : { stderrTail: stderrTail.replace(/[\r\n]+/g, ' ').slice(-200) }),
      }
      const file = recordPath(job)
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file + '.tmp', JSON.stringify(record))
      fs.renameSync(file + '.tmp', file)
      try { fs.rmSync(path.dirname(work), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) } catch (error) { console.error('work folder not removed: ' + path.dirname(work)) }
      resolve(record)
    })
  })
}

let done = 0
async function worker() {
  while (pending.length > 0) {
    const job = pending.shift()
    const record = await runOne(job)
    done++
    console.log(JSON.stringify({ event: 'run', done, left: pending.length, run: `${record.arm}:${record.task}:s${record.sample}`, score: Math.round(record.score * 100) / 100, final: record.final, error: record.error, calls: record.toolCalls, seconds: record.seconds }))
  }
}
await Promise.all(Array.from({ length: workers }, worker))
shutdownGuard()
// The guard's own logs (events only, no model or tool text) go with the records.
for (const arm of Object.keys(ARMS)) {
  try { fs.mkdirSync(path.join(records, 'guard-logs'), { recursive: true }); fs.copyFileSync(path.join(root, `guard-${arm}.log`), path.join(records, 'guard-logs', `guard-${arm}.log`)) } catch { /* arm never ran */ }
}
console.log(JSON.stringify({ event: 'done', done, time: new Date().toISOString() }))
