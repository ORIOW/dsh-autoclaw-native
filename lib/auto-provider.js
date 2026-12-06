/**
 * dsh-autoclaw-native — AutoClaw as an external subagent backend.
 *
 * Registers AutoClaw through its app-server backend as a DSH subagent provider,
 * exposed to the model by the `autoclaw_ask` tool. The contract is the same as
 * dsh-zcode-native's provider.js (external backend: `start` only, no
 * `prepareContinuable`, all start capabilities false), with AutoClaw naming.
 *
 * @module dsh-autoclaw-native/auto-provider
 */
import { randomUUID } from 'node:crypto'
import { AppServerError, runAppServerPrompt } from './auto-server.js'

export const AUTOCLAW_APP_SERVER_PROVIDER_NAME = 'autoclaw-app-server'
export const AUTOCLAW_ASK_TOOL_NAME = 'autoclaw_ask'

/** External backend: the parent cannot force any start capabilities on it. */
export const NO_START_CAPABILITIES = Object.freeze({
  agentOptions: false,
  agentPreset: false,
  outputSchema: false,
  depthLimit: false,
})

/** How long dispose waits for a stuck dispatch to settle. */
const DISPOSE_GRACE_MS = 5000

/** Content blocks → one plain-text prompt (the backend accepts text only). */
export function promptText(blocks) {
  if (typeof blocks === 'string') return blocks.trim()
  if (!Array.isArray(blocks)) return ''
  const parts = []
  let omitted = 0
  for (const block of blocks) {
    if (block && block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
    else omitted += 1
  }
  const text = parts.join('\n\n').trim()
  if (omitted === 0) return text
  return text.length === 0
    ? `[${omitted} non-text prompt block(s) omitted: AutoClaw accepts text only]`
    : `${text}\n\n[${omitted} non-text prompt block(s) omitted: AutoClaw accepts text only]`
}

/** Build a run handle whose result never rejects and whose dispose aborts. */
function runHandle(idPrefix, request, settle) {
  const id = `${idPrefix}${randomUUID()}`
  const parentSignal = request?.signal
  const controller = new AbortController()
  const onParentAbort = () => controller.abort(parentSignal?.reason)
  if (parentSignal) {
    if (parentSignal.aborted) controller.abort(parentSignal.reason)
    else parentSignal.addEventListener('abort', onParentAbort, { once: true })
  }

  const result = settle(controller.signal)

  let disposal
  return {
    id,
    result,
    dispose() {
      if (disposal !== undefined) return disposal
      controller.abort({ kind: 'disposed' })
      parentSignal?.removeEventListener('abort', onParentAbort)
      disposal = Promise.race([
        result.then(
          () => undefined,
          () => undefined,
        ),
        new Promise((resolve) => setTimeout(resolve, DISPOSE_GRACE_MS).unref?.()),
      ])
      return disposal
    },
  }
}

/** An app-server outcome → a SubagentResult. */
export function toAutoClawResult(outcome, timeoutMs) {
  if (outcome?.status === 'aborted') {
    return { output: [], stopReason: 'aborted' }
  }
  if (outcome?.status === 'timeout-summary') {
    const summary = typeof outcome.summary === 'string' ? outcome.summary : (outcome?.text ?? '')
    if (!summary.trim()) {
      return {
        output: [],
        stopReason: 'error',
        diagnostic: `autoclaw-app-server: the turn timed out after ${timeoutMs}ms and no summary came back`,
      }
    }
    return {
      output: [{ type: 'text', text: summary }],
      stopReason: 'completed',
      diagnostic: outcome.hardStopped
        ? 'the turn exceeded the timeout; it was stopped and the summary was re-requested'
        : 'the turn exceeded the timeout; it was asked to summarise and pause',
    }
  }
  if (outcome?.status !== 'ok') {
    return {
      output: [],
      stopReason: 'error',
      diagnostic: `autoclaw-app-server: unexpected outcome "${String(outcome?.status)}" (timeout ${timeoutMs}ms)`,
    }
  }
  const text = typeof outcome.text === 'string' ? outcome.text : ''
  if (!text.trim()) {
    return {
      output: [],
      stopReason: 'error',
      diagnostic: 'autoclaw-app-server: the turn completed but produced no text',
    }
  }
  return { output: [{ type: 'text', text }], stopReason: 'completed' }
}

/**
 * AutoClaw's app-server as a subagent backend.
 *
 * Keeps one headless JSON-RPC backend alive and reuses one AutoClaw session per
 * workspace. A long turn is not killed outright: it is first asked to
 * summarise and pause, and only if no summary arrives is the turn stopped.
 */
export class AutoClawAppServerSubagentProvider {
  name
  capabilities = NO_START_CAPABILITIES
  inheritsParentContext = false

  /**
   * @param {string} name - provider name (the key used by startActivation).
   * @param {{ cwd?: string, askTimeoutMs?: number, summaryBackstopMs?: number,
   *           backendOptions?: object, runAppServer?: Function }} [options]
   *   `runAppServer` is a test seam for the dispatch kernel.
   */
  constructor(name, options = {}) {
    this.name = name
    this.options = options
  }

  /**
   * @param {{ prompt?: unknown, cwd?: string, label?: string, signal?: AbortSignal }} request
   * @returns {{ id: string, result: Promise<object>, dispose: () => Promise<void> }}
   */
  start(request) {
    const text = promptText(request?.prompt)
    const askTimeoutMs = this.options?.askTimeoutMs ?? 600000
    const cwd = this.options?.cwd ?? request?.cwd ?? process.cwd()

    return runHandle('autoclaw-', request, async (signal) => {
      if (signal.aborted) return { output: [], stopReason: 'aborted' }
      if (text.length === 0) {
        return { output: [], stopReason: 'error', diagnostic: 'autoclaw-app-server: the delegated prompt was empty' }
      }
      const runAppServer = this.options?.runAppServer ?? runAppServerPrompt
      try {
        const outcome = await runAppServer({
          ...this.options,
          workspacePath: cwd,
          prompt: text,
          askTimeoutMs,
          signal,
        })
        return toAutoClawResult(outcome, askTimeoutMs)
      } catch (error) {
        if (signal.aborted) return { output: [], stopReason: 'aborted' }
        return {
          output: [],
          stopReason: 'error',
          diagnostic: error instanceof AppServerError
            ? `autoclaw-app-server: ${error.code}: ${error.message}`
            : `autoclaw-app-server: ${error?.message ?? String(error)}`,
        }
      }
    })
  }
}
