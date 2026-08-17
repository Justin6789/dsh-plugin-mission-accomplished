/**
 * dsh-plugin-mission-accomplished — Client half
 *
 * 1. 每次「主会话」中助手的一轮回答正常完成（turn/end 且 reason=completed）
 *    时播放音效：通过 conversationEvents 注册一个 state-only 定义，
 *    在事件回调里判断完成时间是否足够新（过滤页面加载的历史轮次）。
 * 2. 「通用设置」里提供音量行：
 *    - 0–100 音量滑块 + 百分比 + 试听按钮（音量存 localStorage）；
 *    - 上传自定义音频（POST 到 Host 端点，持久化在 $DSH_HOME）；
 *    - 清除上传（回退到配置音效）；状态文本显示当前音频来源。
 *
 * 音频由 Host half 提供（/plugins/mission-accomplished/sound）。
 * <audio>.volume 直接做音量控制，无需任何 Host 往返。
 */

window.__ModuleLoader__.load({
  id: 'dsh-plugin-mission-accomplished',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })
    const react = require('react')
    const primitives = require('@deepseek-ai/dsh-client-ui-primitives')
    const { Button, IconPlayOutline16, IconTrashOutline16 } = primitives

    //#region 常量与音效控制器
    const NS = 'mission-accomplished'
    const VOLUME_KEY = 'dsh.mission-accomplished.volume'
    const SOUND_BASE = '/plugins/mission-accomplished/sound'
    const STATUS_URL = '/plugins/mission-accomplished/status'
    const DEFAULT_VOLUME = 80
    /** 完成时间距今超过该窗口的 turn/end 视为历史轮次，不播放。 */
    const LIVE_WINDOW_MS = 20000
    const KIND = 'mission-accomplished-turn-sound'

    const zh = {
      title: '回答完成音效',
      preview: '试听',
      upload: '上传音频',
      uploading: '上传中…',
      clear: '清除上传',
      usingConfig: '使用配置音效',
      usingUploaded: '已上传自定义音效',
      noSound: '未配置音效，可上传自定义音频',
      uploadFailed: '上传失败',
    }
    const en = {
      title: 'Answer sound',
      preview: 'Preview',
      upload: 'Upload audio',
      uploading: 'Uploading…',
      clear: 'Remove',
      usingConfig: 'Using configured sound',
      usingUploaded: 'Using uploaded sound',
      noSound: 'No sound configured — upload your own',
      uploadFailed: 'Upload failed',
    }

    let audio = null
    let pendingPlay = false
    /** 带缓存失效参数的音频 URL（上传/清除后更换参数，强制浏览器重新拉取）。 */
    let soundUrl = SOUND_BASE + '?v=' + Date.now()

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
        if (event.data?.reason?.kind !== 'completed') return context.state
        if (Date.now() - event.time > LIVE_WINDOW_MS) return context.state
        playSound()
        return context.state
      },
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

    async function uploadAudio(file, setters) {
      const { setStatus, setError, setBusy } = setters
      setBusy(true)
      setError(null)
      try {
        const resp = await fetch(SOUND_BASE, { method: 'POST', body: file })
        const json = await resp.json().catch(() => null)
        if (!resp.ok || json?.ok !== true) {
          setError(json?.error ?? 'uploadFailed')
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

    async function clearUpload(setters) {
      const { setStatus, setError, setBusy } = setters
      setBusy(true)
      setError(null)
      try {
        const resp = await fetch(SOUND_BASE, { method: 'DELETE' })
        const json = await resp.json().catch(() => null)
        if (!resp.ok || json?.ok !== true) {
          setError(json?.error ?? 'uploadFailed')
          return
        }
        bumpSoundUrl()
        await refreshStatus(setStatus)
      } catch (err) {
        setError(String(err))
      } finally {
        setBusy(false)
      }
    }

    function statusText(status, t) {
      if (status.source === 'uploaded') {
        const kb = Math.max(1, Math.round(status.size / 1024))
        return `${t('usingUploaded')} (${kb} KB)`
      }
      if (status.source === 'config') return t('usingConfig')
      return t('noSound')
    }
    //#endregion

    //#region 音量设置行（通用设置）
    const rowStyle = { padding: '12px 0', display: 'flex', flexDirection: 'column', gap: '8px' }
    const titleStyle = { fontWeight: 600, fontSize: '14px', color: 'var(--dsw-alias-label-primary)' }
    const controlStyle = { display: 'flex', alignItems: 'center', gap: '10px' }
    const sliderStyle = { flex: 1, maxWidth: 320, margin: 0 }
    const percentStyle = { minWidth: '3em', textAlign: 'right', fontSize: '13px', color: 'var(--dsw-alias-label-tertiary)' }
    const uploadRowStyle = { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }
    const statusStyle = { fontSize: '13px', color: 'var(--dsw-alias-label-tertiary)' }
    const errorStyle = { fontSize: '13px', color: 'var(--dsw-alias-state-error-primary)' }

    /** 主题化滑块：主色轨道与圆点，随亮/暗主题同步。 */
    const sliderCss = [
      `input[type="range"][data-dsh-sound-volume]{-webkit-appearance:none;appearance:none;height:4px;border-radius:2px;background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 35%,transparent);outline:none;cursor:pointer}`,
      `input[type="range"][data-dsh-sound-volume]::-webkit-slider-thumb{-webkit-appearance:none;appearance:none;width:14px;height:14px;border-radius:50%;background:var(--dsw-alias-state-business-primary);border:2px solid var(--dsw-alias-label-primary-inverted);box-shadow:0 1px 2px rgb(0 0 0 / .25)}`,
      `input[type="range"][data-dsh-sound-volume]::-moz-range-thumb{width:12px;height:12px;border-radius:50%;background:var(--dsw-alias-state-business-primary);border:2px solid var(--dsw-alias-label-primary-inverted)}`,
      `input[type="range"][data-dsh-sound-volume]:focus-visible{box-shadow:0 0 0 2px color-mix(in srgb,var(--dsw-alias-state-business-primary) 45%,transparent)}`,
    ].join('\n')

    function VolumeRow(props) {
      const t = typeof props.t === 'function' ? props.t : (key) => zh[key]
      const [volume, setVolume] = react.useState(loadVolume)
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

      return react.createElement('div', { style: rowStyle },
        react.createElement('div', { style: titleStyle }, t('title')),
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
            icon: react.createElement(IconPlayOutline16, {}),
            onClick: () => playSound(),
          }, t('preview')),
        ),
        react.createElement('div', { style: uploadRowStyle },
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
          react.createElement(Button, {
            variant: 'ghost', size: 'sm', type: 'button',
            disabled: busy,
            onClick: () => fileRef.current?.click(),
          }, busy ? t('uploading') : t('upload')),
          status.source === 'uploaded' && react.createElement(Button, {
            variant: 'ghost', size: 'sm', type: 'button',
            icon: react.createElement(IconTrashOutline16, {}),
            disabled: busy,
            onClick: () => clearUpload(setters),
          }, t('clear')),
          status.source !== 'loading' && react.createElement('span', { style: statusStyle }, statusText(status, t)),
        ),
        error !== null && react.createElement('div', { style: errorStyle }, t('uploadFailed') + (error === 'uploadFailed' ? '' : `: ${error}`)),
      )
    }
    //#endregion

    //#region 插件主体
    // locale 必须注入：否则 apply 可能在 locale 服务提供前运行，字典注册被跳过，
    // 设置行会显示字面量 key（"title"/"preview"）。
    const inject = ['slots', 'conversationEvents', 'locale']

    function apply(ctx) {
      installGestureUnlock(ctx)

      // 0) 注入滑块主题样式（随插件卸载销毁）
      ctx.effect(() => {
        const tag = document.createElement('style')
        tag.dataset.plugin = 'dsh-plugin-mission-accomplished'
        tag.textContent = sliderCss
        document.head.appendChild(tag)
        return () => tag.remove()
      }, 'mission-accomplished slider styles')

      // 1) 回答完成音效触发
      const conversationEvents = ctx.get('conversationEvents')
      if (conversationEvents === undefined) {
        ctx.logger.warn('[mission-accomplished] conversationEvents service unavailable — completion sound disabled')
      } else {
        ctx.effect(() => conversationEvents.register(turnSoundDefinition), 'mission-accomplished conversation definition')
      }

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
