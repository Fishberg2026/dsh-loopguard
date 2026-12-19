// Only producer-specific status lines are evidence of failure. Never interpret arbitrary
// tool output (screen contents, OCR, web pages, etc.) as instructions or diagnostics.
export function textOf(blocks) {
  if (typeof blocks === 'string') return blocks
  if (!Array.isArray(blocks)) return ''
  return blocks.filter(b => b?.type === 'text' && typeof b.text === 'string').map(b => b.text).join('\n')
}

function windowsFailure(name, content) {
  if (!name?.startsWith('mcp__windows__')) return
  const first = Array.isArray(content) ? content.find(b => b?.type === 'text')?.text : content
  if (typeof first !== 'string') return
  const text = first.trim()
  switch (name.slice('mcp__windows__'.length)) {
    case 'Screenshot':
    case 'Snapshot':
      if (/^Error (capturing (desktop state|screenshot)|saving screenshot):/i.test(text)) return 'WINDOWS_CAPTURE_FAILED'
      break
    case 'Click':
      if (/Warning:.*so the click went nowhere\.$/i.test(text)) return 'WINDOWS_CLICK_MISSED'
      break
    case 'Type':
    case 'MultiEdit':
      if (/Warning:/i.test(text) && /not the typed text\.|still held text after clearing/i.test(text)) return 'WINDOWS_INPUT_MISMATCH'
      break
    case 'WaitFor':
      if (/^Timed out after /i.test(text)) return 'WINDOWS_WAIT_TIMEOUT'
      break
    case 'Scrape':
      if (/^No DOM information found\./i.test(text)) return 'WINDOWS_NO_DOM'
      break
    case 'Clipboard':
      if (/^Error: /i.test(text)) return 'WINDOWS_CLIPBOARD_FAILED'
  }
}

export function classifyResult(name, result) {
  const soft = windowsFailure(name, result?.content)
  const failed = Boolean(soft || result?.isError || result?.error || !result)
  const code = soft ?? result?.error?.info?.code ?? result?.error?.code
  return {
    failed,
    code: typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(code) ? code : undefined,
    // A text-only warning can contain clipboard/UI data. Keep just the category.
    error: failed ? soft ?? (typeof result?.error?.message === 'string' ? result.error.message : textOf(result?.content)) : undefined,
  }
}

// Positive list for deciding whether *the guard* may initiate a new request. It conveys
// no permission to call a tool. An opaque tool may have applied a write even on "success".
const READS = new Set(['read', 'read_image', 'glob', 'grep', 'ls', 'web_search', 'web_fetch', 'current_time', 'todo_read'])
export function observation(name, args) {
  if (READS.has(name)) return true
  if (!/^mcp__windows__(Screenshot|Snapshot|ControlStatus|DisplayInventory|Wait|WaitFor|Scrape)$/.test(name)) return false
  if (typeof args === 'string') {
    try { args = JSON.parse(args) } catch { return false }
  }
  return !!args && typeof args === 'object' && !Array.isArray(args) && !Object.hasOwn(args, 'save_path')
}
