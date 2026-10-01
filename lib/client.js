/**
 * dsh-plugin-mission-accomplished — Client half
 *
 * 1. 每次「主会话」中助手的一轮回答正常完成（turn/end 且 reason=completed）
 *    时播放音效：向会话事件注册表注册一个 state-only 定义（rc.6 的
 *    conversationEvents / rc.2 的 uiConversation.events，运行时二选一），
 *    在事件回调里判断完成时间是否足够新（过滤页面加载的历史轮次）。
 * 2. 「通用设置」里提供音量行：
 *    - 0–100 音量滑块 + 百分比 + 试听按钮（音量存 localStorage）；
 *    - 上传区域：虚线框点击选择音频文件（POST 到 Host 端点，持久化在
 *      $DSH_HOME）；已上传时显示状态与「更换 / 清除」按钮。
 *
 * 音频由 Host half 提供（/plugins/mission-accomplished/sound）。
 * <audio>.volume 直接做音量控制，无需任何 Host 往返。
 *
 * 版本兼容（同一份 client bundle 同时支持两代客户端）：
 *   - 事件注册表：rc.6 是 conversationEvents 服务；rc.2 改名为
 *     uiConversation.events（conversationEvents 已彻底移除）。运行时解析，两者
 *     都不硬注入——硬注入只有单一版本提供的服务会让另一个版本永远 pending，
 *     而 rc.2 会把"entry 永远 pending"判定为 web boot 失败。
 *   - 图标：rc.6 导出 Icon*Outline16；rc.2 拆成 Icon*Outline 的
 *     Regular / Medium / Artwork 三档。逐级回退，都缺时渲染空组件。
 */

window.__ModuleLoader__.load({
  id: 'dsh-plugin-mission-accomplished',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })
    const react = require('react')
    const primitives = require('@deepseek-ai/dsh-client-ui-primitives')
    const { Button } = primitives

    const EmptyIcon = () => null
    /** 按 rc.6 → rc.2 的顺序回退取一个图标组件；全都不存在时用空组件兜底。 */
    function pickIcon(base) {
      return primitives[base + '16']
        ?? primitives[base + 'Regular']
        ?? primitives[base + 'Medium']
        ?? primitives[base + 'Artwork']
        ?? EmptyIcon
    }
    const IconPlay = pickIcon('IconPlayOutline')
    const IconPaperclip = pickIcon('IconPaperclipOutline')
    const IconCheck = pickIcon('IconCheckOutline')

    //#region 常量与音效控制器
    const NS = 'mission-accomplished'
    const VOLUME_KEY = 'dsh.mission-accomplished.volume'
    const ENABLED_KEY = 'dsh.mission-accomplished.enabled'
    const SOUND_BASE = '/plugins/mission-accomplished/sound'
    const STATUS_URL = '/plugins/mission-accomplished/status'
    const DEFAULT_VOLUME = 80
    /** 完成时间距今超过该窗口的 turn/end 视为历史轮次，不播放。 */
    const LIVE_WINDOW_MS = 20000
    const KIND = 'mission-accomplished-turn-sound'

    const zh = {
      title: '回答完成音效',
      preview: '试听',
      zoneEmpty: '上传自定义音频',
      zoneHint: '支持 wav / mp3 / ogg / m4a / flac · 单个不超过 10 MB',
      zoneConfigHint: '当前使用配置音效，点击可替换为自定义音频',
      uploading: '上传中…',
      replace: '更换',
      usingConfig: '使用配置音效',
      usingUploaded: '已上传自定义音效',
      noSound: '尚未设置音频',
      uploadFailed: '上传失败',
      uploadFailed404: '上传失败：Host 端点未生效，请重启 dsh web 后重试',
      uploadTooLarge: '音频过大，上限 10 MB',
    }
    const en = {
      title: 'Answer sound',
      preview: 'Preview',
      zoneEmpty: 'Upload custom audio',
      zoneHint: 'wav / mp3 / ogg / m4a / flac · up to 10 MB',
      zoneConfigHint: 'Using configured sound — click to replace with your own',
      uploading: 'Uploading…',
      replace: 'Replace',
      usingConfig: 'Using configured sound',
      usingUploaded: 'Using uploaded sound',
      noSound: 'No sound set',
      uploadFailed: 'Upload failed',
      uploadFailed404: 'Upload failed: host endpoints not active — restart dsh web and retry',
      uploadTooLarge: 'Audio too large (max 10 MB)',
    }

    let audio = null
    let pendingPlay = false
    /** 功能总开关：回答完成时是否播放（试听/上传不受影响）。 */
    let enabled = loadEnabled()
    /** 带缓存失效参数的音频 URL（上传后更换参数，强制浏览器重新拉取）。 */
    let soundUrl = SOUND_BASE + '?v=' + Date.now()

    function loadEnabled() {
      try {
        const value = window.localStorage.getItem(ENABLED_KEY)
        return value === null ? true : value !== '0' && value !== 'false'
      } catch {
        return true
      }
    }

    function saveEnabled(value) {
      try {
        window.localStorage.setItem(ENABLED_KEY, value ? '1' : '0')
      } catch { /* 隐私模式等场景下静默降级为仅本次会话 */ }
    }

    function clampVolume(value) {
      const n = Math.round(Number(value))
      if (!Number.isFinite(n)) return DEFAULT_VOLUME
      return Math.min(100, Math.max(0, n))
    }

    function loadVolume() {
      try {
        return clampVolume(Number(window.localStorage.getItem(VOLUME_KEY)))
      } catch {
        return DEFAULT_VOLUME
      }
    }

    function saveVolume(value) {
      try {
        window.localStorage.setItem(VOLUME_KEY, String(value))
      } catch { /* 隐私模式等场景下静默降级为仅本次会话 */ }
    }

    function ensureAudio() {
      if (audio === null) {
        audio = new Audio(soundUrl)
        audio.preload = 'auto'
        audio.volume = loadVolume() / 100
        audio.addEventListener('error', () => {
          // eslint-disable-next-line no-console
          console.warn(`[mission-accomplished] audio failed to load: ${soundUrl} (host route missing? restart dsh web after installing the plugin)`)
        })
      }
      return audio
    }

    function playSound() {
      const element = ensureAudio()
      try {
        element.currentTime = 0
        const result = element.play()
        if (result !== undefined && typeof result.catch === 'function') {
          result.catch((error) => {
            pendingPlay = true
            // eslint-disable-next-line no-console
            console.warn('[mission-accomplished] audio play blocked by the browser:', String(error))
          })
        }
      } catch (error) {
        pendingPlay = true
        // eslint-disable-next-line no-console
        console.warn('[mission-accomplished] audio play threw:', String(error))
      }
    }

    /** 音频变化后调用：更换 URL 参数并销毁旧元素，强制下次重新拉取。 */
    function bumpSoundUrl() {
      soundUrl = SOUND_BASE + '?v=' + Date.now()
      audio = null
    }

    /** 自动播放被策略拦截时，在下一次用户手势（点击/按键）时补播。 */
    function installGestureUnlock(ctx) {
      const retry = () => {
        if (!pendingPlay) return
        pendingPlay = false
        playSound()
      }
      ctx.effect(() => {
        window.addEventListener('pointerdown', retry)
        window.addEventListener('keydown', retry)
        return () => {
          window.removeEventListener('pointerdown', retry)
          window.removeEventListener('keydown', retry)
        }
      }, 'mission-accomplished gesture unlock')
    }
    //#endregion

    //#region turn/end 触发（state-only 会话定义）
    const turnSoundDefinition = {
      kind: KIND,
      match: (event) => {
        if (event.type === 'turn/start') return { id: String(event.data.turn), role: 'start' }
        if (event.type === 'turn/end') return { id: String(event.data.turn), role: 'update' }
        return null
      },
      start: (context, match) => ({ startedAt: match.event.time }),
      update: (context, match) => {
        const event = match.event
        if (!enabled) return context.state
        if (event.data?.reason?.kind !== 'completed') return context.state
        if (Date.now() - event.time > LIVE_WINDOW_MS) return context.state
        playSound()
        return context.state
      },
    }

    /**
     * 取当前版本的事件注册表。
     *   rc.6：conversationEvents 服务本身就是注册表；
     *   rc.2：注册表搬到了 uiConversation.events。
     * 两个名字都不能硬注入——各自只有一代提供，硬注入会让另一代永远 pending。
     */
    function eventRegistry(ctx) {
      const uiConversation = ctx.get('uiConversation')
      const nested = uiConversation === undefined ? undefined : uiConversation.events
      if (nested !== undefined && typeof nested.register === 'function') return nested
      const legacy = ctx.get('conversationEvents')
      if (legacy !== undefined && typeof legacy.register === 'function') return legacy
      return undefined
    }

    /**
     * 注册完成音效定义。提供该注册表的界面包可能晚于本插件就绪，
     * 因此带少量重试；最终仍取不到时只降级打日志，不影响设置行。
     */
    function attachConversationSound(ctx) {
      const attachNow = () => {
        const registry = eventRegistry(ctx)
        if (registry === undefined) return false
        ctx.effect(() => registry.register(turnSoundDefinition), 'mission-accomplished conversation definition')
        return true
      }
      if (attachNow()) return
      const RETRY_MS = 250
      const MAX_TRIES = 40
      ctx.effect(() => {
        let timer = null
        let tries = 0
        const tick = () => {
          if (attachNow()) return
          tries += 1
          if (tries >= MAX_TRIES) {
            ctx.logger.warn('[mission-accomplished] conversation event registry unavailable — completion sound disabled')
            return
          }
          timer = window.setTimeout(tick, RETRY_MS)
        }
        timer = window.setTimeout(tick, RETRY_MS)
        return () => {
          if (timer !== null) window.clearTimeout(timer)
        }
      }, 'mission-accomplished registry attach')
    }
    //#endregion

    //#region 上传/状态（与 Host 端点的交互）
    async function refreshStatus(setStatus) {
      try {
        const resp = await fetch(STATUS_URL)
        const json = await resp.json()
        if (json !== null && typeof json === 'object' && typeof json.source === 'string') setStatus(json)
      } catch {
        setStatus({ source: 'none', size: 0, mime: null })
      }
    }

    function uploadErrorKey(resp, json) {
      if (resp.status === 404) return 'uploadFailed404'
      if (resp.status === 413) return 'uploadTooLarge'
      if (json !== null && typeof json === 'object' && typeof json.error === 'string' && json.error !== '') return json.error
      return 'uploadFailed'
    }

    async function uploadAudio(file, setters) {
      const { setStatus, setError, setBusy } = setters
      setBusy(true)
      setError(null)
      try {
        const resp = await fetch(SOUND_BASE, { method: 'POST', body: file })
        const json = await resp.json().catch(() => null)
        if (!resp.ok || json?.ok !== true) {
          setError(uploadErrorKey(resp, json))
          return
        }
        bumpSoundUrl()
        await refreshStatus(setStatus)
        playSound()
      } catch (err) {
        setError(String(err))
      } finally {
        setBusy(false)
      }
    }

    function statusLabel(status, t) {
      if (status.source === 'uploaded') {
        const kb = Math.max(1, Math.round(status.size / 1024))
        return `${t('usingUploaded')} (${kb} KB)`
      }
      if (status.source === 'config') return t('usingConfig')
      return t('noSound')
    }
    //#endregion

    //#region 设置行 UI（主题化样式）
    const rowStyle = { padding: '12px 0', display: 'flex', flexDirection: 'column', gap: '10px' }
    const titleRowStyle = { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px' }
    const titleStyle = { fontWeight: 600, fontSize: '14px', color: 'var(--dsw-alias-label-primary)' }
    const controlStyle = { display: 'flex', alignItems: 'center', gap: '10px' }
    const sliderStyle = { flex: 1, minWidth: 0, margin: 0 }
    const percentStyle = { minWidth: '3em', textAlign: 'right', fontSize: '13px', color: 'var(--dsw-alias-label-tertiary)' }

    /** 滑块、开关与上传区域的主题样式（随插件生命周期注入/销毁）。 */
    const pluginCss = [
      /* 音量滑块：占满整行（flex:1） */
      `input[type="range"][data-dsh-sound-volume]{-webkit-appearance:none;appearance:none;height:4px;border-radius:2px;background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 35%,transparent);outline:none;cursor:pointer;width:100%}`,
      `input[type="range"][data-dsh-sound-volume]::-webkit-slider-thumb{-webkit-appearance:none;appearance:none;width:14px;height:14px;border-radius:50%;background:var(--dsw-alias-state-business-primary);border:2px solid var(--dsw-alias-label-primary-inverted);box-shadow:0 1px 2px rgb(0 0 0 / .25)}`,
      `input[type="range"][data-dsh-sound-volume]::-moz-range-thumb{width:12px;height:12px;border-radius:50%;background:var(--dsw-alias-state-business-primary);border:2px solid var(--dsw-alias-label-primary-inverted)}`,
      `input[type="range"][data-dsh-sound-volume]:focus-visible{box-shadow:0 0 0 2px color-mix(in srgb,var(--dsw-alias-state-business-primary) 45%,transparent)}`,
      /* 功能开关（role=switch，结构对齐产品内置开关） */
      `.dshma-switch{box-sizing:border-box;flex:none;background:transparent;border:0;padding:0;margin:0;cursor:pointer;display:inline-flex;align-items:center;border-radius:9px}`,
      `.dshma-switch:focus-visible{outline:1px solid var(--dsw-alias-state-business-primary);outline-offset:2px}`,
      `.dshma-switchTrack{background:var(--dsw-alias-border-l2);width:32px;height:18px;border-radius:9px;position:relative;display:inline-block;transition:background-color .12s}`,
      `.dshma-switchThumb{background:var(--dsw-alias-bg-layer-1);width:14px;height:14px;border-radius:50%;position:absolute;top:2px;left:2px;transition:transform .12s;box-shadow:0 1px 2px rgb(0 0 0 / .3)}`,
      `.dshma-switchTrack[data-on="true"]{background:var(--dsw-alias-state-business-primary)}`,
      `.dshma-switchTrack[data-on="true"] .dshma-switchThumb{transform:translateX(14px)}`,
      /* 上传区域：空态（虚线可点击） */
      `.dshma-zone{border-radius:8px;padding:12px;display:flex;align-items:center;gap:10px;width:100%;box-sizing:border-box}`,
      `.dshma-zone-empty{border:1.5px dashed var(--dsw-alias-border-l3);background:transparent;cursor:pointer;flex-direction:column;text-align:center;gap:4px;transition:border-color .15s ease,background-color .15s ease}`,
      `.dshma-zone-empty:hover,.dshma-zone-empty:focus-visible{border-color:var(--dsw-alias-state-business-primary);background:var(--dsw-alias-interactive-bg-hover-accent);outline:none}`,
      `.dshma-zone-empty[data-busy="true"]{opacity:.6;cursor:default;pointer-events:none}`,
      `.dshma-zone-title{font-size:13px;font-weight:500;color:var(--dsw-alias-label-primary);display:inline-flex;align-items:center;gap:6px}`,
      `.dshma-zone-hint{font-size:12px;color:var(--dsw-alias-label-dimmed)}`,
      /* 上传区域：已上传（实线） */
      `.dshma-zone-filled{border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1)}`,
      `.dshma-zone-status{font-size:13px;color:var(--dsw-alias-label-primary);flex:1;display:inline-flex;align-items:center;gap:6px;min-width:0}`,
      `.dshma-zone-actions{display:inline-flex;align-items:center;gap:6px;flex-shrink:0}`,
      /* 错误提示 */
      `.dshma-error{font-size:12px;color:var(--dsw-alias-state-error-primary);text-align:center}`,
    ].join('\n')

    function pickFile(fileRef) {
      fileRef.current?.click()
    }

    function VolumeRow(props) {
      const t = typeof props.t === 'function' ? props.t : (key) => zh[key]
      const [volume, setVolume] = react.useState(loadVolume)
      const [enabledUi, setEnabledUi] = react.useState(enabled)
      const [status, setStatus] = react.useState({ source: 'loading', size: 0, mime: null })
      const [error, setError] = react.useState(null)
      const [busy, setBusy] = react.useState(false)
      const fileRef = react.useRef(null)
      const setters = { setStatus, setError, setBusy }

      react.useEffect(() => {
        refreshStatus(setStatus)
      }, [])

      const commit = (next) => {
        const n = clampVolume(next)
        setVolume(n)
        saveVolume(n)
        ensureAudio().volume = n / 100
      }

      const toggleEnabled = () => {
        enabled = !enabled
        saveEnabled(enabled)
        setEnabledUi(enabled)
      }

      const uploaded = status.source === 'uploaded'
      const zoneClassName = uploaded ? 'dshma-zone dshma-zone-filled' : 'dshma-zone dshma-zone-empty'
      const zoneProps = uploaded ? {} : {
        role: 'button',
        tabIndex: 0,
        onClick: () => pickFile(fileRef),
        onKeyDown: (event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            pickFile(fileRef)
          }
        },
      }

      return react.createElement('div', { style: rowStyle },
        react.createElement('div', { style: titleRowStyle },
          react.createElement('div', { style: titleStyle }, t('title')),
          react.createElement('button', {
            type: 'button',
            role: 'switch',
            'aria-checked': enabledUi,
            className: 'dshma-switch',
            onClick: toggleEnabled,
          },
            react.createElement('span', {
              className: 'dshma-switchTrack',
              'data-on': enabledUi || undefined,
              'aria-hidden': 'true',
            },
              react.createElement('span', { className: 'dshma-switchThumb' }),
            ),
          ),
        ),
        react.createElement('div', { style: controlStyle },
          react.createElement('input', {
            type: 'range', min: 0, max: 100, step: 1, value: volume,
            style: sliderStyle,
            'data-dsh-sound-volume': '',
            'aria-label': t('title'),
            onChange: (event) => commit(event.target.value),
          }),
          react.createElement('span', { style: percentStyle }, volume + '%'),
          react.createElement(Button, {
            variant: 'outline', size: 'sm', type: 'button',
            icon: react.createElement(IconPlay, {}),
            onClick: () => playSound(),
          }, t('preview')),
        ),
        react.createElement('input', {
          ref: fileRef,
          type: 'file',
          accept: 'audio/*,.wav,.mp3,.ogg,.oga,.m4a,.mp4,.flac',
          style: { display: 'none' },
          onChange: (event) => {
            const file = event.target.files?.[0]
            event.target.value = ''
            if (file !== undefined) uploadAudio(file, setters)
          },
        }),
        react.createElement('div', {
          className: zoneClassName,
          'data-busy': busy ? 'true' : 'false',
          ...zoneProps,
        },
          uploaded
            ? [
                react.createElement('span', { className: 'dshma-zone-status', key: 'status' },
                  react.createElement(IconCheck, {}),
                  statusLabel(status, t),
                ),
                react.createElement('div', { className: 'dshma-zone-actions', key: 'actions' },
                  react.createElement(Button, {
                    variant: 'outline', size: 'sm', type: 'button',
                    icon: react.createElement(IconPaperclip, {}),
                    disabled: busy,
                    onClick: () => pickFile(fileRef),
                  }, t('replace')),
                ),
              ]
            : [
                react.createElement('span', { className: 'dshma-zone-title', key: 'title' },
                  react.createElement(IconPaperclip, {}),
                  busy ? t('uploading') : t('zoneEmpty'),
                ),
                react.createElement('span', { className: 'dshma-zone-hint', key: 'hint' },
                  status.source === 'config' ? t('zoneConfigHint') : t('zoneHint'),
                ),
              ],
        ),
        error !== null && react.createElement('div', { className: 'dshma-error', key: 'error' }, t(error)),
      )
    }
    //#endregion

    //#region 插件主体
    // locale 必须注入：否则 apply 可能在 locale 服务提供前运行，字典注册被跳过，
    // 设置行会显示字面量 key（"title"/"preview"）。
    // 事件注册表刻意不进 inject：rc.6 用的 conversationEvents 在 rc.2 已不存在，
    // 硬注入会让本插件在新客户端永远 pending，而 rc.2 把"entry 永远 pending"
    // 判定为 web boot 失败。改为运行时解析（见 eventRegistry）。
    const inject = ['slots', 'locale']

    function apply(ctx) {
      installGestureUnlock(ctx)

      // 0) 注入主题样式（随插件卸载销毁）
      ctx.effect(() => {
        const tag = document.createElement('style')
        tag.dataset.plugin = 'dsh-plugin-mission-accomplished'
        tag.textContent = pluginCss
        document.head.appendChild(tag)
        return () => tag.remove()
      }, 'mission-accomplished plugin styles')

      // 1) 回答完成音效触发
      attachConversationSound(ctx)

      // 2) 设置页音量行
      const locale = ctx.get('locale')
      if (locale !== undefined) {
        ctx.effect(() => locale.register(NS, { zh, en }), 'mission-accomplished dictionaries')
      }
      ctx.slots.inject('settings.general.item', () => ctx.slots.register({
        name: 'settings.general.item',
        id: 'mission-accomplished',
        order: 90,
        locale: NS,
      }, VolumeRow))
    }
    //#endregion

    exports.apply = apply
    exports.inject = inject
    exports.name = NS
    return module.exports
  },
})
