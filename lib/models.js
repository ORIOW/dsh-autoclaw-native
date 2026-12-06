/**
 * dsh-autoclaw-native — GUI model catalog + selection resolution.
 *
 * The sidebar list is the AutoClaw **GUI** catalog, not the personal provider
 * table: `<AutoClaw userData>/accounts/<hash>/runtime/model-catalog/remote-snapshot.json`
 * (`models[]`, refreshed by the GUI from the server). The GUI's currently
 * selected model is read from that account's `runtime.sqlite`:
 * `model_connections.active = 1` → `model` (measured 2026-12-04).
 *
 * All reads are read-only. Nothing under the AutoClaw profile is modified.
 * No credential (personal `provider_config.json` has `access.apiKey`) is ever
 * exposed through this module's return values.
 *
 * @module dsh-autoclaw-native/models
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { homedir, platform as osPlatform } from 'node:os'
import { join, posix as pathPosix, win32 as pathWin32 } from 'node:path'

const DEFAULT_ROOT = 'C:\\Users\\A005490\\AppData\\Local\\Programs\\AutoClaw2'
const DEFAULT_BUILTIN_REL = ['resources', 'vendor', 'zcode', 'provider', 'zcode-builtin.json']
const DEFAULT_PROVIDER_ID = 'zai-standard-api'
const SNAPSHOT_REL = ['runtime', 'model-catalog', 'remote-snapshot.json']

function joinFor(platform) {
  return platform === 'win32' ? pathWin32.join : pathPosix.join
}

function readConfig(file, deps) {
  const raw = (deps.readFile ?? readFileSync)(file, 'utf8')
  const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw
  if (!parsed || typeof parsed !== 'object') throw new Error(`invalid model config: ${file}`)
  return parsed
}

/** Where the GUI keeps its per-account runtime data. */
export function guiUserDataPath(options = {}, deps = {}) {
  if (typeof options.autoClawUserData === 'string' && options.autoClawUserData) {
    return options.autoClawUserData
  }
  const env = deps.env ?? process.env
  const platform = deps.platform ?? osPlatform()
  const home = deps.home ?? homedir()
  if (env.ZWORK_USER_DATA) return env.ZWORK_USER_DATA
  if (platform === 'win32') {
    return join(env.APPDATA ?? join(home, 'AppData', 'Roaming'), 'AutoClaw-official')
  }
  if (platform === 'darwin') return join(home, 'Library', 'Application Support', 'AutoClaw-official')
  return join(env.XDG_CONFIG_HOME ?? join(home, '.config'), 'AutoClaw-official')
}

/** Account hashes, newest runtime first (the logged-in account wins). */
export function accountRuntimeDirs(options = {}, deps = {}) {
  const accounts = joinFor(deps.platform ?? osPlatform())(guiUserDataPath(options, deps), 'accounts')
  let entries
  try {
    entries = (deps.readdir ?? readdirSync)(accounts, { withFileTypes: true })
  } catch {
    return []
  }
  const dirs = entries
    .filter((entry) => entry.isDirectory?.() ?? true)
    .map((entry) => join(accounts, entry.name))
    .filter((dir) => {
      try { return Boolean((deps.stat ?? statSync)(join(dir, 'runtime')).isDirectory?.()) } catch { return false }
    })
  dirs.sort((a, b) => {
    try { return (deps.stat ?? statSync)(b).mtimeMs - (deps.stat ?? statSync)(a).mtimeMs } catch { return 0 }
  })
  return dirs
}

/** Read the GUI's refreshed model snapshot from the newest usable account. */
export function readRemoteSnapshot(options = {}, deps = {}) {
  for (const runtime of accountRuntimeDirs(options, deps)) {
    const file = joinFor(deps.platform ?? osPlatform())(runtime, ...SNAPSHOT_REL)
    try {
      const parsed = readConfig(file, deps)
      if (Array.isArray(parsed.models)) return { parsed, runtimeDir: runtime, file }
    } catch {
      // This account has no snapshot (or an unreadable one) — try the next.
    }
  }
  return null
}

/**
 * The GUI's currently selected model id from `runtime.sqlite`.
 *
 * Recon: `model_connections.active = 1` → `model` (e.g. `zai_glm-5.3-flash`).
 * `deps.readSelectedModel` is a test seam; in production `node:sqlite` is
 * imported lazily so a Node without it degrades instead of crashing load.
 *
 * @returns {Promise<string|null>}
 */
export async function readSelectedModelId(runtimeDir, deps = {}) {
  if (typeof deps.readSelectedModel === 'function') {
    return deps.readSelectedModel(runtimeDir)
  }
  const file = joinFor(deps.platform ?? osPlatform())(runtimeDir, 'runtime', 'runtime.sqlite')
  try {
    const { DatabaseSync } = await import('node:sqlite')
    const db = new DatabaseSync(file, { readOnly: true })
    try {
      const row = db.prepare('SELECT model FROM model_connections WHERE active = 1 LIMIT 1').get()
      return typeof row?.model === 'string' && row.model ? row.model : null
    } finally {
      db.close()
    }
  } catch {
    return null
  }
}

/**
 * The sidebar model catalog, from the GUI (read-only, at request time).
 *
 * @returns {{models:Array<{id:string,name:string,reasoningLevels:string[],contextWindow:number|null,maxTokens:number|null}>, selectedModelId:string|null, selectedSource:'sqlite'|'unavailable', source:'gui', refreshedAt:number|null}}
 *   Only model metadata — no credentials, no account hash, no file paths.
 */
export async function readModelCatalog(options = {}, deps = {}) {
  const snapshot = readRemoteSnapshot(options, deps)
  if (!snapshot) {
    return {
      models: [], selectedModelId: null, selectedSource: 'unavailable',
      source: 'gui', refreshedAt: null,
    }
  }
  const models = []
  for (const item of snapshot.parsed.models) {
    if (!item || typeof item.id !== 'string' || !item.id) continue
    const entry = {
      id: item.id,
      name: typeof item.name === 'string' && item.name ? item.name : item.id,
      reasoningLevels: Array.isArray(item.reasoningLevels)
        ? item.reasoningLevels.filter((value) => typeof value === 'string') : [],
      contextWindow: Number.isFinite(item.contextWindow) ? item.contextWindow : null,
      maxTokens: Number.isFinite(item.maxTokens) ? item.maxTokens : null,
    }
    models.push(entry)
  }
  const selectedModelId = await readSelectedModelId(snapshot.runtimeDir, deps)
  return {
    models,
    selectedModelId,
    selectedSource: selectedModelId ? 'sqlite' : 'unavailable',
    source: 'gui',
    refreshedAt: Number.isFinite(snapshot.parsed.refreshedAt) ? snapshot.parsed.refreshedAt : null,
  }
}

/** Builtin regex rules → reasoning levels (fallback for non-GUI model names). */
export function reasoningLevelsFor(modelId, options = {}, deps = {}) {
  let parsed
  try {
    const file = typeof options.builtinProviderFile === 'string' && options.builtinProviderFile
      ? options.builtinProviderFile
      : joinFor(deps.platform ?? osPlatform())(
        typeof options.autoClawRoot === 'string' && options.autoClawRoot
          ? options.autoClawRoot : DEFAULT_ROOT,
        ...DEFAULT_BUILTIN_REL,
      )
    parsed = readConfig(file, deps)
  } catch {
    return []
  }
  const rules = parsed?.config?.modelConfigRules?.modelRules
  if (!Array.isArray(rules)) return []
  let values = []
  for (const rule of rules) {
    const match = rule?.modelMatch
    if (typeof match !== 'string') continue
    let matched = false
    try { matched = new RegExp(match, 'i').test(modelId) } catch { matched = false }
    if (!matched) continue
    const candidates = rule?.config?.optionSpecs?.reasoningLevel?.values
    if (Array.isArray(candidates) && candidates.length > 0) {
      values = candidates.filter((value) => typeof value === 'string')
    }
  }
  return values
}

/**
 * Build the `session/setModel` selection for a requested model.
 *
 * GUI ids are passed through verbatim (recon: neither `zai_*` ids nor their
 * display names are in the headless app-server's provider registry under any
 * provider id tried — the backend reports the error, it is not hidden here).
 * Reasoning levels come from the GUI catalog when available, else the builtin
 * regex rules.
 *
 * @returns {{providerId:string, modelId:string, options?:{reasoningLevel:string}}|null}
 */
export async function resolveModelSelection(model, options = {}, deps = {}) {
  const name = typeof model === 'string' ? model.trim() : ''
  if (!name) return null

  let providerId = ''
  let modelId = name
  const slash = name.indexOf('/')
  if (slash > 0 && slash < name.length - 1) {
    providerId = name.slice(0, slash)
    modelId = name.slice(slash + 1)
  } else {
    try {
      const catalog = await readModelCatalog(options, deps)
      const match = catalog.models.find((entry) => entry.id === name || entry.name === name)
      if (match) modelId = match.id
    } catch {
      // Catalog unavailable — pass the name through and let the backend judge.
    }
  }
  if (!providerId) providerId = DEFAULT_PROVIDER_ID

  const selection = { providerId, modelId }
  let levels = []
  try {
    const catalog = await readModelCatalog(options, deps)
    const match = catalog.models.find((entry) => entry.id === modelId || entry.name === modelId)
    if (match?.reasoningLevels?.length) levels = match.reasoningLevels
  } catch {
    /* fall back to builtin rules */
  }
  if (!levels.length) levels = reasoningLevelsFor(modelId, options, deps)
  if (levels.length > 0) selection.options = { reasoningLevel: levels[0] }
  return selection
}
