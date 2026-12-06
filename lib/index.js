import { statSync } from 'node:fs'
import { isAbsolute } from 'node:path'

import Schema from '@deepseek-ai/schemastery'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { collectStatus } from './status.js'
import { readModelCatalog } from './models.js'
import {
  AutoClawAppServerSubagentProvider,
  AUTOCLAW_APP_SERVER_PROVIDER_NAME,
  AUTOCLAW_ASK_TOOL_NAME,
} from './auto-provider.js'
import {
  DEFAULT_SUMMARY_BACKSTOP_MS,
  resetAppServerBackend,
  runAppServerPrompt,
} from './auto-server.js'

export const name = 'autoclaw-native'

/** webServer is optional to the host: routes attach whenever the carrier is up. */
export const inject = ['webServer']

export const Config = Schema.object({
  autoClawRoot: Schema.string().default('C:\\Users\\A005490\\AppData\\Local\\Programs\\AutoClaw2')
    .description('AutoClaw 安装根'),
  autoClawEntry: Schema.string().default('').description('zcode.cjs 绝对路径；留空按安装根定位'),
  autoClawNode: Schema.string().default('').description('跑 app-server 的 node；留空自动挑带 node:sqlite 的'),
  builtinProviderFile: Schema.string().default('').description('builtin provider 表；留空按安装根定位'),
  personalProviderFile: Schema.string().default('').description('personal provider 表；留空用 ~/.zcode/v2/provider_config.json'),
  autoClawUserData: Schema.string().default('').description('AutoClaw GUI userData 根；留空按平台默认定位（模型列表源）'),
  appVersion: Schema.string().default('2.6.0').description('ZCODE_APP_VERSION'),
  askTimeoutMs: Schema.number().default(600000).description('ask 等待答案超时（毫秒）'),
  summaryBackstopMs: Schema.number().default(DEFAULT_SUMMARY_BACKSTOP_MS)
    .description('超时后请总结再等多久（毫秒）'),
  cacheMs: Schema.number().default(15000).description('状态缓存（毫秒）'),
})

export const STATUS_ROUTE = '/plugins/dsh-autoclaw-native/status'
export const ASK_ROUTE = '/plugins/dsh-autoclaw-native/ask'
export const MODELS_ROUTE = '/plugins/dsh-autoclaw-native/models'

/** /ask request bodies are tiny prompts, not uploads. */
const MAX_BODY_BYTES = 64 * 1024

/** loopback (127.0.0.0/8 + ::1, including the ::ffff: mapped form) or nothing. */
function isLoopback(address) {
  if (typeof address !== 'string' || address.length === 0) return false
  const normalised = address.startsWith('::ffff:') ? address.slice('::ffff:'.length) : address
  return normalised === '::1' || normalised === '127.0.0.1' || normalised.startsWith('127.')
}

function send(response, status, body) {
  const payload = typeof body === 'string' ? body : JSON.stringify(body)
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
  })
  response.end(payload)
}

/** Read the request body up to maxBytes; reject with { code:'too-large' } beyond that. */
function readRequestBody(request, maxBytes) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    let settled = false
    const settle = (fn, value) => {
      if (settled) return
      settled = true
      fn(value)
    }
    request.on('data', (chunk) => {
      size += chunk.length
      if (size > maxBytes) {
        settle(reject, Object.assign(new Error(`body exceeds ${maxBytes} bytes`), { code: 'too-large' }))
        request.destroy()
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => settle(resolve, Buffer.concat(chunks).toString('utf8')))
    request.on('error', (error) => settle(reject, error))
  })
}

export function apply(ctx, config) {
  console.log('[autoclaw-native] loaded')

  const resolved = {
    autoClawRoot: (config?.autoClawRoot ?? '').trim() || 'C:\\Users\\A005490\\AppData\\Local\\Programs\\AutoClaw2',
    autoClawEntry: (config?.autoClawEntry ?? '').trim(),
    autoClawNode: (config?.autoClawNode ?? '').trim(),
    builtinProviderFile: (config?.builtinProviderFile ?? '').trim(),
    personalProviderFile: (config?.personalProviderFile ?? '').trim(),
    autoClawUserData: (config?.autoClawUserData ?? '').trim(),
    appVersion: (config?.appVersion ?? '2.6.0').trim() || '2.6.0',
    // 0 或负数会让「等总结」立刻超时，等于把三级策略的第二级关掉；下界压到 1s。
    askTimeoutMs: Math.max(1000, config?.askTimeoutMs ?? 600000),
    summaryBackstopMs: Math.max(1000, config?.summaryBackstopMs ?? DEFAULT_SUMMARY_BACKSTOP_MS),
    cacheMs: Math.max(0, config?.cacheMs ?? 15000),
  }

  const backendOptions = {
    autoClawRoot: resolved.autoClawRoot,
    entryPath: resolved.autoClawEntry || undefined,
    nodeBin: resolved.autoClawNode || undefined,
    builtinProviderFile: resolved.builtinProviderFile || undefined,
    personalProviderFile: resolved.personalProviderFile || undefined,
    appVersion: resolved.appVersion,
  }

  let cache = { at: 0, value: null }
  const status = async () => {
    const now = Date.now()
    if (cache.value !== null && now - cache.at < resolved.cacheMs) return cache.value
    cache = { at: now, value: await collectStatus(resolved) }
    return cache.value
  }

  // Deferred on purpose: webServer is not up at composition time — ctx.get would
  // be undefined and the route would silently vanish. ctx.inject waits for it.
  ctx.inject(['webServer'], (webCtx) => {
    ctx.effect(
      () => webCtx.webServer.register({
        kind: 'exact',
        path: STATUS_ROUTE,
        handler: async (request, response) => {
          if (request.method !== 'GET' && request.method !== 'HEAD') {
            return send(response, 405, { error: 'GET only' })
          }
          if (!isLoopback(request.socket?.remoteAddress)) {
            return send(response, 403, { error: 'loopback only' })
          }
          try {
            send(response, 200, await status())
          } catch (error) {
            send(response, 500, { error: error.message })
          }
        },
      }),
      `autoclaw-native: GET ${STATUS_ROUTE}`,
    )

    // Model names come from the account's personal provider table. The host
    // reads it at request time (it changes when the account changes) and only
    // ever returns names/ids — never the file's apiKey.
    ctx.effect(
      () => webCtx.webServer.register({
        kind: 'exact',
        path: MODELS_ROUTE,
        handler: async (request, response) => {
          if (request.method !== 'GET' && request.method !== 'HEAD') {
            return send(response, 405, { error: 'GET only' })
          }
          if (!isLoopback(request.socket?.remoteAddress)) {
            return send(response, 403, { error: 'loopback only' })
          }
          try {
            send(response, 200, await readModelCatalog(resolved))
          } catch (error) {
            send(response, 500, { models: [], error: error.message, source: 'personal' })
          }
        },
      }),
      `autoclaw-native: GET ${MODELS_ROUTE}`,
    )

    // POST /ask drives the AutoClaw app-server backend. Failures surface as
    // { status:'error', error } rather than a 5xx so the caller can read the code.
    ctx.effect(
      () => webCtx.webServer.register({
        kind: 'exact',
        path: ASK_ROUTE,
        handler: async (request, response) => {
          if (request.method !== 'POST') return send(response, 405, { error: 'POST only' })
          if (!isLoopback(request.socket?.remoteAddress)) {
            return send(response, 403, { error: 'loopback only' })
          }
          let body
          try {
            body = JSON.parse((await readRequestBody(request, MAX_BODY_BYTES)) || '{}')
          } catch (error) {
            if (error.code === 'too-large') return send(response, 413, { error: `body exceeds ${MAX_BODY_BYTES} bytes` })
            return send(response, 400, { error: 'invalid JSON body' })
          }
          const prompt = body?.prompt
          if (typeof prompt !== 'string' || prompt.trim().length === 0) {
            return send(response, 400, { error: 'prompt must be a non-empty string' })
          }
          // Optional model name (or providerId/modelId). Absent = account default.
          const requestedModel = typeof body.model === 'string' && body.model.trim()
            ? body.model.trim() : undefined
          // cwd is required and absolute: app-server sessions are per-workspace,
          // so a relative path would make "the same session" meaningless.
          if (typeof body.cwd !== 'string' || body.cwd.length === 0 || !isAbsolute(body.cwd)) {
            return send(response, 400, { error: 'cwd must be an absolute path (required by the app-server backend)' })
          }
          let workspacePath = body.cwd
          {
            let stat
            try {
              stat = statSync(workspacePath)
            } catch {
              return send(response, 400, { error: `cwd does not exist: ${workspacePath}` })
            }
            if (!stat.isDirectory()) {
              return send(response, 400, { error: `cwd is not a directory: ${workspacePath}` })
            }
          }
          const controller = new AbortController()
          response.on('close', () => {
            if (!response.writableEnded) controller.abort()
          })
          try {
            const outcome = await runAppServerPrompt({
              workspacePath,
              prompt,
              ...(requestedModel ? { model: requestedModel } : {}),
              askTimeoutMs: resolved.askTimeoutMs,
              summaryBackstopMs: resolved.summaryBackstopMs,
              backendOptions,
              signal: controller.signal,
            })
            send(response, 200, { ...outcome, backend: 'app-server' })
          } catch (error) {
            send(response, 200, {
              status: 'error',
              error: error.code ? `${error.code}: ${error.message}` : (error.message || 'unknown app-server failure'),
              elapsedMs: null,
              backend: 'app-server',
            })
          }
        },
      }),
      `autoclaw-native: POST ${ASK_ROUTE}`,
    )
  })

  // The app-server is a plugin-level singleton child process: without closing
  // it on unload it would be orphaned (it does not exit with the host).
  ctx.effect(
    () => () => {
      void resetAppServerBackend()
    },
    'autoclaw-native: close the app-server backend',
  )

  // Provider and tool both go through ctx.inject: subagents/tools are not ready
  // while apply() runs, and a direct ctx.get would hand back undefined.
  ctx.inject(['subagents', 'tools'], (subCtx) => {
    const provider = new AutoClawAppServerSubagentProvider(AUTOCLAW_APP_SERVER_PROVIDER_NAME, {
      askTimeoutMs: resolved.askTimeoutMs,
      summaryBackstopMs: resolved.summaryBackstopMs,
      backendOptions,
    })

    // Provider is kept for the subagent path (registered first so a future
    // startActivation can find it by name). The tool below drives the backend
    // directly via runAppServerPrompt because the host's startActivation
    // external-backend branch currently crashes with "undefined.id" for every
    // external-backend plugin (dsh-zcode-native included).
    ctx.effect(
      () => subCtx.subagents.registerProvider(provider),
      `autoclaw-native: subagent provider "${AUTOCLAW_APP_SERVER_PROVIDER_NAME}"`,
    )

    const askDef = defineTool({
      name: AUTOCLAW_ASK_TOOL_NAME,
      description:
        'Drive AutoClaw (headless app-server) with one self-contained prompt and return its answer. '
        + 'The task runs in the workspace named by cwd (app-server sessions are per-workspace). '
        + 'AutoClaw does not see this conversation — the prompt must be complete on its own.',
      parameters: {
        description: {
          type: 'string',
          required: true,
          description: 'A short (3-5 word) description, for display.',
        },
        prompt: {
          type: 'string',
          required: true,
          description: 'The complete, self-contained task for AutoClaw.',
        },
        cwd: {
          type: 'string',
          required: true,
          description: 'Absolute workspace path the task runs in (the app-server session is per-workspace).',
        },
        model: {
          type: 'string',
          description: 'Optional model name (or providerId/modelId) from GET /models. Omit to use the account default.',
        },
      },
      output: {
        schema: {
          type: 'object',
          properties: {
            status: { type: 'string', required: true },
            text: { type: 'string' },
            error: { type: 'string' },
            sessionId: { type: 'string' },
            created: { type: 'boolean' },
            elapsedMs: { type: 'number' },
          },
        },
        render: (_args, value) => [{
          type: 'text',
          text: value?.status === 'ok'
            ? (value.text || '(empty reply)')
            : `[${value?.status ?? 'error'}] ${value?.error ?? 'app-server failure'}`,
        }],
      },
      isConcurrencySafe: () => true,
      async execute(args, exec) {
        exec.signal.throwIfAborted()
        const cwd = args.cwd
        if (typeof cwd !== 'string' || cwd.length === 0 || !isAbsolute(cwd)) {
          return { status: 'error', error: `${AUTOCLAW_ASK_TOOL_NAME} requires cwd: an absolute workspace path` }
        }
        let stat
        try {
          stat = statSync(cwd)
        } catch {
          return { status: 'error', error: `cwd does not exist: ${cwd}` }
        }
        if (!stat.isDirectory()) return { status: 'error', error: `cwd is not a directory: ${cwd}` }
        try {
          return await runAppServerPrompt({
            workspacePath: cwd,
            prompt: args.prompt,
            ...(typeof args.model === 'string' && args.model.trim() ? { model: args.model.trim() } : {}),
            askTimeoutMs: resolved.askTimeoutMs,
            summaryBackstopMs: resolved.summaryBackstopMs,
            backendOptions,
            signal: exec.signal,
          })
        } catch (error) {
          return {
            status: 'error',
            error: error?.code ? `${error.code}: ${error.message}` : (error?.message || 'app-server failure'),
          }
        }
      },
    })

    ctx.effect(
      () => subCtx.tools.register(askDef),
      `autoclaw-native: tool "${AUTOCLAW_ASK_TOOL_NAME}"`,
    )
  })
}
