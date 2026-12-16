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
  const guiItem = items.find((item) => textOf(item).includes('Autoclaw GUI中已选中'))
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
  assert.deepEqual(
    CODE.match(/rgba?\([^)]*\)/g) ?? [],
    ['rgba(0, 0, 0, 0.12)'],
    'the only literal rgb is the sanctioned dropdown shadow',
  )
})

test('CSS gives the dropdown list a surface and both buttons an outline', () => {
  const listRule = CODE.match(/\.acn-dd-list \{[^}]*\}/)?.[0] ?? ''
  assert.match(listRule, /background:\s*var\(--dsw-alias-bg-layer-2\)/)
  assert.match(listRule, /border:\s*1\.5px solid var\(--dsw-alias-border-l3\)/)
  assert.match(listRule, /box-shadow:/)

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
