/**
 * dsh-plugin-mission-accomplished — Host half
 *
 * 只做一件事：把音效文件（WAV）通过 webServer 的精确路由提供给浏览器。
 *
 * 声音的播放、音量控制都在浏览器侧完成（见 lib/client.js）：
 *   - <audio> 元素自带 volume（0..1），音量滑块直接映射；
 *   - 用户手势与自动播放策略天然一致（点发送/试听都是手势）。
 *
 * 设计要点：
 *   - 精确路由优先于 client-modules 的 /plugins 前缀路由（webserver 先查
 *     exact 表再查前缀表），所以 /plugins/mission-accomplished/sound.wav
 *     不会被静态资源路由吞掉；
 *   - 文件字节在 apply 时读入内存并缓存，播放请求零磁盘 IO；
 *   - 未配置 soundFile 时插件保持休眠并给出指引，绝不默认指向某个
 *     绝对路径（音频不随插件分发，尊重音频版权）。
 *
 * 配置（loader 条目 config）：
 *   soundFile  必填。要提供的 WAV 文件绝对路径。
 *   debug      可选。打印日志（默认 false）。
 */

import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

export const name = 'mission-accomplished'

const SOUND_ROUTE = '/plugins/mission-accomplished/sound.wav'

export default {
  name,
  /** webServer 是硬依赖：必须在服务提供后才激活，否则启动早期会拿不到路由服务。 */
  inject: ['webServer'],
  apply(ctx, config = {}) {
    const debug = config.debug === true
    const webServer = ctx.webServer

    const rawSound = typeof config.soundFile === 'string' && config.soundFile !== ''
      ? config.soundFile
      : ''
    if (rawSound === '') {
      ctx.logger.warn(
        '[mission-accomplished] no soundFile configured — set it on the plugin entry config in your profile cordis.patch.yml (see README); the plugin stays dormant until then',
      )
      return
    }
    const soundFile = resolve(rawSound)

    let bytes = null
    try {
      if (!existsSync(soundFile)) throw new Error(`sound file not found: ${soundFile}`)
      bytes = readFileSync(soundFile)
      if (debug) ctx.logger.info(`[mission-accomplished] serving ${soundFile} (${bytes.length} bytes) at ${SOUND_ROUTE}`)
    } catch (error) {
      ctx.logger.warn(`[mission-accomplished] ${String(error)} — the route answers 404 until the config is fixed`)
    }

    ctx.effect(() => webServer.register({
      kind: 'exact',
      path: SOUND_ROUTE,
      handler: (_req, res) => {
        if (bytes === null) {
          res.statusCode = 404
          res.setHeader('Content-Type', 'text/plain; charset=utf-8')
          res.end('mission-accomplished: sound file missing')
          return
        }
        res.statusCode = 200
        res.setHeader('Content-Type', 'audio/wav')
        res.setHeader('Content-Length', String(bytes.length))
        res.setHeader('Cache-Control', 'public, max-age=3600')
        res.end(bytes)
      },
    }), 'mission-accomplished sound route')
  },
}
