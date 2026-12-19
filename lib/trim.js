// Pure trimming logic for the context trimmer. No DSH imports, so it can be
// unit-tested with plain Node.

/** Total characters of reasoning blocks in a message's content. */
export function reasoningChars(content) {
  let total = 0
  for (const block of content ?? []) if (block?.type === 'reasoning' && typeof block.text === 'string') total += block.text.length
  return total
}

function freeze(value) {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const key of Object.keys(value)) freeze(value[key])
  }
  return value
}

/**
 * Remove reasoning blocks from an assistant message, keeping its identity.
 * The provider replay metadata lists one entry per content block, so the
 * matching entries are removed with them; when the two cannot be aligned the
 * metadata is dropped and the message is sent as plain history.
 * @returns the trimmed message, or undefined when nothing can be removed
 */
export function dropReasoning(message) {
  const content = message?.content
  if (!Array.isArray(content)) return undefined
  const keep = content.map(block => block?.type !== 'reasoning')
  if (keep.every(Boolean)) return undefined
  // A response that is only reasoning stays as it is. An empty message is not sendable, and a
  // replacement block would be thinking the model never produced, sent without the provider's
  // signature. What the host then does with it depends on the route: on the OpenAI-compatible
  // route it leaves such a message out of later requests by itself (unless the model is set up
  // with compat.requiresThinkingAsText, where the thinking is sent again as text); on the native
  // DeepSeek route it is sent again unchanged. So on those two routes an over-long thinking-only
  // response stays in the context; the model is still told (see the 'long-thinking' notice).
  if (!keep.some(Boolean)) return undefined
  const source = { ...message.source }
  const replay = source.replayState
  if (replay !== undefined) {
    if (replay && Array.isArray(replay.blocks) && replay.blocks.length === content.length) {
      source.replayState = { ...replay, blocks: replay.blocks.filter((_, index) => keep[index]) }
    } else {
      delete source.replayState
    }
  }
  return freeze(structuredClone({ ...message, content: content.filter((_, index) => keep[index]), source }))
}

/**
 * Decide what to trim in a list of nodes: the reasoning of assistant messages. Tool outputs
 * are never touched.
 * @param {{ seq: number, type: string, message: object }[]} nodes
 *   model-visible nodes in order, each with its current (already projected) message
 * @param {{ dropReasoning: boolean }} options
 * @returns {{ targets: { seq: number, op: 'drop-reasoning' }[], savedChars: number }}
 */
export function planTrim(nodes, options) {
  const targets = []
  let savedChars = 0
  for (const node of nodes) {
    if (node.type !== 'assistant/message' || !options.dropReasoning) continue
    if (!dropReasoning(node.message)) continue
    targets.push({ seq: node.seq, op: 'drop-reasoning' })
    savedChars += reasoningChars(node.message.content)
  }
  return { targets, savedChars }
}

/**
 * Which reasoning to drop before a step: every block longer than the limit.
 * @param {{ seq: number, type: string, message: object, turn?: number }[]} nodes
 *   the assistant messages the model would see, oldest first, as currently projected
 * @param {{ overChars?: number, turn?: number }} options
 *   overChars  drop any reasoning longer than this (0: nothing is dropped)
 *   turn       the running turn
 * @returns {{ targets: { seq: number, op: 'drop-reasoning' }[], savedChars: number, newestOverLimit: boolean, newestDropped: boolean }}
 *   newestOverLimit: the newest response belongs to the running turn and its reasoning is over
 *   the limit. newestDropped: that reasoning is among the targets (it is not when the response
 *   is nothing but reasoning, see dropReasoning).
 */
export function chooseTrim(nodes, options) {
  const limit = Math.max(0, Math.floor(options.overChars) || 0)
  const tooLong = node => limit > 0 && reasoningChars(node.message.content) > limit
  const plan = planTrim(nodes.filter(tooLong), { dropReasoning: true })
  const newest = nodes[nodes.length - 1]
  const newestOverLimit = Boolean(newest) && tooLong(newest) && newest.turn === options.turn
  return { ...plan, newestOverLimit, newestDropped: newestOverLimit && plan.targets.some(target => target.seq === newest.seq) }
}

/**
 * Apply one recorded decision to a message; returns undefined when it does not apply.
 * A decision of a kind this version does not make is ignored: 'mask-tool-result' from the removed
 * tool-output trimming (those tool outputs are sent in full again), and 'stub-reasoning' from
 * development builds of 0.6.0. 'drop-reasoning' decisions recorded by versions that dropped all
 * earlier reasoning at every step (before 0.6.2) are still applied.
 */
export function applyTarget(op, message) {
  if (op === 'drop-reasoning') return dropReasoning(message)
  return undefined
}
