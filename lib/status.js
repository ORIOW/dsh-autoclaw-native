/**
 * dsh-autoclaw-native — read-only status collector (host side).
 *
 * Reports whether the AutoClaw install is reachable and what the plugin-level
 * app-server backend is doing. Never spawns a backend and never sends a prompt.
 *
 * @module dsh-autoclaw-native/status
 */
import { existsSync } from 'node:fs'
import { cwd as processCwd } from 'node:process'
import { homedir, platform as osPlatform } from 'node:os'
import { posix as pathPosix, win32 as pathWin32 } from 'node:path'
import {
  DEFAULT_APP_VERSION,
  DEFAULT_AUTO_CLAW_ROOT,
  DEFAULT_BUILTIN_RELATIVE_PATH,
  DEFAULT_ENTRY_RELATIVE_PATH,
  nodeBinaryCandidates,
  peekAppServerBackend,
} from './auto-server.js'

/** Resolve the paths a dispatch would use, from Config or the measured defaults. */
export function resolveStatusPaths(config = {}, deps = {}) {
  const platform = config.platform ?? osPlatform()
  const joinFor = platform === 'win32' ? pathWin32.join : pathPosix.join
  const root = typeof config.autoClawRoot === 'string' && config.autoClawRoot
    ? config.autoClawRoot : DEFAULT_AUTO_CLAW_ROOT
  const candidates = nodeBinaryCandidates({
    platform,
    autoClawRoot: root,
    env: deps.env ?? process.env,
  })
  return {
    platform,
    root,
    entry: typeof config.autoClawEntry === 'string' && config.autoClawEntry
      ? config.autoClawEntry : joinFor(root, ...DEFAULT_ENTRY_RELATIVE_PATH),
    node: typeof config.autoClawNode === 'string' && config.autoClawNode
      ? config.autoClawNode : candidates[0],
    nodeCandidates: candidates,
    builtin: typeof config.builtinProviderFile === 'string' && config.builtinProviderFile
      ? config.builtinProviderFile : joinFor(root, ...DEFAULT_BUILTIN_RELATIVE_PATH),
    personal: typeof config.personalProviderFile === 'string' && config.personalProviderFile
      ? config.personalProviderFile : joinFor(homedir(), '.zcode', 'v2', 'provider_config.json'),
    appVersion: typeof config.appVersion === 'string' && config.appVersion
      ? config.appVersion : DEFAULT_APP_VERSION,
  }
}

/** Describe the singleton backend without creating it. */
export function describeBackend(backend) {
  if (!backend) {
    return { state: 'idle', available: false, reason: 'the backend has not been started yet', sessions: 0 }
  }
  let state = 'idle'
  if (backend.starting) state = 'starting'
  else if (backend.server?.dead) state = 'dead'
  else if (backend.server) state = 'running'
  return {
    state,
    available: backend.availability?.ok === true,
    reason: backend.availability?.reason ?? null,
    at: backend.availability?.at ?? null,
    sessions: backend.sessions?.size ?? 0,
    autoDenied: backend.server?.autoDenied?.length ?? 0,
  }
}

/**
 * One status snapshot. Purely read-only — no spawn, no prompt, no network.
 *
 * @param {object} config - plugin Config (or the resolved shape).
 * @param {{ exists?: Function, env?: object }} [deps] - injectable for tests.
 */
export function collectStatus(config = {}, deps = {}) {
  const exists = deps.exists ?? existsSync
  const paths = resolveStatusPaths(config, deps)
  return {
    at: new Date().toISOString(),
    // Absolute default for the client's cwd field (overridable in the UI).
    hostCwd: processCwd(),
    root: paths.root,
    rootExists: exists(paths.root),
    entry: paths.entry,
    entryExists: exists(paths.entry),
    node: paths.node,
    nodeOk: exists(paths.node),
    builtin: paths.builtin,
    builtinExists: exists(paths.builtin),
    personal: paths.personal,
    personalExists: exists(paths.personal),
    appVersion: paths.appVersion,
    backend: describeBackend(peekAppServerBackend()),
  }
}
