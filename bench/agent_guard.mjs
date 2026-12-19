// Hard guard for agent benchmarks: no command started by a tested agent may outlive its
// time limit or its run. READ ../AGENT-BENCH-RULES.md before running any agent benchmark.
//
// Why: on 2026-12-07 a benchmark left 8 Python brute-force scripts (written by the tested
// agent) spinning for up to 80 minutes after their runs had ended. CPU went to ~90 C.
//
// What it does, per agent run:
//   - follows every process the agent starts (children, grandchildren, and ones whose
//     parent has already exited),
//   - kills any of them that is still running after `limitSec` (the agent itself is exempt),
//   - when the run ends, kills everything that is left.
//
// Use (Node, Windows):
//   import { watchTree, shutdownGuard } from '<bench>/scripts/agent_guard.mjs'
//   const child = spawn(...the agent...)
//   const guard = watchTree(child.pid, { limitSec: 120, label: 'run-1', log: console.error })
//   child.on('close', async () => { const stats = await guard.stop(); ... })
//   ...at the very end:  shutdownGuard()
//
// Self-check:  node scripts/agent_guard.mjs --selftest
import { spawn } from 'node:child_process'

const POLL_SECONDS = 3
// The agent's own processes are not scripts: they live as long as the run does.
const AGENT_PROCESS = /^(DeepSeek Harness\.exe|conhost\.exe)$/i

let helper = null
let latest = null                 // Map pid -> { pid, ppid, born, name }
const watches = new Set()
const waiters = []

function startHelper() {
  if (helper) return
  // One long-lived PowerShell prints a process snapshot every few seconds. It ends by itself
  // when this Node process is gone, so the guard can never become a leftover of its own.
  const script = [
    `$owner = ${process.pid}`,
    'while (Get-Process -Id $owner -ErrorAction SilentlyContinue) {',
    '  $now = [DateTime]::UtcNow.Ticks',
    '  "BEGIN $now"',
    '  Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId)|$($_.ParentProcessId)|$(if ($_.CreationDate) { $_.CreationDate.ToUniversalTime().Ticks } else { 0 })|$($_.Name)" }',
    '  "END"',
    `  Start-Sleep -Seconds ${POLL_SECONDS}`,
    '}',
  ].join('\n')
  helper = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
  let buffer = ''
  let building = null
  let nowTicks = 0
  helper.stdout.on('data', data => {
    buffer += data
    let index
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index).trim(); buffer = buffer.slice(index + 1)
      if (line.startsWith('BEGIN ')) { building = new Map(); nowTicks = Number(line.slice(6)) }
      else if (line === 'END') { if (building) { latest = building; building = null; onSnapshot(nowTicks) } }
      else if (building) {
        const [pid, ppid, born, ...name] = line.split('|')
        if (pid) building.set(Number(pid), { pid: Number(pid), ppid: Number(ppid), born: Number(born), name: name.join('|') })
      }
    }
  })
  helper.on('exit', () => { helper = null })
  process.on('exit', () => { try { helper?.kill() } catch { /* already gone */ } })
}

function kill(pid) {
  return new Promise(resolve => spawn('taskkill', ['/pid', String(pid), '/t', '/f'], { stdio: 'ignore', windowsHide: true }).on('close', resolve).on('error', resolve))
}

function onSnapshot(nowTicks) {
  for (const watch of watches) watch.scan(nowTicks)
  for (const resolve of waiters.splice(0)) resolve()
}
const nextSnapshot = () => new Promise(resolve => waiters.push(resolve))

/**
 * Follow the process tree under rootPid. Returns { stop(): Promise<{ killedOverLimit, killedAtEnd }> }.
 * limitSec: longest a command started by the agent may run (default 120).
 */
export function watchTree(rootPid, { limitSec = 120, label = String(rootPid), log = () => {} } = {}) {
  startHelper()
  const tracked = new Map()          // "pid:born" -> { pid, born, name }
  const stats = { killedOverLimit: [], killedAtEnd: [] }
  const watch = {
    scan(nowTicks) {
      if (!latest) return
      const root = latest.get(rootPid)
      if (root) tracked.set(`${root.pid}:${root.born}`, { ...root, root: true })
      // Adopt children of anything tracked. A child is only adopted while its parent is still
      // listed and is older than the child, so a reused process id cannot pull in a stranger.
      let grew = true
      while (grew) {
        grew = false
        const byPid = new Map([...tracked.values()].map(entry => [entry.pid, entry]))
        for (const proc of latest.values()) {
          const key = `${proc.pid}:${proc.born}`
          if (tracked.has(key)) continue
          const parent = byPid.get(proc.ppid)
          const parentLive = parent && latest.get(parent.pid)?.born === parent.born
          if (parentLive && parent.born <= proc.born) { tracked.set(key, proc); grew = true }
        }
      }
      for (const [key, entry] of tracked) {
        const live = latest.get(entry.pid)
        if (!live || live.born !== entry.born) { if (!entry.root) tracked.delete(key); continue }
        if (entry.root || AGENT_PROCESS.test(entry.name) || entry.killing) continue
        const ageSec = (nowTicks - entry.born) / 1e7
        if (ageSec > limitSec) {
          entry.killing = true
          stats.killedOverLimit.push({ pid: entry.pid, name: entry.name, ageSec: Math.round(ageSec) })
          log(`[agent_guard] ${label}: killed ${entry.name} (pid ${entry.pid}) after ${Math.round(ageSec)}s, limit ${limitSec}s`)
          kill(entry.pid)
        }
      }
    },
    async stop() {
      // Two sweeps: whatever is known now, then once more after a fresh snapshot for anything
      // that was started in the last moments of the run.
      for (let sweep = 0; sweep < 2; sweep++) {
        if (helper) await Promise.race([nextSnapshot(), new Promise(resolve => setTimeout(resolve, (POLL_SECONDS + 4) * 1000))])
        for (const entry of tracked.values()) {
          const live = latest?.get(entry.pid)
          if (!live || live.born !== entry.born || entry.killing) continue
          entry.killing = true
          if (!entry.root) stats.killedAtEnd.push({ pid: entry.pid, name: entry.name })
          await kill(entry.pid)
        }
      }
      const leftovers = stats.killedAtEnd.filter(entry => !AGENT_PROCESS.test(entry.name))
      if (leftovers.length) log(`[agent_guard] ${label}: killed ${leftovers.length} leftover process(es) at end of run: ${leftovers.map(entry => entry.name).join(', ')}`)
      watches.delete(watch)
      return { killedOverLimit: stats.killedOverLimit, killedAtEnd: leftovers }
    },
  }
  watches.add(watch)
  return watch
}

export function shutdownGuard() {
  try { helper?.kill() } catch { /* already gone */ }
  helper = null
}

// ---- self-check: a runaway script must be killed at the limit, a leftover at the end ----
if (process.argv.includes('--selftest')) {
  const spin = 'import time;[time.sleep(0.2) for _ in iter(int,1)]'
  const alive = pid => { try { process.kill(pid, 0); return true } catch { return false } }
  const pythonUnder = () => [...(latest?.values() ?? [])].filter(proc => proc.name.toLowerCase() === 'python.exe' && proc.ppid === shell.pid).map(proc => proc.pid)
  // cmd -> python: a "tool command" that never ends.
  const shell = spawn('cmd.exe', ['/d', '/c', 'python', '-c', spin], { stdio: 'ignore', windowsHide: true })
  const guard = watchTree(shell.pid, { limitSec: 8, label: 'selftest', log: console.log })
  await new Promise(resolve => setTimeout(resolve, 7000))
  const seen = pythonUnder()
  await new Promise(resolve => setTimeout(resolve, 12000))
  const afterLimit = seen.filter(alive)
  // Second runaway, started late; the limit has not passed when the run "ends".
  const shell2 = spawn('cmd.exe', ['/d', '/c', 'python', '-c', spin], { stdio: 'ignore', windowsHide: true })
  const guard2 = watchTree(shell2.pid, { limitSec: 600, label: 'selftest-end', log: console.log })
  await new Promise(resolve => setTimeout(resolve, 7000))
  const seen2 = [...latest.values()].filter(proc => proc.name.toLowerCase() === 'python.exe' && proc.ppid === shell2.pid).map(proc => proc.pid)
  const stats = await guard.stop(); const stats2 = await guard2.stop()
  const afterEnd = seen2.filter(alive)
  const ok = seen.length === 1 && afterLimit.length === 0 && stats.killedOverLimit.length >= 1 && seen2.length === 1 && afterEnd.length === 0 && stats2.killedAtEnd.length >= 1
  console.log(JSON.stringify({ ok, overLimit: { started: seen.length, stillAlive: afterLimit.length, killed: stats.killedOverLimit.length }, atEnd: { started: seen2.length, stillAlive: afterEnd.length, killed: stats2.killedAtEnd.length } }))
  shutdownGuard()
  process.exit(ok ? 0 : 1)
}
