// Unit checks for the settings page: the host route (lib/settings.js) and the browser half
// (client.js, loaded with a stand-in module loader and a stand-in React). Run: node test/unit-settings.mjs
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import { EventEmitter } from 'node:events'
import { apply, DEFAULTS, VERSION } from '../index.js'
import { FIELDS, PACKAGE_NAME, SETTINGS_PATH, checkValues, installSettings, nextConfig, readValues } from '../lib/settings.js'

let passed = 0
async function check(label, fn) {
  try { await fn(); passed++; console.log('ok   ', label) } catch (error) { console.log('FAIL ', label, '\n     ', error.message); process.exitCode = 1 }
}

// ---- host half ----

function fakeHost({ editor = true, failWith, inject = true, late = false } = {}) {
  const routes = new Map()
  const edits = []
  const entry = { options: { id: 'agent-loop-guard', name: PACKAGE_NAME } }
  const services = {
    webServer: {
      exact: routes,
      register(route) { if (routes.has(route.path)) throw new Error('duplicate route'); routes.set(route.path, route); return () => routes.delete(route.path) },
    },
    configEditor: editor ? {
      entries: () => [{ options: { id: 'other', name: 'x' } }, entry],
      async edit(target, change) { if (failWith) throw new Error(failWith); edits.push({ target, next: change({ phraseCount: 14, maxRethinks: 2, keep: 'me' }, { phraseCount: 14, maxRethinks: 2 }) }) },
    } : undefined,
  }
  const disposers = []
  const ctx = {
    get: name => services[name],
    effect(fn) { const dispose = fn(); disposers.push(dispose); return dispose },
  }
  // The real host calls back once the service is there; `late` holds the callback until the test releases it.
  const waiting = []
  if (inject) ctx.inject = (names, callback) => { late ? waiting.push(callback) : callback({ webServer: services.webServer, effect: ctx.effect }) }
  ctx.release = () => waiting.splice(0).forEach(callback => callback({ webServer: services.webServer, effect: ctx.effect }))
  return { ctx, routes, edits, entry, disposers }
}

function call(route, method, body) {
  return new Promise((resolve) => {
    const req = new EventEmitter()
    req.method = method
    req[Symbol.asyncIterator] = async function* () { if (body !== undefined) yield Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)) }
    const res = { writeHead(status) { this.status = status }, end(text) { resolve({ status: this.status, body: JSON.parse(text) }) } }
    route.handler(req, res)
  })
}

const install = (host, config = { ...DEFAULTS }) => {
  const logs = []
  installSettings(host.ctx, { config, defaults: DEFAULTS, version: VERSION, log: (event, detail) => logs.push({ event, ...detail }) })
  return logs
}

await check('checkValues: accepts each setting within its limits and refuses everything else', () => {
  assert.deepEqual(checkValues({ enabled: false, phraseCount: 14, dropReasoningOverChars: 0 }), { values: { enabled: false, phraseCount: 14, dropReasoningOverChars: 0 } })
  assert.equal(checkValues({ phraseCount: 4 }).error.code, 'out-of-range')
  assert.equal(checkValues({ phraseCount: 14.5 }).error.code, 'out-of-range')
  assert.equal(checkValues({ phraseCount: '14' }).error.code, 'out-of-range')
  assert.equal(checkValues({ maxRethinks: 6 }).error.field, 'maxRethinks')
  assert.equal(checkValues({ enabled: 1 }).error.code, 'not-boolean')
  assert.equal(checkValues({ logFile: 'x' }).error.code, 'unknown-setting')
  assert.equal(checkValues({}).error.code, 'bad-body')
  assert.equal(checkValues(null).error.code, 'bad-body')
  assert.equal(checkValues([1]).error.code, 'bad-body')
})

await check('every setting on the page exists in DEFAULTS and its default is inside its limits', () => {
  for (const field of FIELDS) {
    assert.ok(field.key in DEFAULTS, field.key)
    assert.equal(checkValues({ [field.key]: DEFAULTS[field.key] }).error, undefined, field.key)
  }
  assert.equal(DEFAULTS.phraseCount, 14)
})

await check('GET returns the running values, the defaults, the limits and whether saving is possible', async () => {
  const host = fakeHost()
  install(host, { ...DEFAULTS, phraseCount: 20, enabled: false })
  const { status, body } = await call(host.routes.get(SETTINGS_PATH), 'GET')
  assert.equal(status, 200)
  assert.equal(body.version, VERSION)
  assert.equal(body.values.phraseCount, 20)
  assert.equal(body.values.enabled, false)
  assert.deepEqual(body.defaults, readValues(DEFAULTS))
  assert.deepEqual(body.fields.map(field => field.key), FIELDS.map(field => field.key))
  assert.equal(body.writable, true)
})

await check('POST writes only the sent settings through the config editor, to this plugin\'s row, keeping other keys', async () => {
  const host = fakeHost()
  const logs = install(host)
  const { status, body } = await call(host.routes.get(SETTINGS_PATH), 'POST', { values: { phraseCount: 16, enabled: false } })
  assert.equal(status, 200)
  assert.deepEqual(body, { ok: true, values: { phraseCount: 16, enabled: false } })
  assert.equal(host.edits.length, 1)
  assert.equal(host.edits[0].target, host.entry)
  assert.deepEqual(host.edits[0].next, { phraseCount: 16, keep: 'me', enabled: false }, 'values equal to the built-in defaults are not stored')
  assert.deepEqual(logs, [{ event: 'settings-saved', settings: ['phraseCount', 'enabled'] }])
})

await check('what a save stores: only what differs from the built-in defaults; back at the shipped values the override goes away', () => {
  const shipped = { enabled: true, phraseCount: 14, phraseList: ['let me'], maxStepsPerTurn: 400 }
  assert.deepEqual(nextConfig(shipped, shipped, { phraseCount: 16 }, DEFAULTS), { phraseCount: 16 })
  assert.deepEqual(nextConfig({ phraseCount: 16 }, shipped, { maxStepsPerTurn: 300 }, DEFAULTS), { phraseCount: 16, maxStepsPerTurn: 300 })
  assert.equal(nextConfig({ phraseCount: 16 }, shipped, { phraseCount: 14 }, DEFAULTS), shipped, 'the inherited config itself, so the host removes the override')
  const custom = { ...shipped, errorStreak: 6 }
  assert.deepEqual(nextConfig(custom, custom, { enabled: false }, DEFAULTS), { errorStreak: 6, enabled: false }, 'a non-default value the profile inherits is kept')
  assert.equal(nextConfig({ errorStreak: 6, enabled: false }, custom, { enabled: true }, DEFAULTS), custom)
  assert.deepEqual(nextConfig({ phraseList: ['let me', 'i will'] }, shipped, { phraseCount: 14 }, DEFAULTS), { phraseList: ['let me', 'i will'] })
})

await check('POST with a wrong value changes nothing and names the setting', async () => {
  const host = fakeHost()
  install(host)
  const route = host.routes.get(SETTINGS_PATH)
  assert.deepEqual(await call(route, 'POST', { values: { maxStepsPerTurn: -1 } }), { status: 400, body: { ok: false, code: 'out-of-range', field: 'maxStepsPerTurn' } })
  assert.equal((await call(route, 'POST', { values: { traceFile: '' } })).body.code, 'unknown-setting')
  assert.equal((await call(route, 'POST', 'not json')).body.code, 'bad-body')
  assert.equal((await call(route, 'POST', { phraseCount: 16 })).body.code, 'bad-body')
  assert.equal((await call(route, 'PUT')).status, 405)
  assert.equal(host.edits.length, 0)
})

await check('a refused write is reported with the host\'s reason; no config editor means not writable', async () => {
  const refused = fakeHost({ failWith: 'overridden by a higher layer' })
  const logs = install(refused)
  const answer = await call(refused.routes.get(SETTINGS_PATH), 'POST', { values: { phraseCount: 16 } })
  assert.equal(answer.status, 409)
  assert.equal(answer.body.code, 'save-failed')
  assert.match(answer.body.message, /higher layer/)
  assert.equal(logs[0].event, 'settings-save-failed')

  const bare = fakeHost({ editor: false })
  install(bare)
  assert.equal((await call(bare.routes.get(SETTINGS_PATH), 'GET')).body.writable, false)
  assert.equal((await call(bare.routes.get(SETTINGS_PATH), 'POST', { values: { phraseCount: 16 } })).body.code, 'not-writable')
})

await check('the route replaces one left by an earlier load and is removed on dispose; no web server registers nothing', () => {
  const host = fakeHost()
  host.routes.set(SETTINGS_PATH, { path: SETTINGS_PATH, stale: true })
  install(host)
  assert.equal(host.routes.get(SETTINGS_PATH).stale, undefined)
  host.disposers[0]()
  assert.equal(host.routes.has(SETTINGS_PATH), false)
  installSettings({ get: () => undefined }, { config: DEFAULTS, defaults: DEFAULTS, version: VERSION, log() {} })
  installSettings({}, { config: DEFAULTS, defaults: DEFAULTS, version: VERSION, log() {} })
})

await check('a web server that starts after the plugin still gets the route; a host without ctx.inject is asked directly', () => {
  const late = fakeHost({ late: true })
  install(late)
  assert.equal(late.routes.has(SETTINGS_PATH), false)
  late.ctx.release()
  assert.equal(late.routes.has(SETTINGS_PATH), true)
  const direct = fakeHost({ inject: false })
  install(direct)
  assert.equal(direct.routes.has(SETTINGS_PATH), true)
})

await check('the plugin registers the settings route even when it is switched off', () => {
  const host = fakeHost()
  apply(host.ctx, { enabled: false })
  assert.ok(host.routes.has(SETTINGS_PATH))
})

// ---- browser half ----

/** Load client.js with a stand-in loader and React; `states` are the values useState hands out, in call order. */
function loadClient(states = []) {
  let registered
  let next = 0
  const React = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat() }),
    useState: initial => [next < states.length ? states[next++] : initial, () => undefined],
    useEffect: () => undefined,
    useSyncExternalStore: (subscribe, getSnapshot) => getSnapshot(),
  }
  const sandbox = { window: { __ModuleLoader__: { load(spec) { registered = spec } } }, fetch: () => Promise.reject(new Error('no network in tests')), setTimeout, Date, document: undefined }
  vm.runInNewContext(fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8'), sandbox)
  const plugin = registered.factory(name => { if (name === 'react') return React; throw new Error('unexpected module ' + name) })
  const render = node => {
    if (node === null || node === undefined || typeof node === 'boolean') return ''
    if (typeof node === 'string' || typeof node === 'number') return String(node)
    if (Array.isArray(node)) return node.map(render).join('\n')
    if (typeof node.type === 'function') return render(node.type(node.props))
    return node.children.map(render).join('\n')
  }
  return { registered, plugin, render, React, reset: () => { next = 0 } }
}

const pageState = { ok: true, version: VERSION, fields: FIELDS, values: readValues(DEFAULTS), defaults: readValues(DEFAULTS), writable: true }
const draft = Object.fromEntries(FIELDS.map(field => [field.key, field.type === 'boolean' ? DEFAULTS[field.key] : String(DEFAULTS[field.key])]))
// The host's locale snapshot: { active, locales, revision }.
const localeCtx = id => ({ locale: { getLocale: () => ({ active: id, locales: [], revision: 1 }), subscribe: () => () => undefined, getSnapshot: () => ({ active: id, locales: [], revision: 1 }) } })

await check('client: registers under the package name, in the plugin page\'s settings slot', () => {
  const { registered, plugin } = loadClient()
  assert.equal(registered.id, PACKAGE_NAME)
  assert.deepEqual([...plugin.inject], ['slots', 'locale'])
  const slots = []
  const ctx = {
    effect: () => undefined,
    slots: { inject: (name, fn) => { slots.push({ injected: name }); fn() }, register: (options, component) => { slots.push({ options, component }); return () => undefined } },
  }
  plugin.apply(ctx)
  assert.equal(slots[0].injected, 'plugins.bundle.config')
  assert.deepEqual({ ...slots[1].options }, { name: 'plugins.bundle.config', key: PACKAGE_NAME })
  assert.equal(typeof slots[1].component, 'function')
})

await check('client: English and Chinese texts cover the same keys and every setting on the page', () => {
  const { plugin } = loadClient()
  const { en, zh } = plugin.texts
  assert.deepEqual(Object.keys(en).sort(), Object.keys(zh).sort())
  for (const table of [en, zh]) {
    assert.deepEqual(Object.keys(table.fields).sort(), FIELDS.map(field => field.key).sort())
    for (const [label, hint] of Object.values(table.fields)) assert.ok(label.length > 0 && hint.length > 0)
  }
  for (const key of Object.keys(en)) assert.equal(typeof en[key], typeof zh[key], key)
})

await check('client: the card follows the app language (Chinese for zh*, otherwise English) and shows every setting', () => {
  for (const [id, table, other] of [['en-US', 'en', 'zh'], ['en', 'en', 'zh'], ['zh-CN', 'zh', 'en'], ['zh', 'zh', 'en'], ['ZH-Hant', 'zh', 'en'], ['', 'en', 'zh'], ['ja', 'en', 'zh']]) {
    const client = loadClient([pageState, draft, { kind: 'idle' }, ''])
    const text = client.render(client.React.createElement(client.plugin.SettingsCard, { ctx: localeCtx(id) }))
    const texts = client.plugin.texts
    assert.ok(text.includes(texts[table].title), id)
    assert.ok(text.includes(texts[table].save), id)
    for (const field of FIELDS) {
      assert.ok(text.includes(texts[table].fields[field.key][0]), `${id}: ${field.key}`)
      assert.ok(!text.includes(texts[other].fields[field.key][0]), `${id}: ${field.key} in the other language`)
    }
    assert.ok(!text.includes('undefined'), id)
  }
})

await check('client: a save sends only changed settings and checks only those', () => {
  const { plugin } = loadClient()
  const changes = (edit, current = readValues(DEFAULTS)) => plugin.collectChanges(FIELDS, current, { ...Object.fromEntries(FIELDS.map(field => [field.key, field.type === 'boolean' ? current[field.key] : String(current[field.key])])), ...edit })
  assert.deepEqual({ ...changes({}).values }, {})
  assert.deepEqual({ ...changes({ phraseCount: ' 16 ', enabled: false }).values }, { enabled: false, phraseCount: 16 })
  assert.deepEqual({ ...changes({ phraseCount: '014' }).values }, {}, 'the same number typed differently is no change')
  for (const text of ['4', '101', '-5', '14.5', '1e2', '', 'abc', '99999999999999999999']) assert.equal(changes({ phraseCount: text }).invalid?.key, 'phraseCount', JSON.stringify(text))
  const outside = { ...readValues(DEFAULTS), maxStepsPerTurn: 8000 }
  const result = changes({ recoverMaxTokens: false }, outside)
  assert.equal(result.invalid, undefined, 'a value outside the limits that was not touched does not block the save')
  assert.deepEqual({ ...result.values }, { recoverMaxTokens: false })
  assert.equal(changes({ maxStepsPerTurn: '9000' }, outside).invalid.key, 'maxStepsPerTurn')
})

await check('client: a profile that cannot be changed here gets every control disabled', () => {
  const client = loadClient([{ ...pageState, writable: false }, draft, { kind: 'idle' }, ''])
  const controls = []
  const walk = node => { if (!node || typeof node !== 'object') return; if (Array.isArray(node)) return node.forEach(walk); if (typeof node.type === 'function') return walk(node.type(node.props)); if (['button', 'input'].includes(node.type)) controls.push(node.props.disabled); node.children.forEach(walk) }
  walk(client.React.createElement(client.plugin.SettingsCard, { ctx: localeCtx('en') }))
  assert.equal(controls.length, FIELDS.length + 2)
  assert.ok(controls.every(disabled => disabled === true))
})

await check('client: before the settings arrive it says so, and a read-only profile is told where to change them', () => {
  const loading = loadClient()
  assert.equal(loading.render(loading.React.createElement(loading.plugin.SettingsCard, { ctx: localeCtx('en') })), loading.plugin.texts.en.loading)
  const readOnly = loadClient([{ ...pageState, writable: false }, draft, { kind: 'idle' }, ''])
  assert.ok(readOnly.render(readOnly.React.createElement(readOnly.plugin.SettingsCard, { ctx: localeCtx('zh') })).includes(readOnly.plugin.texts.zh.notWritable))
})

console.log(`\n${passed} checks passed`)
