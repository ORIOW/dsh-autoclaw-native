/**
 * dsh-autoclaw-native unit tests — zero quota, zero backend.
 *
 * No real app-server is spawned and no prompt is sent. The transport/env/map
 * functions are pure; the host-half route is loaded from a copy of the real
 * lib with stubs for the two asar-only packages.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { after } from 'node:test'
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  DEFAULT_AUTO_CLAW_ROOT,
  AppServerBackend,
  autoClawEntryCandidates,
  buildBackendEnv,
  loadSessionMap,
  nodeBinaryCandidates,
  resolveAppServerEntry,
  runAppServerPrompt,
  saveSessionMap,
  sessionMapPath,
} from '../lib/auto-server.js'
import { readModelCatalog, resolveModelSelection } from '../lib/models.js'
import {
  AutoClawAppServerSubagentProvider,
  AUTOCLAW_APP_SERVER_PROVIDER_NAME,
  AUTOCLAW_ASK_TOOL_NAME,
  promptText,
  toAutoClawResult,
} from '../lib/auto-provider.js'
import { collectStatus, resolveStatusPaths } from '../lib/status.js'

const WIN_ENTRY = 'C:\\Users\\A005490\\AppData\\Local\\Programs\\AutoClaw2\\resources\\vendor\\zcode\\zcode.cjs'
const WIN_BUILTIN = 'C:\\Users\\A005490\\AppData\\Local\\Programs\\AutoClaw2\\resources\\vendor\\zcode\\provider\\zcode-builtin.json'
const WIN_NODE = 'C:\\Users\\A005490\\AppData\\Local\\Programs\\AutoClaw2\\resources\\vendor\\node\\node.exe'

// ---- discovery / env ------------------------------------------------------

test('buildBackendEnv sets the three AutoClaw env values by default', () => {
  const env = buildBackendEnv(
    WIN_ENTRY,
    { platform: 'win32', home: 'C:\\Users\\tester', env: {} },
    { exists: () => true },
  )
  assert.equal(env.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE, WIN_BUILTIN)
  assert.equal(env.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE, 'C:\\Users\\tester\\.zcode\\v2\\provider_config.json')
  assert.equal(env.ZCODE_APP_VERSION, '2.6.0')
})

test('buildBackendEnv honours Config overrides for all three keys', () => {
  const env = buildBackendEnv(
    '/ignored',
    {
      platform: 'win32',
      home: 'C:\\Users\\tester',
      env: {},
      autoClawRoot: 'D:\\AC',
      builtinProviderFile: 'D:\\ac-builtin.json',
      personalProviderFile: 'D:\\personal.json',
      appVersion: '9.9.9',
    },
    { exists: (p) => p === 'D:\\ac-builtin.json' || p === 'D:\\personal.json' },
  )
  assert.equal(env.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE, 'D:\\ac-builtin.json')
  assert.equal(env.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE, 'D:\\personal.json')
  assert.equal(env.ZCODE_APP_VERSION, '9.9.9')
})

test('the Node candidate list starts with AutoClaw bundled Node', () => {
  const candidates = nodeBinaryCandidates({ platform: 'win32', env: { ProgramFiles: 'C:\\Program Files' } })
  assert.equal(candidates[0], WIN_NODE)
  assert.equal(new Set(candidates).size, candidates.length, 'no duplicate candidates')
  const pinned = nodeBinaryCandidates({ platform: 'win32', env: { ZCODE_NODE: 'Z:\\node.exe' } })
  assert.equal(pinned[0], 'Z:\\node.exe', 'an explicit node override wins')
})

test('the entry resolves under AutoClaw root, and an explicit path overrides it', () => {
  assert.equal(autoClawEntryCandidates({ platform: 'win32' })[0], WIN_ENTRY)
  const resolved = resolveAppServerEntry(
    { platform: 'win32' },
    { exists: (candidate) => candidate === WIN_ENTRY },
  )
  assert.equal(resolved.entryPath, WIN_ENTRY)
  const explicit = resolveAppServerEntry(
    { platform: 'win32', entryPath: 'D:\\other\\zcode.cjs' },
    { exists: () => true },
  )
  assert.equal(explicit.entryPath, 'D:\\other\\zcode.cjs')
  assert.throws(
    () => resolveAppServerEntry({ platform: 'win32' }, { exists: () => false }),
    (error) => error.code === 'app-server-not-found' && /searched/.test(error.message),
  )
})

test('DEFAULT_AUTO_CLAW_ROOT is the measured install root', () => {
  assert.equal(DEFAULT_AUTO_CLAW_ROOT, 'C:\\Users\\A005490\\AppData\\Local\\Programs\\AutoClaw2')
})

// ---- session map: independent namespace -----------------------------------

test('the session map uses its own namespace, not ZCode\'s', () => {
  const path = sessionMapPath('C:\\Users\\tester')
  assert.match(path, /dsh-autoclaw-native/)
  assert.match(path, /auto-session-map\.json$/)
  assert.doesNotMatch(path, /dsh-zcode-native/)
})

test('the session map round-trips and is written atomically', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ac-map-'))
  const file = join(dir, 'auto-session-map.json')
  const map = { '/w/one': { sessionId: 's1', createdAt: 1, updatedAt: 2 } }
  saveSessionMap(map, file)
  assert.deepEqual(loadSessionMap(file), { ok: true, map })
  assert.deepEqual(readdirSync(dir), ['auto-session-map.json'], 'no temp file left behind')
  rmSync(dir, { recursive: true, force: true })
})

test('a missing or broken session map degrades instead of throwing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ac-map-'))
  assert.deepEqual(loadSessionMap(join(dir, 'nope.json')), { ok: true, map: {} })
  const broken = join(dir, 'broken.json')
  writeFileSync(broken, '{ not json', 'utf8')
  const loaded = loadSessionMap(broken)
  assert.equal(loaded.ok, false)
  assert.match(loaded.error, /not valid JSON/)
  rmSync(dir, { recursive: true, force: true })
})

// ---- status shape ---------------------------------------------------------

test('status paths are derived from the configured root', () => {
  const paths = resolveStatusPaths({ platform: 'win32', autoClawRoot: 'D:\\AC' }, { env: {} })
  assert.equal(paths.entry, 'D:\\AC\\resources\\vendor\\zcode\\zcode.cjs')
  assert.equal(paths.builtin, 'D:\\AC\\resources\\vendor\\zcode\\provider\\zcode-builtin.json')
  assert.equal(paths.node, 'D:\\AC\\resources\\vendor\\node\\node.exe')
  assert.equal(paths.appVersion, '2.6.0')
})

test('collectStatus reports the expected shape without spawning a backend', () => {
  const snapshot = collectStatus({ platform: 'win32' }, { exists: () => true, env: {} })
  for (const key of ['at', 'root', 'entry', 'node', 'builtin', 'personal', 'appVersion', 'backend']) {
    assert.ok(key in snapshot, `missing status key: ${key}`)
  }
  assert.equal(snapshot.entryExists, true)
  assert.equal(snapshot.nodeOk, true)
  assert.equal(snapshot.builtinExists, true)
  assert.equal(snapshot.backend.state, 'idle', 'no backend was created by the status read')
})

// ---- provider (pure, with an injected dispatch kernel) --------------------

test('promptText converts content blocks to one text prompt', () => {
  assert.equal(promptText([{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }]), 'a\n\nb')
  assert.equal(promptText('  hi  '), 'hi')
  assert.match(promptText([{ type: 'image', data: 'x' }]), /non-text prompt block/)
})

test('toAutoClawResult maps the three outcomes', () => {
  assert.equal(toAutoClawResult({ status: 'ok', text: 'answer' }, 1000).stopReason, 'completed')
  assert.equal(toAutoClawResult({ status: 'aborted' }, 1000).stopReason, 'aborted')
  assert.equal(toAutoClawResult({ status: 'timeout-summary', summary: 'partial' }, 1000).stopReason, 'completed')
  assert.equal(toAutoClawResult({ status: 'timeout-summary', summary: '' }, 1000).stopReason, 'error')
})

test('the provider dispatches through the injected kernel with no real backend', async () => {
  const seen = []
  const provider = new AutoClawAppServerSubagentProvider(AUTOCLAW_APP_SERVER_PROVIDER_NAME, {
    runAppServer: async (request) => {
      seen.push(request)
      return { status: 'ok', text: 'fake answer' }
    },
  })
  const handle = provider.start({ prompt: [{ type: 'text', text: 'do it' }], cwd: 'D:\\work' })
  const result = await handle.result
  assert.equal(result.stopReason, 'completed')
  assert.deepEqual(result.output, [{ type: 'text', text: 'fake answer' }])
  assert.equal(seen[0].workspacePath, 'D:\\work')
  assert.equal(seen[0].prompt, 'do it')
  assert.equal(provider.capabilities.agentOptions, false)
  assert.equal(provider.inheritsParentContext, false)
})

// ---- host route: loopback-only (loaded from a stubbed copy of index.js) ----

const HERE = dirname(fileURLToPath(import.meta.url))
const SRC = join(HERE, '..', 'lib')
const ROOT = mkdtempSync(join(tmpdir(), `ac-host-${process.pid}-`))
mkdirSync(join(ROOT, 'lib'), { recursive: true })
for (const pkg of ['schemastery', 'dsh-tools']) {
  mkdirSync(join(ROOT, 'node_modules', '@deepseek-ai', pkg), { recursive: true })
}
writeFileSync(
  join(ROOT, 'node_modules', '@deepseek-ai', 'schemastery', 'package.json'),
  JSON.stringify({ name: '@deepseek-ai/schemastery', version: '0.0.0-stub', type: 'module', exports: { '.': './index.js' } }),
)
writeFileSync(
  join(ROOT, 'node_modules', '@deepseek-ai', 'schemastery', 'index.js'),
  `const chain = () => { const o = {}; o.default = (v) => { o._d = v; return o }; o.description = () => o; return o }
export default { object: (shape) => ({ shape }), number: chain, string: chain, boolean: chain }`,
)
writeFileSync(
  join(ROOT, 'node_modules', '@deepseek-ai', 'dsh-tools', 'package.json'),
  JSON.stringify({ name: '@deepseek-ai/dsh-tools', version: '0.0.0-stub', type: 'module', exports: { '.': './index.js' } }),
)
writeFileSync(
  join(ROOT, 'node_modules', '@deepseek-ai', 'dsh-tools', 'index.js'),
  `export function defineTool(options) {
  if (!options || typeof options.name !== 'string' || !options.name) throw new Error('name required')
  if (typeof options.execute !== 'function') throw new Error('execute required')
  if (!options.output || typeof options.output.render !== 'function') throw new Error('output.render required')
  return options
}`,
)
writeFileSync(join(ROOT, 'package.json'), JSON.stringify({ name: 'ac-host-test', type: 'module', private: true }))
for (const file of ['index.js', 'auto-server.js', 'auto-provider.js', 'status.js', 'models.js']) {
  copyFileSync(join(SRC, file), join(ROOT, 'lib', file))
}
const hostMod = await import(pathToFileURL(join(ROOT, 'lib', 'index.js')).href)
after(() => rmSync(ROOT, { recursive: true, force: true }))

function fakeCtx(config = {}) {
  const routes = []
  const subagents = {
    providers: [],
    activations: [],
    registerProvider(provider) { this.providers.push(provider); return () => {} },
    async startActivation(spec) { this.activations.push(spec); return { childId: 'ac-test-child' } },
  }
  const tools = {
    definitions: [],
    register(definition) { this.definitions.push(definition); return () => {} },
  }
  const ctx = {
    routes,
    subagents,
    tools,
    inject(deps, cb) {
      if (deps.includes('webServer')) {
        cb({ webServer: { register(route) { routes.push(route); return () => {} } } })
      } else {
        cb({ subagents, tools })
      }
    },
    effect(fn) { fn(); return () => {} },
  }
  hostMod.apply(ctx, config)
  return ctx
}

async function callRoute(route, remoteAddress) {
  let status = 0
  let body = ''
  const res = {
    writableEnded: false,
    writeHead(s) { status = s },
    end(payload) { body = payload ?? ''; this.writableEnded = true },
    on() { return this },
  }
  await route.handler({ method: 'GET', socket: { remoteAddress } }, res)
  return { status, body }
}

test('the status route rejects non-loopback callers', async () => {
  const ctx = fakeCtx()
  const route = ctx.routes.find((r) => r.path === '/plugins/dsh-autoclaw-native/status')
  assert.ok(route, 'the status route was registered')
  const blocked = await callRoute(route, '192.168.1.20')
  assert.equal(blocked.status, 403)
  assert.match(blocked.body, /loopback only/)
})

test('the status route answers a loopback caller with valid JSON', async () => {
  const ctx = fakeCtx()
  const route = ctx.routes.find((r) => r.path === '/plugins/dsh-autoclaw-native/status')
  const ok = await callRoute(route, '127.0.0.1')
  assert.equal(ok.status, 200)
  const snapshot = JSON.parse(ok.body)
  assert.equal(snapshot.backend.state, 'idle')
  assert.equal(snapshot.appVersion, '2.6.0')
})

test('the provider and the autoclaw_ask tool are registered', () => {
  const ctx = fakeCtx()
  assert.deepEqual(ctx.subagents.providers.map((p) => p.name), [AUTOCLAW_APP_SERVER_PROVIDER_NAME])
  assert.deepEqual(ctx.tools.definitions.map((d) => d.name), [AUTOCLAW_ASK_TOOL_NAME])
})

// ---- models (Part B) ------------------------------------------------------

const FAKE_SECRET = 'SECRET_SHOULD_NEVER_APPEAR'
const MODEL_DIR = mkdtempSync(join(tmpdir(), 'ac-models-'))
const ACCOUNT_RUNTIME = join(MODEL_DIR, 'accounts', 'hash-one', 'runtime')
mkdirSync(join(ACCOUNT_RUNTIME, 'model-catalog'), { recursive: true })
const BUILTIN_FILE = join(MODEL_DIR, 'zcode-builtin.json')
writeFileSync(join(ACCOUNT_RUNTIME, 'model-catalog', 'remote-snapshot.json'), JSON.stringify({
  schemaVersion: 1,
  refreshedAt: 12345,
  // A credential-looking field must never survive into the catalog shape.
  apiKey: FAKE_SECRET,
  models: [
    { id: 'zai_glm-5.3-flash', name: 'GLM-5.3-Flash', reasoningLevels: ['low', 'high', 'max'] },
    { id: 'zai_auto', name: 'Auto', reasoningLevels: [] },
  ],
}))
writeFileSync(BUILTIN_FILE, JSON.stringify({
  config: {
    modelConfigRules: {
      modelRules: [{
        modelMatch: '.*',
        config: { optionSpecs: { reasoningLevel: { values: ['disabled', 'enabled'] } } },
      }],
    },
  },
}))
after(() => rmSync(MODEL_DIR, { recursive: true, force: true }))
const modelOptions = { autoClawUserData: MODEL_DIR, builtinProviderFile: BUILTIN_FILE }
const modelDeps = { readSelectedModel: () => 'zai_glm-5.3-flash' }

test('readModelCatalog reads the GUI snapshot and never leaks a credential', async () => {
  const catalog = await readModelCatalog(modelOptions, modelDeps)
  assert.equal(catalog.source, 'gui')
  assert.deepEqual(catalog.models.map((m) => m.id), ['zai_glm-5.3-flash', 'zai_auto'])
  assert.equal(catalog.models[0].name, 'GLM-5.3-Flash')
  assert.equal(catalog.selectedModelId, 'zai_glm-5.3-flash')
  assert.equal(catalog.selectedSource, 'sqlite')
  assert.equal(JSON.stringify(catalog).includes(FAKE_SECRET), false)
})

test('resolveModelSelection builds the exact setModel selection', async () => {
  assert.deepEqual(
    await resolveModelSelection('zai_glm-5.3-flash', modelOptions, modelDeps),
    { providerId: 'zai-standard-api', modelId: 'zai_glm-5.3-flash', options: { reasoningLevel: 'low' } },
  )
  assert.deepEqual(
    await resolveModelSelection('other/ModelX', modelOptions, modelDeps),
    { providerId: 'other', modelId: 'ModelX', options: { reasoningLevel: 'disabled' } },
  )
  assert.equal(await resolveModelSelection('', modelOptions, modelDeps), null)
})

test('ensureModel calls session/setModel once, then no-ops for the same selection', async () => {
  const backend = new AppServerBackend({})
  const calls = []
  const server = { request: async (method, params) => { calls.push({ method, params }); return {} } }
  const selection = { providerId: 'p', modelId: 'm' }
  await backend.ensureModel(server, 's1', selection)
  await backend.ensureModel(server, 's1', selection)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].method, 'session/setModel')
  assert.deepEqual(calls[0].params, { sessionId: 's1', model: selection })
  await backend.ensureModel(server, 's1', { providerId: 'p', modelId: 'other' })
  assert.equal(calls.length, 2)
})

test('ensureModel surfaces a setModel failure', async () => {
  const backend = new AppServerBackend({})
  const server = { request: async () => ({ error: { message: 'bad model' } }) }
  await assert.rejects(
    () => backend.ensureModel(server, 's1', { providerId: 'p', modelId: 'm' }),
    (error) => error.code === 'app-session-set-model-failed' && /bad model/.test(error.message),
  )
})

test('runAppServerPrompt applies a model only when one was requested', async () => {
  const applied = []
  const backend = {
    requireServer: async () => ({
      request: async () => ({ error: { message: 'stop-after-setup' } }),
      on: () => () => {},
    }),
    sessionFor: async () => ({ sessionId: 's1', created: false }),
    ensureModel: async (_server, sessionId, selection) => { applied.push({ sessionId, selection }) },
  }
  await assert.rejects(
    () => runAppServerPrompt({ workspacePath: '/w', prompt: 'hi', backend }),
    /session\/send failed/,
  )
  assert.equal(applied.length, 0, 'no model means no setModel call')
  await assert.rejects(
    () => runAppServerPrompt({
      workspacePath: '/w', prompt: 'hi', model: 'GLM-4.7-Flash', backend,
      backendOptions: modelOptions,
    }),
    /session\/send failed/,
  )
  assert.equal(applied.length, 1)
  assert.equal(applied[0].sessionId, 's1')
  assert.equal(applied[0].selection.modelId, 'GLM-4.7-Flash')
})

test('GET /models is loopback-only and never returns the apiKey', async () => {
  const ctx = fakeCtx(modelOptions)
  const route = ctx.routes.find((r) => r.path === '/plugins/dsh-autoclaw-native/models')
  assert.ok(route, 'the /models route was registered')
  const blocked = await callRoute(route, '10.0.0.5')
  assert.equal(blocked.status, 403)
  const ok = await callRoute(route, '127.0.0.1')
  assert.equal(ok.status, 200)
  assert.equal(ok.body.includes(FAKE_SECRET), false)
  const body = JSON.parse(ok.body)
  assert.deepEqual(body.models.map((m) => m.id), ['zai_glm-5.3-flash', 'zai_auto'])
  assert.equal(body.source, 'gui')
})
