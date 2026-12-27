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
 *     the GUI-selected model marked "Autoclaw GUI中已选中";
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
.acn-refresh {
  flex: none; display: inline-flex; align-items: center; justify-content: center;
  min-width: 24px; height: 24px; padding: 0 8px;
  border: 0; border-radius: var(--dsw-radius-xs);
  background: transparent; color: var(--dsw-alias-label-tertiary);
  cursor: pointer; font: var(--dsw-font-s-12);
}
@media (hover: hover) { .acn-refresh:hover { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); } }

/* The coexistence warning is deliberately loud: it prevents a broken run. */
.acn-warning {
  padding: 10px 12px; border-radius: var(--dsw-radius-md);
  border: 1px solid var(--dsw-alias-status-warning);
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-status-warning);
  font: var(--dsw-font-s-strong-14); font-size: 1.15em;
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
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.12);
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
.acn-answer { padding: 8px; border-radius: var(--dsw-radius-md); background: var(--dsw-alias-interactive-bg-hover); white-space: pre-wrap; overflow-wrap: anywhere; }
.acn-error { color: var(--dsw-alias-status-error); }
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

    async function jsonOrThrow(route, options) {
      const response = await fetch(route, options)
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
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
        cwd: readPref('cwd', ''),
        prompt: '',
        answer: null,
        error: null,
        sending: false,
      }))

      const refresh = React.useCallback(() => {
        setState((previous) => ({ ...previous, phase: previous.status ? 'refreshing' : 'loading' }))
        Promise.all([
          jsonOrThrow(STATUS_ROUTE, { headers: { accept: 'application/json' } }),
          jsonOrThrow(MODELS_ROUTE, { headers: { accept: 'application/json' } }),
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
          setState((previous) => ({
            ...previous,
            phase: previous.status ? 'ready' : 'error',
            error: errorText(error),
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

      const send = React.useCallback(async () => {
        const current = state
        const trimmed = current.prompt.trim()
        if (!trimmed) {
          setState((previous) => ({ ...previous, error: '请输入任务内容' }))
          return
        }
        if (!current.cwd.trim()) {
          setState((previous) => ({ ...previous, error: '请输入绝对路径的工作目录' }))
          return
        }
        setState((previous) => ({ ...previous, sending: true, error: null, answer: null }))
        try {
          const result = await jsonOrThrow(ASK_ROUTE, {
            method: 'POST',
            headers: { 'content-type': 'application/json', accept: 'application/json' },
            body: JSON.stringify({
              prompt: trimmed,
              cwd: current.cwd.trim(),
              ...(current.model ? { model: current.model } : {}),
            }),
          })
          setState((previous) => ({
            ...previous,
            sending: false,
            phase: 'ready',
            answer: result.status === 'ok' ? (result.text || '(空回复)') : `[${result.status}] ${result.error || 'app-server 失败'}`,
            status: result.sessionId ? { ...(previous.status || {}), lastSessionId: result.sessionId } : previous.status,
          }))
        } catch (error) {
          setState((previous) => ({ ...previous, sending: false, error: errorText(error) }))
        }
      }, [state])

      const copyPrompt = React.useCallback(async () => {
        const text = state.prompt.trim()
        if (!text) {
          setState((previous) => ({ ...previous, error: '请先输入任务内容' }))
          return
        }
        try {
          await navigator.clipboard.writeText(text)
          setState((previous) => ({ ...previous, answer: '任务已复制，粘贴到 AutoClaw GUI 即可。', error: null }))
        } catch (error) {
          setState((previous) => ({ ...previous, error: `复制失败：${errorText(error)}；请手动选择文本复制。` }))
        }
      }, [state])

      const status = state.status || {}
      const backend = status.backend || {}
      const channel = state.channel in CHANNEL_META ? state.channel : 'app-server'
      const modelLabel = state.model
        ? (state.models.find((entry) => entry.id === state.model)?.name ?? state.model)
        : '账号默认（无头后端）'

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
            { className: 'acn-body' },
            ...CHANNEL_IDS.map((id, index) => el(
              'div',
              {
                key: id,
                className: 'acn-chan',
                'data-active': channel === id ? 'true' : 'false',
                onClick: () => {
                  writePref('channel', id)
                  setState((previous) => ({ ...previous, channel: id, answer: null, error: null }))
                },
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
                    'aria-expanded': state.ddOpen ? 'true' : 'false',
                    onClick: () => setState((previous) => ({ ...previous, ddOpen: !previous.ddOpen })),
                  },
                  el('span', { className: 'acn-dd-label' }, modelLabel),
                  el('span', { className: 'acn-dd-chevron' }, state.ddOpen ? '▲' : '▼'),
                ),
                state.ddOpen
                  ? el(
                    'div',
                    { className: 'acn-dd-list' },
                    el(
                      'div',
                      {
                        key: '__default',
                        className: 'acn-dd-item',
                        'data-sel': state.model === '' ? 'true' : 'false',
                        onClick: () => {
                          writePref('model', '')
                          setState((previous) => ({ ...previous, model: '', ddOpen: false }))
                        },
                      },
                      '账号默认（无头后端）',
                      state.model === '' ? el('span', { className: 'acn-dd-check' }, '✓') : null,
                    ),
                    ...state.models.map((entry) => {
                      const isGui = Boolean(state.selectedModelId && entry.id === state.selectedModelId)
                      const selected = state.model === entry.id
                      return el(
                        'div',
                        {
                          key: entry.id,
                          className: 'acn-dd-item',
                          'data-sel': selected ? 'true' : 'false',
                          onClick: () => {
                            writePref('model', entry.id)
                            setState((previous) => ({ ...previous, model: entry.id, ddOpen: false }))
                          },
                        },
                        `${entry.name || entry.id}${isGui ? '（Autoclaw GUI中已选中）' : ''}`,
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
          state.error ? el('div', { className: 'acn-error' }, state.error) : null,
          state.answer ? el('div', { className: 'acn-answer' }, state.answer) : null,
        ),
      )
    }

    function PanelTitle() {
      return el(
        'span',
        {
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
