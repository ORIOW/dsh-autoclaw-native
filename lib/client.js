/**
 * dsh-autoclaw-native — client half (right sidebar tab).
 *
 * Registers ONE right-sidebar tab. Its panel has:
 *   · a loud warning that the headless driver and the AutoClaw GUI cannot run
 *     together (recon 2026-12-04: the GUI owns the Electron single-instance
 *     lock; the headless backend ignores ZWORK_USER_DATA and shares the same
 *     account/provider config — no clean coexistence recipe);
 *   · a two-channel selector (`app-server`, `manual`) styled after
 *     dsh-zcode-native's four-channel selector;
 *   · a model dropdown from GET /models — the GUI's own model catalog, with
 *     the GUI-selected model marked "AutoClaw GUI 中已选中";
 *   · a cwd + prompt composer that POSTs to /ask (app-server channel) or shows
 *     a copy-to-GUI checklist (manual channel).
 *
 * Only loopback routes are used; the panel never contacts AutoClaw directly.
 * This is a CLASSIC script: no import/export, React via require, published
 * through the mandatory `window.__ModuleLoader__.load` envelope.
 *
 * @module dsh-autoclaw-native/client
 */
window.__ModuleLoader__.load({
  id: 'dsh-autoclaw-native',
  factory: (require) => {
    const module = { exports: {} }
    const exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

    const React = require('react')

    const TAB_ID = 'autoclaw-native'
    const STATUS_ROUTE = '/plugins/dsh-autoclaw-native/status'
    const MODELS_ROUTE = '/plugins/dsh-autoclaw-native/models'
    const ASK_ROUTE = '/plugins/dsh-autoclaw-native/ask'
    const STORAGE_KEY = 'dsh-autoclaw-native:ui'
    const STYLE_ID = 'dsh-autoclaw-native-style'

    /** AutoClaw has two real channels: headless driver and manual GUI work. */
    const CHANNEL_META = {
      'app-server': { name: 'App Server', hint: '无头 app-server 驱动；需关闭 GUI' },
      manual: { name: '手动派单', hint: '复制任务到 AutoClaw GUI 手动执行' },
    }
    const CHANNEL_IDS = Object.freeze(['app-server', 'manual'])
    const GUI_SELECTED_FALLBACK = 'zai_glm-5.3-flash'
    // UI-007: long answers collapse to a short preview with expand/copy actions.
    const ANSWER_FOLD_CHARS = 800
    const ANSWER_FOLD_LINES = 12
    const ANSWER_PREVIEW_LINES = 6

    function answerNeedsFold(text) {
      return typeof text === 'string' && (text.length > ANSWER_FOLD_CHARS || text.split('\n').length > ANSWER_FOLD_LINES)
    }

    function answerPreview(text) {
      const lines = text.split('\n')
      const shown = lines.slice(0, ANSWER_PREVIEW_LINES).join('\n')
      const truncated = lines.length > ANSWER_PREVIEW_LINES || shown.length > ANSWER_FOLD_CHARS
      return (truncated ? shown.slice(0, ANSWER_FOLD_CHARS) : shown) + (truncated ? '\n…' : '')
    }

    function el(tag, props, ...children) {
      return React.createElement(tag, props, ...children)
    }

    function errorText(error) {
      if (!error) return ''
      return error.message ? error.message : String(error)
    }

    function readPref(name, fallback) {
      try {
        const value = window.localStorage.getItem(`${STORAGE_KEY}:${name}`)
        return value === null ? fallback : value
      } catch {
        return fallback
      }
    }

    function writePref(name, value) {
      try {
        window.localStorage.setItem(`${STORAGE_KEY}:${name}`, value)
      } catch {
        /* private mode — in-memory state still works for this window */
      }
    }

    const CSS_TEXT = `
.acn-stack { display: flex; flex-direction: column; gap: 8px; }
.acn-card {
  display: flex; flex-direction: column; gap: 10px; padding: 12px;
  color: var(--dsw-alias-label-primary); font: var(--dsw-font-s-14);
}
.acn-head { display: flex; align-items: center; gap: 8px; min-height: 24px; }
.acn-title {
  margin: 0; flex: 1 1 auto; min-width: 0;
  color: var(--dsw-alias-label-primary); font: var(--dsw-font-s-strong-14);
}
/* UI-009: tooltip-only hint on the click-to-refresh title; no button styling. */
.acn-title-refresh { cursor: default; }
@media (hover: hover) { .acn-title-refresh:hover { color: var(--dsw-alias-label-secondary); } }
.acn-refresh {
  flex: none; display: inline-flex; align-items: center; justify-content: center;
  min-width: 24px; height: 24px; padding: 0 8px;
  border: 0; border-radius: var(--dsw-radius-xs);
  background: transparent; color: var(--dsw-alias-label-tertiary);
  cursor: pointer; font: var(--dsw-font-s-12);
}
@media (hover: hover) { .acn-refresh:hover { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); } }

/* UI-010: warning colour + icon keep it noticeable without font-size inflation. */
.acn-warning {
  padding: 10px 12px; border-radius: var(--dsw-radius-md);
  border: 1px solid var(--dsw-alias-status-warning);
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-status-warning);
  font: var(--dsw-font-s-strong-14);
  line-height: 1.5; overflow-wrap: anywhere;
}

/* ---- channel selector (visual language copied from dsh-zcode-native) ---- */
.acn-body { display: flex; flex-direction: column; gap: 2px; }
.acn-chan {
  position: relative; display: grid;
  grid-template-columns: 20px minmax(0, 1fr) auto;
  align-items: center; column-gap: 8px; row-gap: 2px; padding: 8px;
  border-radius: var(--dsw-radius-md); cursor: pointer; user-select: none;
}
@media (hover: hover) { .acn-chan:hover { background: var(--dsw-alias-interactive-bg-hover); } }
.acn-chan[data-active='true'] { background: var(--dsw-specific-sidebar-nav-item-active); }
.acn-chan[data-active='true']::before {
  content: ''; position: absolute; inset-block: 6px; inset-inline-start: 0;
  width: 2px; border-radius: 1px; background: var(--dsw-alias-brand-primary);
}
.acn-rank {
  display: inline-flex; align-items: center; justify-content: center;
  width: 20px; height: 20px; border-radius: var(--dsw-radius-xs);
  color: var(--dsw-alias-label-tertiary); font: var(--dsw-font-xxs-12);
  font-variant-numeric: tabular-nums;
}
.acn-chan[data-active='true'] .acn-rank {
  background: var(--dsw-alias-brand-primary);
  color: var(--dsw-alias-bg-layer-1); font-weight: 600;
}
.acn-chan-body { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
.acn-chan-name { color: var(--dsw-alias-label-primary); font: var(--dsw-font-s-14); overflow-wrap: break-word; }
.acn-chan-hint { color: var(--dsw-alias-label-tertiary); font: var(--dsw-font-xxs-12); overflow-wrap: break-word; }
.acn-chan[data-active='false'] .acn-chan-name { color: var(--dsw-alias-label-secondary); }
.acn-selected {
  flex: none; display: inline-flex; align-items: center; justify-content: center;
  width: 16px; height: 16px; border-radius: 50%;
  border: 1px solid var(--dsw-alias-border-l3); color: transparent;
}
.acn-chan[data-active='true'] .acn-selected {
  border-color: var(--dsw-alias-brand-primary);
  background: var(--dsw-alias-brand-primary); color: var(--dsw-alias-bg-layer-1);
}

/* ---- status / composer --------------------------------------------------- */
.acn-status { display: flex; flex-direction: column; gap: 2px; padding: 8px; border-radius: var(--dsw-radius-md); background: var(--dsw-alias-interactive-bg-hover); }
.acn-row { display: flex; gap: 8px; min-width: 0; }
.acn-key { flex: 0 0 72px; color: var(--dsw-alias-label-tertiary); }
.acn-val { flex: 1 1 auto; min-width: 0; overflow-wrap: anywhere; }
.acn-field { display: flex; flex-direction: column; gap: 4px; }
.acn-label { color: var(--dsw-alias-label-tertiary); font: var(--dsw-font-s-12); }
/* A visible rule in BOTH themes: --dsw-alias-border-l3 is the same token the
 * channel selector already uses, and 1.5px keeps it legible without shouting. */
.acn-input, .acn-dd, .acn-dd-list, .acn-textarea {
  width: 100%; box-sizing: border-box; padding: 6px 8px;
  border: 1.5px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary); font: var(--dsw-font-s-14);
}
.acn-textarea { min-height: 88px; resize: vertical; }

/* Custom dropdown: a div list instead of a native <select>, so every colour
 * comes from a --dsw-* token and follows the host's light/dark theme. */
.acn-dd-wrap { position: relative; width: 100%; }
.acn-dd {
  display: flex; align-items: center; justify-content: space-between; gap: 8px;
  text-align: start; cursor: pointer;
}
.acn-dd-label { flex: 1 1 auto; min-width: 0; overflow-wrap: anywhere; }
.acn-dd-chevron { flex: none; color: var(--dsw-alias-label-tertiary); font: var(--dsw-font-xxs-12); }
.acn-dd-list {
  position: absolute; inset-inline: 0; top: calc(100% + 4px); z-index: 20;
  max-height: 260px; overflow-y: auto;
  border-radius: var(--dsw-radius-md);
  padding: 2px;
  /* A real surface: without a painted background the list is a transparent
   * overlay on top of the form, which reads as "no background". */
  background: var(--dsw-alias-bg-layer-2);
  border: 1.5px solid var(--dsw-alias-border-l3);
  /* UI-012: host defines --dsw-shadow-lv2 in both light/dark themes, so no
   * hard-coded rgba shadow (which would be too heavy in dark mode). */
  box-shadow: var(--dsw-shadow-lv2);
}
/* UI-006: flip above the trigger when there is not enough room below. */
.acn-dd-list[data-flip='true'] { top: auto; bottom: calc(100% + 4px); }
.acn-dd-empty {
  padding: 6px 8px; color: var(--dsw-alias-label-tertiary);
  font: var(--dsw-font-s-12); overflow-wrap: anywhere;
}
.acn-dd-item {
  display: flex; align-items: center; justify-content: space-between; gap: 8px;
  padding: 6px 8px; cursor: pointer; overflow-wrap: anywhere;
  color: var(--dsw-alias-label-primary); font: var(--dsw-font-s-14);
}
@media (hover: hover) {
  .acn-dd-item:hover { background: var(--dsw-alias-interactive-bg-hover); }
}
.acn-dd-item[data-sel='true'] {
  background: var(--dsw-specific-sidebar-nav-item-active);
  font-weight: 600;
}
.acn-dd-item[data-dd-active='true'] { background: var(--dsw-alias-interactive-bg-hover); }
/* Keyboard focus must be visible by more than a background change. */
.acn-chan:focus-visible, .acn-dd-item:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: -2px;
}
.acn-dd-check { flex: none; color: var(--dsw-alias-brand-primary); }
.acn-actions { display: flex; gap: 8px; align-items: center; }
/* Outlined buttons: light = white ground / dark ink / dark rule,
 * dark = dark ground / light ink / light rule — all via theme tokens. */
.acn-send {
  padding: 6px 12px; border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  border: 1.5px solid var(--dsw-alias-border-l3);
  cursor: pointer; font: var(--dsw-font-s-14);
}
.acn-copy {
  padding: 6px 12px; border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  border: 1.5px solid var(--dsw-alias-border-l3);
  cursor: pointer; font: var(--dsw-font-s-14);
}
.acn-send:disabled { cursor: default; opacity: 0.6; }
/* UI-007: collapsed long answers preview a few lines + an expand/copy bar. */
.acn-answer {
  display: flex; flex-direction: column; gap: 8px;
  padding: 8px; border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-interactive-bg-hover);
  white-space: pre-wrap; overflow-wrap: anywhere;
}
.acn-answer-text { white-space: pre-wrap; overflow-wrap: anywhere; }
.acn-fold-bar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; white-space: normal; }
.acn-fold-btn {
  padding: 4px 10px; border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary);
  border: 1.5px solid var(--dsw-alias-border-l3);
  cursor: pointer; font: var(--dsw-font-s-12);
}
.acn-error {
  padding: 8px; border-radius: var(--dsw-radius-md);
  border: 1px solid var(--dsw-alias-status-error);
  color: var(--dsw-alias-status-error); overflow-wrap: anywhere;
}
.acn-muted { color: var(--dsw-alias-label-tertiary); }
.acn-steps { margin: 0; padding-inline-start: 18px; color: var(--dsw-alias-label-secondary); font: var(--dsw-font-s-12); }
`

    function injectStyles() {
      if (typeof document === 'undefined' || !document.head) return
      if (document.getElementById(STYLE_ID)) return
      const style = document.createElement('style')
      style.id = STYLE_ID
      style.textContent = CSS_TEXT
      document.head.appendChild(style)
    }

    let sharedRefresh = null
    let lastTabClickFetch = 0

    // UI-003: every error names what failed, why (HTTP status / cause) and the
    // next step, instead of a bare "HTTP 500" string.
    async function jsonOrThrow(route, options, context) {
      const response = await fetch(route, options)
      if (!response.ok) {
        throw new Error(`${context.what}失败（HTTP ${response.status}）：${context.next}`)
      }
      return response.json()
    }

    function statusRow(label, value) {
      return el(
        'div',
        { className: 'acn-row' },
        el('span', { className: 'acn-key' }, label),
        el('span', { className: 'acn-val' }, value == null || value === '' ? '—' : String(value)),
      )
    }

    function PanelBody(props) {
      // The session-scoped `sidebar.right.pane.tab` slot passes selector hooks as
      // props. `useProjection('workingDirectory')` is the session's current
      // working-directory projection (string | null) — the per-session dsh
      // workspace directory to prefill into the 工作目录 input below.
      const workspace = props.useProjection('workingDirectory')
      const [state, setState] = React.useState(() => ({
        phase: 'loading',
        status: null,
        models: [],
        selectedModelId: null,
        model: readPref('model', ''),
        channel: readPref('channel', 'app-server'),
        ddOpen: false,
        ddActive: -1,
        ddFlip: false,
        cwd: readPref('cwd', ''),
        prompt: '',
        answer: null,
        answerExpanded: false,
        replyCopied: false,
        error: null,
        sending: false,
      }))

      const refresh = React.useCallback(() => {
        setState((previous) => ({ ...previous, phase: previous.status ? 'refreshing' : 'loading' }))
        Promise.all([
          jsonOrThrow(STATUS_ROUTE, { headers: { accept: 'application/json' } }, {
            what: '状态获取',
            next: '请点右上「刷新」重试，或确认 AutoClaw 后端已启动',
          }),
          jsonOrThrow(MODELS_ROUTE, { headers: { accept: 'application/json' } }, {
            what: '模型列表获取',
            next: '请点右上「刷新」重试，或确认 AutoClaw GUI 已登录并打开过模型选择',
          }),
        ]).then(([status, catalog]) => {
          const models = Array.isArray(catalog.models) ? catalog.models : []
          const selectedId = typeof catalog.selectedModelId === 'string' ? catalog.selectedModelId : null
          let defaultModel = ''
          if (selectedId && models.some((m) => m.id === selectedId)) defaultModel = selectedId
          else if (models.length > 0) defaultModel = models[0].id
          setState((previous) => ({
            ...previous,
            phase: 'ready',
            status,
            models,
            selectedModelId: selectedId,
            error: null,
            cwd: previous.cwd || status.hostCwd || '',
            model: previous.model && models.some((m) => m.id === previous.model) ? previous.model : defaultModel,
          }))
        }).catch((error) => {
          const detail = errorText(error)
          const message = detail.includes('请点右上')
            ? detail
            : `状态/模型列表获取失败（${detail}）：请点右上「刷新」重试，或确认 AutoClaw 后端已启动`
          setState((previous) => ({
            ...previous,
            phase: previous.status ? 'ready' : 'error',
            error: message,
          }))
        })
      }, [])

      React.useEffect(() => {
        sharedRefresh = refresh
        refresh()
        return () => {
          if (sharedRefresh === refresh) sharedRefresh = null
        }
      }, [refresh])

      // Prefill the 工作目录 input with the current session's dsh workspace
      // directory. The slot re-renders this component per session, so `workspace`
      // tracks the active session's working directory; a manual edit in the
      // input still wins (we only reset when the workspace itself changes —
      // switching sessions or a working-directory change).
      React.useEffect(() => {
        if (workspace) setState((previous) => (previous.cwd === workspace ? previous : { ...previous, cwd: workspace }))
      }, [workspace])

      // Close the custom dropdown when the click lands outside it.
      const ddRef = React.useRef(null)
      React.useEffect(() => {
        if (!state.ddOpen) return undefined
        const onDocumentClick = (event) => {
          const root = ddRef.current
          if (root && typeof root.contains === 'function' && !root.contains(event.target)) {
            setState((previous) => ({ ...previous, ddOpen: false }))
          }
        }
        document.addEventListener('click', onDocumentClick)
        return () => document.removeEventListener('click', onDocumentClick)
      }, [state.ddOpen])

      // ---- P1 keyboard paths for both selection controls -----------------
      const chanRefs = React.useRef({})
      const triggerRef = React.useRef(null)
      const listRef = React.useRef(null)

      // UI-006: open upward when the trigger sits near the viewport bottom.
      const computeDdFlip = () => {
        const trigger = triggerRef.current
        if (!trigger || typeof trigger.getBoundingClientRect !== 'function') return false
        const rect = trigger.getBoundingClientRect()
        const viewportHeight = typeof window !== 'undefined' ? window.innerHeight : 0
        return viewportHeight > 0 && (viewportHeight - rect.bottom) < 280 && rect.top > (viewportHeight - rect.bottom)
      }

      const selectChannel = (id) => {
        writePref('channel', id)
        setState((previous) => ({ ...previous, channel: id, answer: null, error: null }))
      }
      const focusChannel = (id) => {
        const node = chanRefs.current && chanRefs.current[id]
        if (node && typeof node.focus === 'function') node.focus()
      }
      const onChannelKeyDown = (event, id, index) => {
        const key = event && event.key
        if (key === 'Enter' || key === ' ' || key === 'Spacebar') {
          if (event.preventDefault) event.preventDefault()
          selectChannel(id)
          return
        }
        const delta = key === 'ArrowDown' || key === 'ArrowRight' ? 1
          : key === 'ArrowUp' || key === 'ArrowLeft' ? -1 : 0
        if (delta !== 0) {
          if (event.preventDefault) event.preventDefault()
          const nextId = CHANNEL_IDS[(index + delta + CHANNEL_IDS.length) % CHANNEL_IDS.length]
          selectChannel(nextId)
          focusChannel(nextId)
        }
      }

      // Option order matches the rendered list: index 0 is the account default.
      const ddOptionIds = ['', ...state.models.map((entry) => entry.id)]
      const focusDdOption = (index) => {
        const list = listRef.current
        if (!list || typeof list.querySelectorAll !== 'function') return
        const nodes = list.querySelectorAll('[role="option"]')
        const node = nodes && nodes[index]
        if (node && typeof node.focus === 'function') node.focus()
      }
      const pickModel = (id, restoreFocus) => {
        writePref('model', id)
        setState((previous) => ({ ...previous, model: id, ddOpen: false, ddActive: -1 }))
        if (restoreFocus && triggerRef.current && typeof triggerRef.current.focus === 'function') {
          triggerRef.current.focus()
        }
      }
      const onTriggerKeyDown = (event) => {
        const key = event && event.key
        if (key !== 'ArrowDown' && key !== 'ArrowUp') return
        if (event.preventDefault) event.preventDefault()
        const selected = !state.model ? 0 : Math.max(0, state.models.findIndex((entry) => entry.id === state.model) + 1)
        const start = key === 'ArrowUp' ? ddOptionIds.length - 1 : selected
        setState((previous) => ({ ...previous, ddOpen: true, ddActive: start, ddFlip: computeDdFlip() }))
      }
      const onListKeyDown = (event) => {
        const key = event && event.key
        if (key === 'Escape') {
          if (event.preventDefault) event.preventDefault()
          setState((previous) => ({ ...previous, ddOpen: false, ddActive: -1 }))
          if (triggerRef.current && typeof triggerRef.current.focus === 'function') {
            triggerRef.current.focus()
          }
          return
        }
        if (key === 'ArrowDown' || key === 'ArrowUp') {
          if (event.preventDefault) event.preventDefault()
          const count = ddOptionIds.length
          const current = state.ddActive >= 0 && state.ddActive < count ? state.ddActive : 0
          const next = (current + (key === 'ArrowDown' ? 1 : -1) + count) % count
          setState((previous) => ({ ...previous, ddActive: next }))
          focusDdOption(next)
          return
        }
        if (key === 'Enter' || key === ' ' || key === 'Spacebar') {
          if (event.preventDefault) event.preventDefault()
          const index = state.ddActive >= 0 && state.ddActive < ddOptionIds.length ? state.ddActive : 0
          pickModel(ddOptionIds[index], true)
        }
      }
      React.useEffect(() => {
        if (state.ddOpen) focusDdOption(state.ddActive)
      }, [state.ddOpen])

      const send = React.useCallback(async () => {
        const current = state
        const trimmed = current.prompt.trim()
        if (!trimmed) {
          setState((previous) => ({ ...previous, error: '无法发送：任务内容为空；请填写自包含的任务描述后再点「发送」' }))
          return
        }
        if (!current.cwd.trim()) {
          setState((previous) => ({ ...previous, error: '无法发送：工作目录为空；请填写绝对路径后再点「发送」' }))
          return
        }
        setState((previous) => ({ ...previous, sending: true, error: null, answer: null, answerExpanded: false, replyCopied: false }))
        try {
          const result = await jsonOrThrow(ASK_ROUTE, {
            method: 'POST',
            headers: { 'content-type': 'application/json', accept: 'application/json' },
            body: JSON.stringify({
              prompt: trimmed,
              cwd: current.cwd.trim(),
              ...(current.model ? { model: current.model } : {}),
            }),
          }, {
            what: '任务提交',
            next: '请检查工作目录与模型选择，然后重试',
          })
          // UI-004: failures go through .acn-error, never into the neutral answer box.
          const failed = result.status !== 'ok'
          setState((previous) => ({
            ...previous,
            sending: false,
            phase: 'ready',
            answer: failed ? null : (result.text || '(空回复)'),
            error: failed
              ? `任务执行失败（${result.status}）：${result.error || 'app-server 未返回结果'}；请检查工作目录与后端状态后重试`
              : null,
            status: result.sessionId ? { ...(previous.status || {}), lastSessionId: result.sessionId } : previous.status,
          }))
        } catch (error) {
          const detail = errorText(error)
          const message = detail.includes('请检查工作目录')
            ? detail
            : `任务提交失败（${detail}）：请检查工作目录与后端状态，然后重试`
          setState((previous) => ({ ...previous, sending: false, error: message }))
        }
      }, [state])

      const copyPrompt = React.useCallback(async () => {
        const text = state.prompt.trim()
        if (!text) {
          setState((previous) => ({ ...previous, error: '无法复制：任务内容为空；请先填写任务内容再点「复制任务」' }))
          return
        }
        try {
          await navigator.clipboard.writeText(text)
          setState((previous) => ({ ...previous, answer: '任务已复制，粘贴到 AutoClaw GUI 即可。', error: null, answerExpanded: false, replyCopied: false }))
        } catch (error) {
          setState((previous) => ({ ...previous, error: `任务复制失败（${errorText(error)}）：剪贴板不可用；请手动选择文本复制。` }))
        }
      }, [state])

      const copyAnswer = React.useCallback(async () => {
        if (!state.answer) return
        try {
          await navigator.clipboard.writeText(state.answer)
          setState((previous) => ({ ...previous, replyCopied: true }))
        } catch (error) {
          setState((previous) => ({ ...previous, error: `复制回复失败（${errorText(error)}）：请手动选择回复文本复制。` }))
        }
      }, [state])

      const status = state.status || {}
      const backend = status.backend || {}
      const channel = state.channel in CHANNEL_META ? state.channel : 'app-server'
      const modelLabel = state.model
        ? (state.models.find((entry) => entry.id === state.model)?.name ?? state.model)
        : '账号默认（无头后端）'
      const answerCollapsible = answerNeedsFold(state.answer)
      const answerShown = answerCollapsible && !state.answerExpanded ? answerPreview(state.answer) : state.answer

      return el(
        'div',
        { className: 'acn-stack' },
        el(
          'section',
          { className: 'acn-card' },
          el(
            'div',
            { className: 'acn-head' },
            el('h3', { className: 'acn-title' }, 'AutoClaw'),
            el(
              'button',
              { type: 'button', className: 'acn-refresh', title: '刷新状态与模型列表', onClick: refresh },
              '刷新',
            ),
          ),
          el(
            'div',
            { className: 'acn-warning', role: 'note' },
            '⚠ 驱动 AutoClaw 期间请关闭 AutoClaw GUI，二者不能同时使用',
          ),
          el(
            'div',
            { className: 'acn-body', role: 'radiogroup', 'aria-label': '通道' },
            ...CHANNEL_IDS.map((id, index) => el(
              'div',
              {
                key: id,
                className: 'acn-chan',
                role: 'radio',
                'aria-checked': channel === id ? 'true' : 'false',
                tabIndex: channel === id ? 0 : -1,
                ref: (node) => { chanRefs.current[id] = node },
                'data-active': channel === id ? 'true' : 'false',
                onClick: () => selectChannel(id),
                onKeyDown: (event) => onChannelKeyDown(event, id, index),
              },
              el('span', { className: 'acn-rank' }, String(index + 1)),
              el(
                'span',
                { className: 'acn-chan-body' },
                el('span', { className: 'acn-chan-name' }, CHANNEL_META[id].name),
                el('span', { className: 'acn-chan-hint' }, CHANNEL_META[id].hint),
              ),
              el('span', { className: 'acn-selected' }, '●'),
            )),
          ),
          el(
            'div',
            { className: 'acn-status' },
            statusRow('后端', backend.state || '—'),
            statusRow('应用版本', status.appVersion),
            statusRow('会话数', backend.sessions),
            statusRow('Node 可用', status.nodeOk == null ? '—' : (status.nodeOk ? '是' : '否')),
            statusRow('provider 表', status.builtinExists == null ? '—' : (status.builtinExists ? '就绪' : '缺失')),
            statusRow('entry', status.entry),
            statusRow('node', status.node),
          ),
          channel === 'app-server'
            ? el(
              'div',
              { className: 'acn-field' },
              el('span', { className: 'acn-label' }, '模型（来自 AutoClaw GUI 目录）'),
              el(
                'div',
                { className: 'acn-dd-wrap', ref: ddRef },
                el(
                  'button',
                  {
                    type: 'button',
                    className: 'acn-dd',
                    'aria-haspopup': 'listbox',
                    'aria-controls': 'acn-model-listbox',
                    'aria-label': '选择模型',
                    'aria-expanded': state.ddOpen ? 'true' : 'false',
                    ref: triggerRef,
                    onClick: () => setState((previous) => ({
                      ...previous,
                      ddOpen: !previous.ddOpen,
                      ddActive: previous.ddOpen
                        ? -1
                        : (!previous.model ? 0 : Math.max(0, previous.models.findIndex((entry) => entry.id === previous.model) + 1)),
                      ddFlip: previous.ddOpen ? false : computeDdFlip(),
                    })),
                    onKeyDown: onTriggerKeyDown,
                  },
                  el('span', { className: 'acn-dd-label' }, modelLabel),
                  el('span', { className: 'acn-dd-chevron' }, state.ddOpen ? '▲' : '▼'),
                ),
                state.ddOpen
                  ? el(
                    'div',
                    {
                      className: 'acn-dd-list',
                      role: 'listbox',
                      id: 'acn-model-listbox',
                      'aria-label': '模型',
                      'data-flip': state.ddFlip ? 'true' : 'false',
                      ref: listRef,
                      onKeyDown: onListKeyDown,
                    },
                    // UI-011: explain an empty GUI catalog instead of a bare default row.
                    state.models.length === 0 && !state.selectedModelId
                      ? el(
                        'div',
                        { className: 'acn-dd-empty', role: 'presentation' },
                        'GUI 模型目录为空：请确认 AutoClaw GUI 已登录并打开过模型选择',
                      )
                      : null,
                    el(
                      'div',
                      {
                        key: '__default',
                        id: 'acn-model-option-0',
                        className: 'acn-dd-item',
                        role: 'option',
                        'aria-selected': state.model === '' ? 'true' : 'false',
                        tabIndex: state.ddActive === 0 ? 0 : -1,
                        'data-dd-active': state.ddActive === 0 ? 'true' : 'false',
                        'data-sel': state.model === '' ? 'true' : 'false',
                        onClick: () => pickModel('', false),
                        onMouseEnter: () => setState((previous) => ({ ...previous, ddActive: 0 })),
                      },
                      '账号默认（无头后端）',
                      state.model === '' ? el('span', { className: 'acn-dd-check' }, '✓') : null,
                    ),
                    ...state.models.map((entry, modelIndex) => {
                      const isGui = Boolean(state.selectedModelId && entry.id === state.selectedModelId)
                      const selected = state.model === entry.id
                      const optionIndex = modelIndex + 1
                      return el(
                        'div',
                        {
                          key: entry.id,
                          id: `acn-model-option-${optionIndex}`,
                          className: 'acn-dd-item',
                          role: 'option',
                          'aria-selected': selected ? 'true' : 'false',
                          tabIndex: state.ddActive === optionIndex ? 0 : -1,
                          'data-dd-active': state.ddActive === optionIndex ? 'true' : 'false',
                          'data-sel': selected ? 'true' : 'false',
                          onClick: () => pickModel(entry.id, false),
                          onMouseEnter: () => setState((previous) => ({ ...previous, ddActive: optionIndex })),
                        },
                        `${entry.name || entry.id}${isGui ? '（AutoClaw GUI 中已选中）' : ''}`,
                        selected ? el('span', { className: 'acn-dd-check' }, '✓') : null,
                      )
                    }),
                  )
                  : null,
              ),
            )
            : el(
              'div',
              { className: 'acn-muted' },
              '手动通道使用 AutoClaw GUI 自己的模型选择；下方任务只用于复制。',
            ),
          el(
            'label',
            { className: 'acn-field' },
            el('span', { className: 'acn-label' }, '工作目录（绝对路径）'),
            el('input', {
              className: 'acn-input',
              type: 'text',
              value: state.cwd,
              placeholder: 'C:\\path\\to\\workspace',
              onChange: (event) => {
                writePref('cwd', event.target.value)
                setState((previous) => ({ ...previous, cwd: event.target.value }))
              },
            }),
          ),
          el(
            'label',
            { className: 'acn-field' },
            el('span', { className: 'acn-label' }, '任务（自包含，AutoClaw 看不到本对话）'),
            el('textarea', {
              className: 'acn-textarea',
              value: state.prompt,
              onChange: (event) => setState((previous) => ({ ...previous, prompt: event.target.value })),
            }),
          ),
          channel === 'app-server'
            ? el(
              'div',
              { className: 'acn-actions' },
              el(
                'button',
                { type: 'button', className: 'acn-send', disabled: state.sending, onClick: send },
                state.sending ? '发送中…' : '发送',
              ),
            )
            : el(
              'div',
              null,
              el(
                'ol',
                { className: 'acn-steps' },
                el('li', null, '关闭本插件的无头驱动（停在「手动派单」通道）。'),
                el('li', null, '打开 AutoClaw GUI并确认已登录。'),
                el('li', null, '点「复制任务」，粘贴到 GUI 输入框并发送。'),
                el('li', null, '把 GUI 的回复贴回 DSH。'),
              ),
              el(
                'div',
                { className: 'acn-actions' },
                el('button', { type: 'button', className: 'acn-copy', onClick: copyPrompt }, '复制任务'),
              ),
            ),
          // UI-008: both regions are polite live regions so screen readers notice updates.
          state.error
            ? el('div', { className: 'acn-error', role: 'status', 'aria-live': 'polite' }, state.error)
            : null,
          state.answer
            ? el(
              'div',
              { className: 'acn-answer', role: 'status', 'aria-live': 'polite' },
              el('div', { className: 'acn-answer-text' }, answerShown),
              answerCollapsible
                ? el(
                  'div',
                  { className: 'acn-fold-bar' },
                  el(
                    'button',
                    {
                      type: 'button',
                      className: 'acn-fold-btn',
                      'aria-expanded': state.answerExpanded ? 'true' : 'false',
                      onClick: () => setState((previous) => ({ ...previous, answerExpanded: !previous.answerExpanded })),
                    },
                    state.answerExpanded ? '收起' : '展开全文',
                  ),
                  el('button', { type: 'button', className: 'acn-fold-btn', onClick: copyAnswer }, '复制回复'),
                  state.replyCopied ? el('span', { className: 'acn-muted' }, '回复已复制') : null,
                )
                : null,
            )
            : null,
        ),
      )
    }

    function PanelTitle() {
      return el(
        'span',
        {
          className: 'acn-title-refresh',
          title: '点击刷新状态',
          onClick: () => {
            const now = Date.now()
            if (sharedRefresh && now - lastTabClickFetch > 2000) {
              lastTabClickFetch = now
              sharedRefresh()
            }
          },
        },
        'AutoClaw',
      )
    }

    function apply(ctx) {
      injectStyles()
      const disposers = []
      const push = (disposer) => {
        if (typeof disposer === 'function') disposers.push(disposer)
      }

      push(
        ctx.sidebarRightTabs.register({
          id: TAB_ID,
          kind: 'autoclaw-native',
          priority: 'extension',
          title: () => 'AutoClaw',
          guide: [{ id: TAB_ID, order: 80, title: () => 'AutoClaw', description: () => '无头驱动 / 手动派单 · GUI 模型列表 · 提问' }],
        }),
      )
      push(
        ctx.slots.inject('sidebar.right.pane.tab', () =>
          ctx.slots.register({ name: 'sidebar.right.pane.tab', key: TAB_ID }, PanelBody)),
      )
      push(
        ctx.slots.inject('sidebar.right.pane.tab.title', () =>
          ctx.slots.register({ name: 'sidebar.right.pane.tab.title', key: TAB_ID }, PanelTitle)),
      )

      ctx.effect(
        () => () => {
          for (let index = disposers.length - 1; index >= 0; index -= 1) {
            try {
              disposers[index]()
            } catch (error) {
              console.log(`[autoclaw-native] client disposer failed: ${error && error.message}`)
            }
          }
        },
        'autoclaw-native: dispose client tab',
      )
      console.log('[autoclaw-native] client active')
    }

    exports.inject = ['slots', 'sidebarRightTabs']
    exports.apply = apply
    return module.exports
  },
})
