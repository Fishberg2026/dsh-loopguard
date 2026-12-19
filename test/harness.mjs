// Minimal stand-ins for the DSH context and agent, enough to drive the plugin.
import fs from 'node:fs'
import zlib from 'node:zlib'

export function fakeCtx() {
  const listeners = new Map()
  return {
    listeners,
    sessions: { projections: [], registerMessageProjection(projection) { this.projections.push(projection); return () => {} } },
    on(event, handler) {
      if (!listeners.has(event)) listeners.set(event, [])
      listeners.get(event).push(handler)
      return () => {}
    },
    emit(event, ...args) {
      for (const handler of listeners.get(event) ?? []) handler(...args)
    },
    async serial(event, ...args) {
      for (const handler of listeners.get(event) ?? []) await handler(...args)
    },
    async waterfall(event, args, fallback) {
      const chain = listeners.get(event) ?? []
      const run = index => index >= chain.length ? fallback() : chain[index](...args, () => run(index + 1))
      return run(0)
    },
    /** Synchronous waterfall, as DSH uses for `llm/stream` (listeners return the stream itself). */
    waterfallSync(event, args, fallback) {
      const chain = listeners.get(event) ?? []
      const run = index => index >= chain.length ? fallback() : chain[index](...args, () => run(index + 1))
      return run(0)
    },
    dispose() { this.emit('dispose') },
  }
}

export function fakeAgent(id = 'session-test') {
  const calls = []
  return {
    id,
    session: { id },
    calls,
    cancel(cause, options) { calls.push({ op: 'cancel', cause, options }) },
    followup(message) { calls.push({ op: 'followup', message }) },
    steer(message) { calls.push({ op: 'steer', message }) },
  }
}

/** Expand one durable stream record list into the live chunks the loop published, with their times. */
export function* expandStream(stream) {
  for (const record of stream) {
    if (record.type === 'chunk') {
      yield { time: record.time, chunk: record.chunk }
    } else if (record.type === 'reasoning-chunks' || record.type === 'text-chunks') {
      let time = record.time0
      const type = record.type === 'reasoning-chunks' ? 'reasoning-delta' : 'text-delta'
      for (let i = 0; i < record.texts.length; i++) {
        if (i > 0) time += record.dt[i - 1] ?? 0
        yield { time, chunk: { type, index: record.index, text: record.texts[i] } }
      }
    } else if (record.type === 'tool-call-chunks') {
      let time = record.time0
      for (let i = 0; i < record.args.length; i++) {
        if (i > 0) time += record.dt[i - 1] ?? 0
        yield {
          time,
          chunk: { type: 'tool-call-delta', index: record.index, id: record.id, name: i === 0 ? record.name : undefined, argumentsDelta: record.args[i] },
        }
      }
    }
  }
}

export function readSession(file) {
  const raw = zlib.zstdDecompressSync(fs.readFileSync(file)).toString('utf8')
  return raw.split('\n').filter(Boolean).map(line => JSON.parse(line))
}

export function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)) }
