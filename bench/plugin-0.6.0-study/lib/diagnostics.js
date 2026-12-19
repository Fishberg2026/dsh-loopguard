import { appendFileSync, closeSync, mkdirSync, openSync, renameSync, statSync, unlinkSync } from 'node:fs'
import { dirname } from 'node:path'
import { performance } from 'node:perf_hooks'

const pause = new Int32Array(new SharedArrayBuffer(4))
const STALE_MS = 10_000

// Bound the wait on the host thread. Drop a diagnostic on a stuck lock or broken disk,
// never run unlocked, and never convert a logging failure into a tool failure.
// `wait` false tries once: after one full wait went unanswered the lock is taken as stuck
// (its holder was killed), and later lines must not each stall the host again.
function acquire(lock, wait = true) {
  const until = performance.now() + (wait ? 150 : 0)
  let pauseAt = performance.now() + 3
  do {
    try { return openSync(lock, 'wx') } catch (error) {
      if (!['EEXIST', 'EPERM', 'EACCES'].includes(error.code)) throw error
    }
    try {
      if (Date.now() - statSync(lock).mtimeMs > STALE_MS) {
        unlinkSync(lock)
        continue
      }
    } catch (error) {
      if (error.code === 'ENOENT') continue
    }
    // Windows can report EPERM during deletion. A whole timer tick on every
    // collision starves competing writers under sustained bursts.
    if (performance.now() >= pauseAt) {
      Atomics.wait(pause, 0, 0, 1)
      pauseAt = performance.now() + 3
    }
  } while (performance.now() < until)
}

export function lineWriter(file, maxBytes) {
  if (!file) return () => {}
  const lock = file + '.lock'
  let ready = false
  let stuck = false
  return line => {
    let fd
    try {
      if (!ready) { mkdirSync(dirname(file), { recursive: true }); ready = true }
      const bytes = Buffer.byteLength(line)
      if (maxBytes > 0 && bytes > maxBytes) return
      fd = acquire(lock, !stuck)
      stuck = fd === undefined
      if (stuck) return
      // The size check, rename AND append share one critical section across all processes.
      if (maxBytes > 0 && (statSync(file, { throwIfNoEntry: false })?.size ?? 0) + bytes > maxBytes) {
        // Another program holding the file or its archive open can make the rename fail.
        // Keep writing to the oversized file then; the next line tries to rotate again.
        try { renameSync(file, file + '.1') } catch {}
      }
      appendFileSync(file, line)
    } catch { /* diagnostics only */ }
    finally {
      if (fd !== undefined) {
        try { closeSync(fd) } catch {}
        try { unlinkSync(lock) } catch {}
      }
    }
  }
}
