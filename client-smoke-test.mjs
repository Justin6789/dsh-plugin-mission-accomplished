/**
 * client 半边冒烟测试：用假 window/document/Audio/ctx 加载 lib/client.js，
 * 验证同一份 bundle 在两代客户端契约下都能挂上「回答完成 → 播放音效」。
 *
 *   rc.6 契约：事件注册表 = conversationEvents 服务
 *   rc.2 契约：事件注册表 = uiConversation.events（conversationEvents 已移除）
 *
 * 同时锁定几个易回归点：inject 里不得再出现版本专属服务名；通知定义必须是
 * state-only；历史轮次与未正常完成的轮次都不得出声；卸载要注销干净。
 */
import assert from 'node:assert/strict'

const results = []
function check(name, fn) {
  try {
    fn()
    results.push(`PASS  ${name}`)
  } catch (error) {
    results.push(`FAIL  ${name}  (${error.message})`)
  }
}

//#region 浏览器环境替身
const plays = []
const warnings = []
const pendingTimers = []
const addedListeners = []
const removedListeners = []

globalThis.window = {
  localStorage: {
    store: new Map(),
    getItem(key) { return this.store.has(key) ? this.store.get(key) : null },
    setItem(key, value) { this.store.set(key, String(value)) },
  },
  addEventListener: (type) => { addedListeners.push(type) },
  removeEventListener: (type) => { removedListeners.push(type) },
  setTimeout: (callback) => { pendingTimers.push(callback); return pendingTimers.length },
  clearTimeout: () => {},
}
globalThis.document = {
  createElement: () => ({ dataset: {}, textContent: '', remove() {} }),
  head: { appendChild() {} },
}
globalThis.Audio = class {
  constructor(url) { this.url = url; this.volume = 1; this.currentTime = 0; this.preload = '' }
  addEventListener() {}
  play() { plays.push(this.url); return Promise.resolve() }
}

let captured = null
globalThis.window.__ModuleLoader__ = { load: (entry) => { captured = entry } }
await import('file:///E:/deepseek/dsh-plugin-mission-accomplished/lib/client.js')
//#endregion

//#region 假 ctx 与 fixture
/**
 * 造一个假 ctx，并按目标版本装上事件注册表。
 * services 对象在 apply 之前填充：ctx.get 读的是同一个引用。
 * @param version - 'rc6' | 'rc2' | 'none'
 */
function setup(version) {
  const services = {}
  const registered = { slots: [], definitions: [], disposed: 0 }
  const disposers = []
  const ctx = {
    logger: { info: () => {}, warn: (message) => warnings.push(String(message)) },
    get: (name) => services[name],
    effect: (callback) => {
      const disposer = callback()
      disposers.push(disposer)
      return () => { if (typeof disposer === 'function') disposer() }
    },
    slots: {
      inject: (_name, callback) => callback(),
      register: (options, component) => {
        registered.slots.push({ options, component })
        return () => {}
      },
    },
    registered,
    disposeAll: () => { for (const disposer of disposers) if (typeof disposer === 'function') disposer() },
  }
  const register = (definition) => {
    registered.definitions.push(definition)
    return () => { registered.disposed += 1 }
  }
  services.slots = {}
  services.locale = { register: () => () => {} }
  if (version === 'rc6') services.conversationEvents = { register }
  if (version === 'rc2') services.uiConversation = { events: { register } }
  instantiate().apply(ctx)
  return ctx
}

/** 每次从 factory 取一个新的模块实例（各带独立闭包状态）。 */
function instantiate() {
  return captured.factory((id) => {
    if (id === 'react') {
      return {
        createElement: () => null,
        useState: () => [null, () => {}],
        useRef: () => ({ current: null }),
        useEffect: () => {},
      }
    }
    if (id === '@deepseek-ai/dsh-client-ui-primitives') return {}
    throw new Error(`unexpected require: ${id}`)
  })
}
//#endregion

check('loader id 与包名一致', () => assert.equal(captured.id, 'dsh-plugin-mission-accomplished'))
check('inject 不含任何版本专属服务名', () => assert.deepEqual(instantiate().inject, ['slots', 'locale']))

check('rc.6（conversationEvents）能注册完成音效定义', () => {
  const ctx = setup('rc6')
  assert.equal(ctx.registered.definitions.length, 1)
  const definition = ctx.registered.definitions[0]
  assert.equal(definition.kind, 'mission-accomplished-turn-sound')
  assert.equal(definition.target, undefined, '必须是 state-only 定义（rc.2 要求 target 与 buildViewNode 同时出现或同时省略）')
  assert.equal(definition.buildViewNode, undefined)
  assert.equal(ctx.registered.slots.length, 1, '设置行应已注册')
  assert.equal(ctx.registered.slots[0].options.name, 'settings.general.item')
  assert.equal(ctx.registered.slots[0].options.id, 'mission-accomplished')
})

check('rc.2（uiConversation.events）能注册完成音效定义', () => {
  const ctx = setup('rc2')
  assert.equal(ctx.registered.definitions.length, 1)
  assert.equal(ctx.registered.definitions[0].kind, 'mission-accomplished-turn-sound')
  assert.equal(ctx.registered.slots.length, 1)
})

check('两代注册表都不存在时降级为告警而非抛错', () => {
  const before = warnings.length
  const ctx = setup('none')
  assert.equal(ctx.registered.definitions.length, 0)
  assert.equal(ctx.registered.slots.length, 1, '缺少事件注册表不应影响设置行')
  while (pendingTimers.length > 0) pendingTimers.shift()()
  assert.ok(warnings.length > before, '应打印过一次降级告警')
})

//#region 定义语义：什么时候该响
/** 跑一个 turn/end 事件，返回播放次数。 */
function playCountFor(event, withTurnStart) {
  plays.length = 0
  const definition = setup('rc6').registered.definitions[0]
  let state
  if (withTurnStart) {
    const startEvent = { type: 'turn/start', data: { turn: 7 }, seq: 10, time: event.time - 1000 }
    const startMatch = definition.match(startEvent)
    assert.notEqual(startMatch, null, 'turn/start 应命中')
    state = definition.start({ state: undefined }, { event: startEvent, ...startMatch })
  }
  const match = definition.match(event)
  if (match === null) return plays.length
  definition.update({ state: state ?? { startedAt: event.time } }, { event, ...match })
  return plays.length
}

const now = Date.now()
check('正常完成的新轮次会播放', () => {
  assert.equal(playCountFor({ type: 'turn/end', data: { turn: 7, reason: { kind: 'completed' } }, seq: 11, time: now }, true), 1)
})
check('历史轮次（页面加载回放）不播放', () => {
  assert.equal(playCountFor({ type: 'turn/end', data: { turn: 7, reason: { kind: 'completed' } }, seq: 11, time: now - 60000 }, true), 0)
})
check('非正常完成的轮次不播放', () => {
  for (const kind of ['max-tokens', 'error', 'interrupted']) {
    assert.equal(playCountFor({ type: 'turn/end', data: { turn: 7, reason: { kind } }, seq: 11, time: now }, true), 0, kind)
  }
})
check('定义只命中 turn/start 与 turn/end', () => {
  const definition = setup('rc6').registered.definitions[0]
  assert.equal(definition.match({ type: 'step/start', data: { turn: 7, step: 1 }, seq: 5, time: now }), null)
  assert.equal(definition.match({ type: 'assistant/message', data: {}, seq: 6, time: now }), null)
  assert.deepEqual(definition.match({ type: 'turn/start', data: { turn: 7 }, seq: 7, time: now }), { id: '7', role: 'start' })
  assert.deepEqual(definition.match({ type: 'turn/end', data: { turn: 7 }, seq: 8, time: now }), { id: '7', role: 'update' })
})
check('卸载时注销注册（不残留 side effect）', () => {
  const ctx = setup('rc6')
  ctx.disposeAll()
  assert.ok(ctx.registered.disposed >= 1, '定义注册应被释放')
  assert.ok(removedListeners.includes('pointerdown') && removedListeners.includes('keydown'), '手势补播监听应被移除')
  assert.ok(addedListeners.includes('pointerdown') && addedListeners.includes('keydown'), '手势补播监听应曾装上')
})
//#endregion

console.log(results.join('\n'))
const failed = results.filter((line) => line.startsWith('FAIL')).length
console.log(`\n${results.length - failed}/${results.length} passed`)
process.exit(failed === 0 ? 0 : 1)
