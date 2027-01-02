/**
 * Client-half stub test — runs lib/client.js as a CLASSIC script in a vm with
 * fake React / fetch / DOM. No browser, no backend, no real HTTP.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const HERE = dirname(fileURLToPath(import.meta.url))
const CODE = readFileSync(join(HERE, '..', 'lib', 'client.js'), 'utf8')

function boot(routeResponses = {}) {
  const calls = []
  const effects = []
  const stateBox = {}
  let stateInitialised = false
  const React = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: (init) => {
      if (!stateInitialised) {
        Object.assign(stateBox, typeof init === 'function' ? init() : init)
        stateInitialised = true
      }
      return [stateBox, (next) => Object.assign(stateBox, typeof next === 'function' ? next(stateBox) : next)]
    },
    useEffect: (fn) => { effects.push(fn); return () => {} },
    useCallback: (fn) => fn,
    useRef: (value) => ({ current: value }),
  }
  const fetchImpl = async (route, options = {}) => {
    calls.push({ route, options })
    const body = routeResponses[route]
      ?? (route.endsWith('/status')
        ? { hostCwd: 'C:\\work', appVersion: '2.6.0', backend: { state: 'idle', sessions: 0 }, nodeOk: true, builtinExists: true }
        : route.endsWith('/models')
          ? {
            models: [
              { id: 'zai_glm-5.3-flash', name: 'GLM-5.3-Flash', reasoningLevels: ['low', 'high', 'max'] },
              { id: 'zai_auto', name: 'Auto', reasoningLevels: [] },
            ],
            selectedModelId: 'zai_glm-5.3-flash',
            selectedSource: 'sqlite',
            source: 'gui',
          }
          : { status: 'ok', text: '收到' })
    return { ok: true, status: 200, json: async () => body }
  }
  const head = { appendChild() {} }
  const docListeners = new Map()
  const document = {
    head,
    getElementById: () => null,
    createElement: () => ({ id: '', textContent: '' }),
    addEventListener: (event, fn) => { docListeners.set(event, fn) },
    removeEventListener: (event, fn) => {
      if (docListeners.get(event) === fn) docListeners.delete(event)
    },
  }
  const window = {
    __ModuleLoader__: { load: (mod) => { loaded = mod } },
    localStorage: { getItem: () => null, setItem: () => {} },
    innerHeight: 700,
    setInterval: () => 0,
    clearInterval: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
  }
  let loaded = null
  const context = {
    window, document, console, fetch: fetchImpl,
    React, require: (name) => {
      if (name === 'react') return React
      throw new Error(`unexpected require: ${name}`)
    },
    Promise, Date, Symbol, Object, JSON, String, Number, Array, Error, RegExp,
  }
  vm.runInNewContext(CODE, context, { filename: 'client.js' })
  assert.ok(loaded, 'the module was published through __ModuleLoader__.load')
  const exports = loaded.factory(context.require)
  return { exports, calls, effects, stateBox, React, docListeners }
}

function findByProp(tree, key, value) {
  if (!tree || typeof tree !== 'object') return null
  if (tree.props?.[key] === value) return tree
  for (const child of tree.children ?? []) {
    const hit = findByProp(child, key, value)
    if (hit) return hit
  }
  return null
}

const flush = () => new Promise((resolve) => setImmediate(resolve))

function textOf(node) {
  if (node === null || node === undefined) return ''
  if (typeof node !== 'object') return String(node)
  return (node.children ?? []).map(textOf).join('')
}

// The slot passes the session's projection hooks; the panel reads the
// workingDirectory projection to prefill the cwd input.
const mockProps = {
  useProjection: (key) => (key === 'workingDirectory' ? 'C:\\session-ws' : undefined),
  useSession: () => ({ running: false }),
  sessionId: 'test-session',
}

test('client.js is a classic script (no import/export statements)', () => {
  assert.doesNotMatch(CODE, /^\s*(import|export)\s/m)
  assert.match(CODE, /window\.__ModuleLoader__\.load\(/)
})

test('apply registers the sidebar tab and both slots', () => {
  const { exports } = boot()
  assert.deepEqual(Array.from(exports.inject), ['slots', 'sidebarRightTabs'])
  const registrations = []
  const ctx = {
    sidebarRightTabs: { register: (spec) => { registrations.push(['tab', spec]); return () => {} } },
    slots: {
      inject: (name, factory) => { factory(); return () => {} },
      register: (spec, component) => { registrations.push([spec.name, spec, component]); return () => {} },
    },
    effect: (fn) => { fn(); return () => {} },
  }
  exports.apply(ctx)
  assert.equal(registrations.length, 3)
  assert.equal(registrations[0][1].id, 'autoclaw-native')
  assert.equal(registrations[1][0], 'sidebar.right.pane.tab')
  assert.equal(registrations[2][0], 'sidebar.right.pane.tab.title')
})

test('the panel fetches status and models, then POSTs the selected model', async () => {
  const { exports, calls, effects, stateBox, React } = boot()
  let component = null
  const ctx = {
    sidebarRightTabs: { register: () => () => {} },
    slots: {
      inject: (_name, factory) => { factory(); return () => {} },
      register: (_spec, value) => { if (!component) component = value; return () => {} },
    },
    effect: (fn) => { fn(); return () => {} },
  }
  exports.apply(ctx)
  assert.equal(typeof component, 'function')
  const tree = component(mockProps)
  for (const effect of effects) effect()
  await flush(); await flush()

  const statuses = calls.filter((c) => c.route.endsWith('/status'))
  const models = calls.filter((c) => c.route.endsWith('/models'))
  assert.equal(statuses.length, 1)
  assert.equal(models.length, 1)
  assert.equal(stateBox.cwd, 'C:\\session-ws', 'the session workspace is the default')
  assert.equal(stateBox.model, 'zai_glm-5.3-flash', 'the GUI-selected model is defaulted')

  // Drive the send button with a chosen model.
  stateBox.prompt = '只回复两个字：收到'
  stateBox.cwd = 'C:\\work'
  stateBox.model = 'zai_glm-5.3-flash'
  const sendButton = findByProp(tree, 'className', 'acn-send')
  assert.ok(sendButton, 'the send button was rendered')
  await sendButton.props.onClick()
  await flush()

  const asks = calls.filter((c) => c.route.endsWith('/ask'))
  assert.equal(asks.length, 1)
  assert.equal(asks[0].options.method, 'POST')
  const body = JSON.parse(asks[0].options.body)
  assert.equal(body.model, 'zai_glm-5.3-flash')
  assert.equal(body.prompt, '只回复两个字：收到')
  assert.equal(stateBox.answer, '收到')
})

test('the panel shows the GUI coexistence warning and two channels', async () => {
  const { exports } = boot()
  let component = null
  const ctx = {
    sidebarRightTabs: { register: () => () => {} },
    slots: {
      inject: (_name, factory) => { factory(); return () => {} },
      register: (_spec, value) => { if (!component) component = value; return () => {} },
    },
    effect: (fn) => { fn(); return () => {} },
  }
  exports.apply(ctx)
  const tree = component(mockProps)
  const warning = findByProp(tree, 'className', 'acn-warning')
  assert.ok(warning, 'the coexistence warning is rendered')
  assert.match(warning.children.join(''), /关闭 AutoClaw GUI/)
  const channels = findByProp(tree, 'className', 'acn-body').children
    .filter((node) => node?.props?.className === 'acn-chan')
  assert.equal(channels.length, 2)
  assert.equal(channels[0].props['data-active'], 'true')
  assert.equal(channels[1].props['data-active'], 'false')
  assert.match(textOf(channels[0]), /App Server/)
  assert.match(textOf(channels[1]), /手动派单/)
})

test('the custom dropdown marks the GUI model and selects on click', async () => {
  const { exports, effects, stateBox } = boot()
  let component = null
  const ctx = {
    sidebarRightTabs: { register: () => () => {} },
    slots: {
      inject: (_name, factory) => { factory(); return () => {} },
      register: (_spec, value) => { if (!component) component = value; return () => {} },
    },
    effect: (fn) => { fn(); return () => {} },
  }
  exports.apply(ctx)
  component(mockProps)
  for (const effect of effects) effect()
  await flush(); await flush()

  assert.equal(findByProp(component(mockProps), 'type', 'select'), null, 'no native <select> remains')
  const trigger = findByProp(component(mockProps), 'className', 'acn-dd')
  assert.ok(trigger, 'the custom trigger is rendered')
  assert.match(textOf(trigger), /GLM-5.3-Flash/)

  trigger.props.onClick()
  const list = findByProp(component(mockProps), 'className', 'acn-dd-list')
  assert.ok(list, 'the list opens on trigger click')
  const items = list.children.filter((node) => node?.props?.className === 'acn-dd-item')
  assert.equal(items.length, 3, 'account default plus two GUI models')
  const guiItem = items.find((item) => textOf(item).includes('AutoClaw GUI 中已选中'))
  assert.ok(guiItem, 'the GUI-selected model carries the suffix')
  assert.equal(guiItem.props['data-sel'], 'true')

  const other = items.find((item) => item !== guiItem && textOf(item).includes('Auto'))
  other.props.onClick()
  assert.equal(stateBox.model, 'zai_auto')
  assert.equal(stateBox.ddOpen, false)
  assert.equal(findByProp(component(mockProps), 'className', 'acn-dd-list'), null, 'the list closes after a pick')
})

test('the dropdown closes on an outside click and uses visible token borders', async () => {
  const { exports, effects, stateBox, docListeners } = boot()
  let component = null
  const ctx = {
    sidebarRightTabs: { register: () => () => {} },
    slots: {
      inject: (_name, factory) => { factory(); return () => {} },
      register: (_spec, value) => { if (!component) component = value; return () => {} },
    },
    effect: (fn) => { fn(); return () => {} },
  }
  exports.apply(ctx)
  component(mockProps)
  for (const effect of effects) effect()
  await flush(); await flush()

  findByProp(component(mockProps), 'className', 'acn-dd').props.onClick()
  assert.equal(stateBox.ddOpen, true)
  // The ref lands on the wrapper; simulate the browser attaching the DOM node.
  const wrapper = findByProp(component(mockProps), 'className', 'acn-dd-wrap')
  wrapper.props.ref.current = { contains: () => false }
  for (const effect of effects) effect()
  const outside = docListeners.get('click')
  assert.equal(typeof outside, 'function', 'a document click listener was registered')
  outside({ target: {} })
  assert.equal(stateBox.ddOpen, false, 'an outside click closes the list')

  assert.match(CODE, /border:\s*1\.5px solid var\(--dsw-alias-border-l3\)/)
  assert.doesNotMatch(CODE, /--dsw-alias-border-secondary/)
  assert.doesNotMatch(CODE, /#[0-9a-fA-F]{3,8}\b/, 'no hard-coded hex colour')
  assert.deepEqual(CODE.match(/rgba?\([^)]*\)/g) ?? [], [], 'UI-012: no literal rgb, shadow uses --dsw-shadow-lv2')
})

test('CSS gives the dropdown list a surface and both buttons an outline', () => {
  const listRule = CODE.match(/\.acn-dd-list \{[^}]*\}/)?.[0] ?? ''
  assert.match(listRule, /background:\s*var\(--dsw-alias-bg-layer-2\)/)
  assert.match(listRule, /border:\s*1\.5px solid var\(--dsw-alias-border-l3\)/)
  assert.match(listRule, /box-shadow:\s*var\(--dsw-shadow-lv2\)/)
  assert.match(CODE, /\.acn-dd-list\[data-flip='true'\] \{[^}]*bottom:\s*calc\(100% \+ 4px\)/, 'UI-006: flip rule')
  assert.doesNotMatch(CODE.match(/\.acn-warning \{[^}]*\}/)?.[0] ?? '', /font-size:\s*1\.15em/, 'UI-010: no inflated warning font')
  assert.match(CODE, /\.acn-chan:focus-visible, \.acn-dd-item:focus-visible/)

  const sendRule = CODE.match(/\.acn-send \{[^}]*\}/)?.[0] ?? ''
  const copyRule = CODE.match(/\.acn-copy \{[^}]*\}/)?.[0] ?? ''
  for (const rule of [sendRule, copyRule]) {
    assert.match(rule, /background:\s*var\(--dsw-alias-bg-base\)/)
    assert.match(rule, /color:\s*var\(--dsw-alias-label-primary\)/)
    assert.match(rule, /border:\s*1\.5px solid var\(--dsw-alias-border-l3\)/)
  }
  assert.doesNotMatch(sendRule, /brand-primary/, 'the send button is no longer a solid brand button')
})

test('the manual channel offers a copy-to-GUI checklist', () => {
  const { exports, stateBox } = boot()
  let component = null
  const ctx = {
    sidebarRightTabs: { register: () => () => {} },
    slots: {
      inject: (_name, factory) => { factory(); return () => {} },
      register: (_spec, value) => { if (!component) component = value; return () => {} },
    },
    effect: (fn) => { fn(); return () => {} },
  }
  exports.apply(ctx)
  component(mockProps) // initialise state once
  stateBox.channel = 'manual'
  const tree = component(mockProps)
  assert.ok(findByProp(tree, 'className', 'acn-copy'), 'the copy button is rendered')
  assert.equal(findByProp(tree, 'className', 'acn-send'), null, 'no headless send in the manual channel')
})

test('P1: channel radiogroup and model listbox expose ARIA roles and keyboard paths', async () => {
  const { exports, effects, stateBox } = boot()
  let component = null
  const ctx = {
    sidebarRightTabs: { register: () => () => {} },
    slots: {
      inject: (_name, factory) => { factory(); return () => {} },
      register: (_spec, value) => { if (!component) component = value; return () => {} },
    },
    effect: (fn) => { fn(); return () => {} },
  }
  exports.apply(ctx)
  component(mockProps)
  for (const effect of effects) effect()
  await flush(); await flush()

  // UI-001: radiogroup + radio rows with roving tabindex and arrow/Enter/Space.
  const group = findByProp(component(mockProps), 'role', 'radiogroup')
  assert.ok(group, 'the channel selector is a radiogroup')
  const rows = group.children.filter((node) => node?.props?.role === 'radio')
  assert.equal(rows.length, 2)
  assert.equal(rows[0].props['aria-checked'], 'true')
  assert.equal(rows[0].props.tabIndex, 0)
  assert.equal(rows[1].props['aria-checked'], 'false')
  assert.equal(rows[1].props.tabIndex, -1)
  const key = (value) => ({ key: value, preventDefault() {} })
  rows[0].props.onKeyDown(key('ArrowDown'))
  assert.equal(stateBox.channel, 'manual', 'ArrowDown moves to and selects the next channel')
  rows[1].props.onKeyDown(key('Enter'))
  assert.equal(stateBox.channel, 'manual')
  rows[1].props.onKeyDown(key('ArrowUp'))
  assert.equal(stateBox.channel, 'app-server', 'ArrowUp wraps back to the first channel')
  rows[1].props.onKeyDown(key(' '))
  assert.equal(stateBox.channel, 'manual', 'Space selects the focused row')

  // UI-002: combobox trigger + listbox options with arrow/Enter/Escape.
  stateBox.channel = 'app-server'
  const trigger = findByProp(component(mockProps), 'className', 'acn-dd')
  assert.equal(trigger.props['aria-haspopup'], 'listbox')
  assert.equal(trigger.props['aria-expanded'], 'false')
  trigger.props.onKeyDown(key('ArrowDown'))
  assert.equal(stateBox.ddOpen, true, 'ArrowDown on the trigger opens the list')
  const list = findByProp(component(mockProps), 'role', 'listbox')
  assert.ok(list, 'the option list is a listbox')
  const options = list.children.filter((node) => node?.props?.role === 'option')
  assert.equal(options.length, 3)
  assert.equal(options[0].props['aria-selected'], 'false')
  assert.equal(options[0].props.tabIndex, -1)
  assert.equal(options[1].props['aria-selected'], 'true')
  assert.equal(options[1].props.tabIndex, 0, 'the roving tabindex lands on the selected model')
  list.props.onKeyDown(key('ArrowDown'))
  assert.equal(stateBox.ddActive, 2, 'ArrowDown moves the highlight')
  list.props.onKeyDown(key('ArrowUp'))
  assert.equal(stateBox.ddActive, 1)
  list.props.onKeyDown(key('Escape'))
  assert.equal(stateBox.ddOpen, false, 'Escape closes the list')
  trigger.props.onClick()
  findByProp(component(mockProps), 'role', 'listbox').props.onKeyDown(key('ArrowDown'))
  findByProp(component(mockProps), 'role', 'listbox').props.onKeyDown(key('Enter'))
  assert.equal(stateBox.model, 'zai_auto', 'Enter picks the highlighted option')
  assert.equal(stateBox.ddOpen, false)

  assert.match(CODE, /\.acn-chan:focus-visible, \.acn-dd-item:focus-visible \{[^}]*outline:\s*2px solid var\(--dsw-alias-brand-primary\)/)
})

test('P2: error context, error styling, aria-live, answer fold/copy and title tooltip', async () => {
  const longText = Array.from({ length: 16 }, (_, i) => `第 ${i + 1} 行内容`).join('\n')
  const { exports, effects, stateBox, React } = boot({
    '/plugins/dsh-autoclaw-native/ask': { status: 'ok', text: longText },
  })
  let panel = null
  let title = null
  const ctx = {
    sidebarRightTabs: { register: () => () => {} },
    slots: {
      inject: (_name, factory) => { factory(); return () => {} },
      register: (_spec, value) => {
        if (!panel && value !== React && typeof value === 'function') {
          // first registered component is PanelBody; PanelTitle follows
          if (!panel) panel = value
        } else if (!title && typeof value === 'function') title = value
        return () => {}
      },
    },
    effect: (fn) => { fn(); return () => {} },
  }
  exports.apply(ctx)
  panel(mockProps)
  for (const effect of effects) effect()
  await flush(); await flush()

  stateBox.prompt = '任务'
  stateBox.cwd = 'C:\\work'
  await findByProp(panel(mockProps), 'className', 'acn-send').props.onClick()
  await flush()

  const answer = findByProp(panel(mockProps), 'className', 'acn-answer')
  assert.equal(answer.props['aria-live'], 'polite', 'UI-008: answer is a live region')
  assert.equal(answer.props.role, 'status')
  assert.ok(findByProp(panel(mockProps), 'className', 'acn-fold-bar'), 'UI-007: fold bar shown for long answer')
  assert.ok(findByProp(panel(mockProps), 'className', 'acn-fold-btn'), 'UI-007: fold/copy buttons')
  assert.match(textOf(findByProp(panel(mockProps), 'className', 'acn-answer-text')), /…/, 'UI-007: preview ellipsis')
  const foldBtn = findByProp(panel(mockProps), 'className', 'acn-fold-btn')
  assert.equal(foldBtn.props['aria-expanded'], 'false')
  foldBtn.props.onClick()
  assert.equal(stateBox.answerExpanded, true, 'UI-007: toggle expands')
  assert.equal(findByProp(panel(mockProps), 'className', 'acn-answer-text').children[0], longText)

  // UI-003/004: app-server failure renders in .acn-error, not .acn-answer.
  const failed = boot({
    '/plugins/dsh-autoclaw-native/ask': { status: 'error', error: 'backend down' },
  })
  let failPanel = null
  const failCtx = {
    sidebarRightTabs: { register: () => () => {} },
    slots: {
      inject: (_name, factory) => { factory(); return () => {} },
      register: (_spec, value) => { if (!failPanel) failPanel = value; return () => {} },
    },
    effect: (fn) => { fn(); return () => {} },
  }
  failed.exports.apply(failCtx)
  failPanel(mockProps)
  for (const effect of failed.effects) effect()
  await flush(); await flush()
  failed.stateBox.prompt = '任务'
  failed.stateBox.cwd = 'C:\\work'
  await findByProp(failPanel(mockProps), 'className', 'acn-send').props.onClick()
  await flush()
  const err = findByProp(failPanel(mockProps), 'className', 'acn-error')
  assert.ok(err, 'UI-004: failure goes through .acn-error')
  assert.equal(err.props['aria-live'], 'polite', 'UI-008: error is a live region')
  assert.equal(findByProp(failPanel(mockProps), 'className', 'acn-answer'), null, 'no neutral answer box on failure')
  assert.match(textOf(err), /任务执行失败.*backend down.*请检查/, 'UI-003: what / why / next step')

  // UI-009: tooltip-only discoverability on the title.
  const titleTree = title()
  assert.equal(titleTree.props.title, '点击刷新状态')
  assert.equal(titleTree.props.className, 'acn-title-refresh')
})

test('P2: empty catalog note and dropdown flip near viewport bottom', async () => {
  const { exports, effects, stateBox, React } = boot({
    '/plugins/dsh-autoclaw-native/models': { models: [], selectedModelId: null },
  })
  let panel = null
  const ctx = {
    sidebarRightTabs: { register: () => () => {} },
    slots: {
      inject: (_name, factory) => { factory(); return () => {} },
      register: (_spec, value) => { if (!panel && typeof value === 'function') panel = value; return () => {} },
    },
    effect: (fn) => { fn(); return () => {} },
  }
  exports.apply(ctx)
  panel(mockProps)
  for (const effect of effects) effect()
  await flush(); await flush()

  const trigger = findByProp(panel(mockProps), 'className', 'acn-dd')
  const listNode = { getBoundingClientRect: () => ({ top: 660, bottom: 690 }) }
  // UI-006: near the bottom of a 700px viewport the list flips upward.
  trigger.props.ref.current = listNode
  trigger.props.onClick()
  let list = findByProp(panel(mockProps), 'role', 'listbox')
  assert.equal(list.props['data-flip'], 'true', 'UI-006: flips up near viewport bottom')
  assert.ok(findByProp(list, 'className', 'acn-dd-empty'), 'UI-011: empty catalog note')
  assert.match(textOf(findByProp(list, 'className', 'acn-dd-empty')), /GUI 模型目录为空/)

  // Far from the bottom it stays below.
  list.props.onKeyDown({ key: 'Escape', preventDefault() {} })
  trigger.props.ref.current = { getBoundingClientRect: () => ({ top: 100, bottom: 130 }) }
  trigger.props.onClick()
  list = findByProp(panel(mockProps), 'role', 'listbox')
  assert.equal(list.props['data-flip'], 'false', 'UI-006: opens downward with room below')
  void React
  void stateBox
})
