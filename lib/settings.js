// Settings page support (0.6.3): the few settings worth a switch, their limits, and the host
// route the page in client.js reads and writes. Everything else stays in cordis.patch.yml.
//
// A save goes through the host's config editor, so it lands in the profile's cordis.patch.yml as
// an override of this plugin's row and the host reloads the plugin with the new values. Nothing
// is stored anywhere else.

export const SETTINGS_PATH = '/api/dsh-loopguard/settings'
export const PACKAGE_NAME = '@local/dsh-agent-loop-guard'

/** The settings the page shows, in page order. Numbers are whole; `off` is the value that disables. */
export const FIELDS = Object.freeze([
  { key: 'enabled', type: 'boolean' },
  { key: 'phraseCount', type: 'integer', min: 5, max: 100 },
  { key: 'maxRethinks', type: 'integer', min: 0, max: 5 },
  { key: 'recoverMaxTokens', type: 'boolean' },
  { key: 'loopStopAfterReminders', type: 'integer', min: 0, max: 20, off: 0 },
  { key: 'maxStepsPerTurn', type: 'integer', min: 0, max: 5000, off: 0 },
  { key: 'dropReasoningOverChars', type: 'integer', min: 0, max: 10000000, off: 0 },
])

/** The page's values taken from a config object. */
export function readValues(config) {
  return Object.fromEntries(FIELDS.map(field => [field.key, config[field.key]]))
}

/**
 * Check values sent by the page. Nothing is clamped or defaulted: a wrong value is refused.
 * @returns {{ values: Record<string, boolean | number> } | { error: { code: string, field?: string } }}
 */
export function checkValues(input) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return { error: { code: 'bad-body' } }
  const values = {}
  for (const [key, value] of Object.entries(input)) {
    const field = FIELDS.find(candidate => candidate.key === key)
    if (!field) return { error: { code: 'unknown-setting', field: key } }
    if (field.type === 'boolean') {
      if (typeof value !== 'boolean') return { error: { code: 'not-boolean', field: key } }
    } else if (!Number.isInteger(value) || value < field.min || value > field.max) {
      return { error: { code: 'out-of-range', field: key } }
    }
    values[key] = value
  }
  if (Object.keys(values).length === 0) return { error: { code: 'bad-body' } }
  return { values }
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const withoutDefaults = (config, defaults) => Object.fromEntries(Object.entries(config ?? {}).filter(([key, value]) => !same(value, defaults[key])))

/**
 * The config to store for this plugin's row after a save.
 *
 * The host stores the whole returned config as the profile's override, in place of the config the
 * plugin ships. Returning everything would freeze every setting at today's value, so a later
 * version's new defaults would never reach this profile. Only what differs from the plugin's
 * built-in defaults is kept (the plugin fills in the rest when it starts). When nothing differs
 * from what the profile would get without an override, the inherited config is returned as it is,
 * which makes the host remove the override.
 */
export function nextConfig(current, inherited, values, defaults) {
  const next = withoutDefaults({ ...current, ...values }, defaults)
  return same(next, withoutDefaults(inherited, defaults)) ? inherited : next
}

const BODY_MAX_BYTES = 16 * 1024

function writeJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(body))
}

async function readJson(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > BODY_MAX_BYTES) throw new Error('body too large')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

/** This plugin's row among the rows the config editor can change. */
function ownEntry(ctx, editor) {
  const entries = editor.entries()
  const own = ctx.fiber?.entry
  return entries.find(entry => entry === own) ?? entries.find(entry => entry?.options?.name === PACKAGE_NAME)
}

/**
 * Register the settings route on the host's web server, if there is one. A host without a web
 * server (a headless run) has no settings page and nothing is registered.
 * @param {object} ctx host plugin context
 * @param {{ config: object, defaults: object, version: string, log: (event: string, detail?: object) => void }} options
 */
export function installSettings(ctx, options) {
  if (!ctx) return
  // The web server may start after this plugin: register when it is there, and again if it restarts.
  if (typeof ctx.inject === 'function') {
    try { ctx.inject(['webServer'], webCtx => installRoute(webCtx, ctx, options)) } catch (error) {
      options.log('settings-route-failed', { message: String(error?.message ?? error).slice(0, 300) })
    }
    return
  }
  if (typeof ctx.get === 'function') installRoute(ctx, ctx, options)
}

/**
 * @param {object} webCtx context in which the web server is available
 * @param {object} ctx this plugin's own context (its row is what a save changes)
 */
function installRoute(webCtx, ctx, { config, defaults, version, log }) {
  const webServer = webCtx.webServer ?? (typeof webCtx.get === 'function' ? webCtx.get('webServer') : undefined)
  if (!webServer || typeof webServer.register !== 'function') return

  const state = () => {
    const editor = ctx.get('configEditor')
    let writable = false
    try { writable = Boolean(editor && ownEntry(ctx, editor)) } catch { writable = false }
    return { ok: true, version, fields: FIELDS, values: readValues(config), defaults: readValues(defaults), writable }
  }

  const save = async (body) => {
    const checked = checkValues(body?.values)
    if (checked.error) return { status: 400, body: { ok: false, ...checked.error } }
    const editor = ctx.get('configEditor')
    const entry = editor ? ownEntry(ctx, editor) : undefined
    if (!entry) return { status: 409, body: { ok: false, code: 'not-writable' } }
    try {
      await editor.edit(entry, (current, inherited) => nextConfig(current, inherited, checked.values, defaults))
    } catch (error) {
      log('settings-save-failed', { message: String(error?.message ?? error).slice(0, 300) })
      return { status: 409, body: { ok: false, code: 'save-failed', message: String(error?.message ?? error).slice(0, 300) } }
    }
    log('settings-saved', { settings: Object.keys(checked.values) })
    return { status: 200, body: { ok: true, values: checked.values } }
  }

  const install = () => {
    // A route left behind by a previous load of this plugin would make register() fail.
    for (const table of [webServer.exact, webServer.prefixes]) {
      if (table && typeof table.delete === 'function' && table.has(SETTINGS_PATH)) table.delete(SETTINGS_PATH)
    }
    return webServer.register({
      kind: 'exact',
      path: SETTINGS_PATH,
      handler: (req, res) => {
        if (req.method === 'GET') return writeJson(res, 200, state())
        if (req.method !== 'POST') return writeJson(res, 405, { ok: false, code: 'bad-method' })
        void readJson(req)
          .then(save, () => ({ status: 400, body: { ok: false, code: 'bad-body' } }))
          .then(result => writeJson(res, result.status, result.body))
          .catch(error => writeJson(res, 500, { ok: false, code: 'internal', message: String(error?.message ?? error).slice(0, 300) }))
      },
    })
  }

  try {
    if (typeof webCtx.effect === 'function') webCtx.effect(install, 'agent-loop-guard: settings route')
    else {
      const dispose = install()
      if (typeof dispose === 'function' && typeof webCtx.on === 'function') webCtx.on('dispose', dispose)
    }
  } catch (error) {
    log('settings-route-failed', { message: String(error?.message ?? error).slice(0, 300) })
  }
}
