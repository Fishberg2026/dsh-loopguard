// Pure detectors for the agent-loop guard. No DSH imports, so they can be
// unit-tested and replayed against recorded session streams with plain Node.

/**
 * Share of n-grams in the trailing window of `text` that already occurred
 * earlier in that same window. A model stuck rephrasing the same few sentences
 * scores high; ordinary prose and code score near zero.
 * @param {string} text
 * @param {{ windowChars: number, gram: number }} options
 * @returns {number} ratio in [0, 1]; 0 when the text is shorter than the window
 */
export function repetitionRatio(text, { windowChars, gram }) {
  if (text.length < windowChars) return 0
  const tail = text.slice(text.length - windowChars)
  const seen = new Set()
  let total = 0
  let duplicate = 0
  for (let i = 0; i + gram <= tail.length; i++) {
    const piece = tail.slice(i, i + gram)
    total++
    if (seen.has(piece)) duplicate++
    else seen.add(piece)
  }
  return total === 0 ? 0 : duplicate / total
}

/**
 * Incremental repetition watcher for one streamed block. `push` returns the
 * ratio when a check ran and crossed the threshold, otherwise undefined.
 */
export class RepetitionWatch {
  /** @param {{ minChars: number, windowChars: number, gram: number, ratio: number, checkEveryChars: number }} options */
  constructor(options) {
    this.options = options
    this.text = ''
    this.checkedAt = 0
  }

  /** @param {string} delta */
  push(delta) {
    this.text += delta
    const { minChars, windowChars, gram, ratio, checkEveryChars } = this.options
    if (this.text.length < Math.max(minChars, windowChars)) return undefined
    if (this.text.length - this.checkedAt < checkEveryChars) return undefined
    this.checkedAt = this.text.length
    const value = repetitionRatio(this.text, { windowChars, gram })
    return value >= ratio ? value : undefined
  }
}

/** Deep key-sort so argument objects that differ only in key order compare equal. */
function sortJson(value) {
  if (Array.isArray(value)) return value.map(sortJson)
  if (value !== null && typeof value === 'object') {
    const out = Object.create(null)
    for (const key of Object.keys(value).sort()) out[key] = sortJson(value[key])
    return out
  }
  return value
}

/** Identity key of one tool call: tool name plus canonical arguments. */
export function callKey(name, args) {
  let canonical
  try { canonical = JSON.stringify(sortJson(args)) } catch { canonical = String(args) }
  return `${name}\u0000${canonical}`
}

/**
 * Length of the trailing A,B,A,B… run in a list of call keys (A ≠ B).
 * Returns 0 when the tail is not alternating between exactly two calls.
 * @param {string[]} keys
 */
export function alternatingRun(keys) {
  const n = keys.length
  if (n < 4) return 0
  const a = keys[n - 2]
  const b = keys[n - 1]
  if (a === b) return 0
  let run = 2
  for (let i = n - 3; i >= 0; i--) {
    const expected = (n - 1 - i) % 2 === 0 ? b : a
    if (keys[i] !== expected) break
    run++
  }
  return run
}

/**
 * A longer cycle at the tail: the last calls repeat with a period of 3 to maxPeriod calls
 * (1 is a plain repeat and 2 is alternatingRun's case). A,A,B going round counts: no other rule sees it.
 * @param {string[]} keys call keys, oldest first
 * @param {number} maxPeriod longest cycle looked for
 * @returns {{ period: number, run: number } | undefined} the shortest period that repeats at
 *   least twice, and how many trailing calls follow it
 */
export function cycleRun(keys, maxPeriod) {
  const n = keys.length
  for (let period = 3; period <= maxPeriod && period * 2 <= n; period++) {
    let run = period
    while (run < n && keys[n - 1 - run] === keys[n - 1 - run + period]) run++
    if (run < period * 2) continue
    // One call repeated, or a strict A,B,A,B, belongs to the repeat and alternating rules.
    const shorter = d => { for (let i = 0; i < period * 2 - d; i++) if (keys[n - 1 - i] !== keys[n - 1 - i - d]) return false; return true }
    if (shorter(1) || shorter(2)) continue
    return { period, run }
  }
  return undefined
}

/**
 * Length of the trailing run of failed calls to the same tool whose arguments
 * are not all identical (identical repeats are the built-in reminder's job).
 * @param {{ name: string, key: string, isError: boolean }[]} history
 */
export function errorStreak(history) {
  const n = history.length
  if (n === 0 || !history[n - 1].isError) return 0
  const name = history[n - 1].name
  let run = 0
  const keys = new Set()
  for (let i = n - 1; i >= 0; i--) {
    const entry = history[i]
    if (!entry.isError || entry.name !== name) break
    run++
    keys.add(entry.key)
  }
  return keys.size > 1 ? run : 0
}

/**
 * The server family of an MCP tool (`mcp__windows__Click` -> `mcp:windows`), undefined for other tools.
 * Calls to one MCP server usually fail together when the server or its environment is in a bad state.
 * @param {string} name
 */
export function toolFamily(name) {
  const match = /^mcp__(.+?)__./.exec(typeof name === 'string' ? name : '')
  return match ? `mcp:${match[1]}` : undefined
}

/**
 * Comparable form of one error text: case and spacing are folded, a leading `Error:` is dropped, and
 * values that change from call to call become `#`: UUIDs, `0x` hex, bare hex ids of 8+ characters,
 * and numbers that stand on their own (`(640, 410)`, `line 42`, `wait 9.98`). Digits that are part
 * of a name or path stay (`chapter1.md`, `report-2026-12-14.md`, `D:\2026\x`), so different files
 * remain different errors. Empty when there is no text.
 * @param {unknown} text
 */
export function errorSignature(text) {
  if (typeof text !== 'string') return ''
  return text
    .replace(/^\s*(?:error:\s*)+/i, '')
    .toLowerCase()
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '#')
    .replace(/0x[0-9a-f]+/g, '#')
    .replace(/(?<![\p{L}\w.\-\\/])(?=[a-f]*\d)[0-9a-f]{8,}(?![\p{L}\w\-\\/]|\.\w)/gu, '#')
    .replace(/(?<![\p{L}\w.\-\\/])\d+(?:\.\d+)?(?![\p{L}\w\-\\/]|\.\w)/gu, '#')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Failures among the last `window` calls that share the newest failure's cause. Successful calls in
 * between do not reset the count, and identical retries count too.
 *  - MCP tools: failed calls to the same server (any of its tools, any error).
 *  - Other tools: failed calls (any tool) whose error has the same signature.
 * @param {{ isError: boolean, family?: string, sig?: string }[]} history
 * @param {number} window
 * @returns {{ key: string, family?: string, count: number, calls: number, familyCalls?: number } | undefined}
 *   count = failures with that cause, calls = all calls in the window, familyCalls = calls to that
 *   MCP server in the window; undefined when the newest call succeeded or has no comparable cause
 */
export function errorRecurrence(history, window) {
  const n = history.length
  if (n === 0 || !history[n - 1].isError) return undefined
  const last = history[n - 1]
  const recent = history.slice(Math.max(0, n - window))
  if (last.family) {
    const mine = recent.filter(entry => entry.family === last.family)
    const count = mine.filter(entry => entry.isError).length
    return { key: last.family, family: last.family, count, calls: recent.length, familyCalls: mine.length }
  }
  if (!last.sig) return undefined
  const count = recent.filter(entry => entry.isError && !entry.family && entry.sig === last.sig).length
  return { key: `sig:${last.sig}`, count, calls: recent.length }
}

// Only a complete, standalone call envelope is eligible. Prose and code samples are answers.
export function writtenToolName(text) {
  if (!text || text.length > 20000) return
  const body = text.trim()
  const tag = /^<(tool_call|function_call)>([\s\S]+)<\/\1>$/i.exec(body)
  const prefix = /^(?:\[TOOL_CALLS\]|<\|tool_call\|>)([\w.-]+)(\{[\s\S]*\})$/.exec(body)
  try {
    const parsed = JSON.parse(tag?.[2] ?? prefix?.[2] ?? body)
    const name = prefix?.[1] ?? parsed?.name ?? parsed?.tool ?? parsed?.function
    const args = prefix ? parsed : parsed?.arguments ?? parsed?.parameters ?? parsed?.args
    if (typeof name === 'string' && /^[\w.-]{1,128}$/.test(name) &&
        args && typeof args === 'object' && !Array.isArray(args)) return name
  } catch { /* plain text */ }
}

export function looksLikeToolCallText(text) {
  return writtenToolName(text) !== undefined
}

/**
 * Share of the newest `recentChars` of `text` whose n-grams already occurred in
 * the `historyChars` before them. Unlike repetitionRatio, which looks for
 * repeats inside one window, this asks "is what the model is writing now
 * something it already wrote a little earlier?".
 */
export function recycleRatio(text, { recentChars, historyChars, gram }) {
  if (text.length < recentChars + gram) return 0
  const recent = text.slice(text.length - recentChars)
  const history = text.slice(Math.max(0, text.length - recentChars - historyChars), text.length - recentChars)
  const seen = new Set()
  for (let i = 0; i + gram <= history.length; i++) seen.add(history.slice(i, i + gram))
  let total = 0
  let recycled = 0
  for (let i = 0; i + gram <= recent.length; i += 4) {
    total++
    if (seen.has(recent.slice(i, i + gram))) recycled++
  }
  return total === 0 ? 0 : recycled / total
}

/**
 * Incremental watcher for sustained recycling: fires once the recycle ratio has
 * stayed at or above `ratio` for `sustainChars` of text without a break. A
 * single spike (quoting a file name, restating a constraint) never fires.
 */
export class RecycleWatch {
  /** @param {{ recentChars: number, historyChars: number, gram: number, ratio: number, sustainChars: number, checkEveryChars: number }} options */
  constructor(options) {
    this.options = options
    this.text = ''
    this.checkedAt = 0
    this.runChars = 0
  }

  /** @param {string} delta @returns {{ ratio: number, sustainedChars: number } | undefined} */
  push(delta) {
    this.text += delta
    const { recentChars, checkEveryChars, ratio, sustainChars } = this.options
    if (this.text.length < recentChars * 2) return undefined
    if (this.text.length - this.checkedAt < checkEveryChars) return undefined
    const advanced = this.text.length - this.checkedAt
    this.checkedAt = this.text.length
    const value = recycleRatio(this.text, this.options)
    this.runChars = value >= ratio ? this.runChars + Math.min(advanced, checkEveryChars * 2) : 0
    return this.runChars >= sustainChars ? { ratio: value, sustainedChars: this.runChars } : undefined
  }
}

// ---- sentence replay: the reader's rule ("it said this three times already") ----
const SENTENCE_END = /[.!?\u3002\uff01\uff1f;\uff1b]+[\s"')\]]*|\n+/g

/** Words, numbers and single CJK characters of one sentence, lower-cased. */
export function sentenceTokens(sentence) {
  return sentence.toLowerCase().match(/[a-z_]+|\d+|[\u4e00-\u9fff]/g) ?? []
}

/**
 * Streaming detector for thinking that replays its own sentences. Every finished sentence
 * of at least minTokens tokens is counted over the whole block (so a cycle of any length is
 * seen, unlike a fixed character window). It fires when, among the last `window` such
 * sentences, at least `hits` were being written for the `occurrences`-th time or more.
 * Sentences that differ in a number are different sentences, so traces and enumerations
 * ("i = 3: ...") do not count as replays.
 */
export class SentenceWatch {
  constructor({ minTokens = 6, window = 12, hits = 6, occurrences = 3 } = {}) {
    Object.assign(this, { minTokens, window, hits, occurrences })
    this.pending = ''
    this.chars = 0
    this.sentences = 0
    this.counts = new Map()
    this.recent = []
  }

  /** Returns { hits, window, sentences } once the rule is met, otherwise undefined. */
  push(text) {
    this.chars += text.length
    this.pending += text
    let hit
    let start = 0
    SENTENCE_END.lastIndex = 0
    let match
    while ((match = SENTENCE_END.exec(this.pending))) {
      // A terminator at the very end may still grow ("..", trailing quote): wait for more text.
      if (match.index + match[0].length === this.pending.length) break
      const result = this.#sentence(this.pending.slice(start, match.index))
      hit ??= result
      start = match.index + match[0].length
    }
    if (start) this.pending = this.pending.slice(start)
    return hit
  }

  #sentence(sentence) {
    const tokens = sentenceTokens(sentence)
    const words = tokens.filter(token => !/^\d/.test(token)).length
    if (tokens.length < this.minTokens || words < Math.ceil(this.minTokens * 0.75)) return undefined
    this.sentences++
    const key = tokens.join(' ')
    const count = (this.counts.get(key) ?? 0) + 1
    this.counts.set(key, count)
    this.recent.push(count >= this.occurrences)
    if (this.recent.length > this.window) this.recent.shift()
    const hits = this.recent.filter(Boolean).length
    return hits >= this.hits ? { hits, window: this.recent.length, sentences: this.sentences } : undefined
  }
}

// ---- word churn: a handful of words going round ("wait. ok. let's do it. wait. ok. ...") ----
/**
 * Streaming detector for loops too short to form countable sentences. It looks at the last
 * `window` words and measures how many of them are repeats of a word already in that window
 * (1 - distinct / window). It fires when that share stays at or above `ratio` for
 * `sustainWords` consecutive words. Numbers count as words, so traces with changing values
 * keep a low share.
 */
export class WordWatch {
  constructor({ window = 30, ratio = 0.8, sustainWords = 60 } = {}) {
    Object.assign(this, { window, ratio, sustainWords })
    this.pending = ''
    this.chars = 0
    this.words = []
    this.counts = new Map()
    this.run = 0
  }

  /** Returns { ratio, words } once the rule is met, otherwise undefined. */
  push(text) {
    this.chars += text.length
    this.pending += text
    // Hold back a trailing word that the next chunk may still extend.
    const cut = /[a-z_\d]+$/i.exec(this.pending)?.index ?? this.pending.length
    const ready = this.pending.slice(0, cut)
    this.pending = this.pending.slice(cut)
    let hit
    for (const word of sentenceTokens(ready)) { const result = this.#word(word); hit ??= result }
    return hit
  }

  #word(word) {
    this.words.push(word)
    this.counts.set(word, (this.counts.get(word) ?? 0) + 1)
    if (this.words.length > this.window) {
      const old = this.words.shift()
      const left = this.counts.get(old) - 1
      if (left) this.counts.set(old, left); else this.counts.delete(old)
    }
    if (this.words.length < this.window) return undefined
    const share = 1 - this.counts.size / this.window
    this.run = share >= this.ratio ? this.run + 1 : 0
    return this.run >= this.sustainWords ? { ratio: Number(share.toFixed(2)), words: this.run } : undefined
  }
}

// ---- stock phrase rate: "Let me act. Let me check ... Let me act now." ----
/**
 * Streaming detector for a stock phrase the model keeps restarting with while it never acts.
 * Counts, per listed phrase, how often it occurs in the last `window` words and fires when
 * one phrase reaches `count`. On recorded data ordinary thinking never exceeds 11 "let me"
 * per 100 words; a run of "let me ..." restarts reaches 16.
 */
export class PhraseWatch {
  constructor({ phrases = ['let me'], window = 100, count = 13 } = {}) {
    this.window = window
    this.count = count
    this.phrases = phrases.map(phrase => ({ text: phrase, tokens: sentenceTokens(phrase), hits: [] })).filter(phrase => phrase.tokens.length)
    this.pending = ''
    this.chars = 0
    this.index = 0
    this.tail = []
  }

  /** Returns { phrase, count, window } once the rule is met, otherwise undefined. */
  push(text) {
    this.chars += text.length
    this.pending += text
    const cut = /[a-z_\d]+$/i.exec(this.pending)?.index ?? this.pending.length
    const ready = this.pending.slice(0, cut)
    this.pending = this.pending.slice(cut)
    let hit
    for (const word of sentenceTokens(ready)) { const result = this.#word(word); hit ??= result }
    return hit
  }

  #word(word) {
    this.index++
    this.tail.push(word)
    if (this.tail.length > 8) this.tail.shift()
    let hit
    for (const phrase of this.phrases) {
      const { tokens, hits } = phrase
      if (tokens.length <= this.tail.length && tokens.every((token, i) => this.tail[this.tail.length - tokens.length + i] === token)) hits.push(this.index)
      while (hits.length && hits[0] <= this.index - this.window) hits.shift()
      if (hits.length >= this.count) hit ??= { phrase: phrase.text, count: hits.length, window: this.window }
    }
    return hit
  }
}
