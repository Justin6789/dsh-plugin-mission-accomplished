/**
 * dsh-plugin-mission-accomplished — Host half
 *
 * 音频来源（优先级从高到低）：
 *   1. 用户在设置页上传的自定义音频（持久化在 $DSH_HOME/plugin-data/
 *      mission-accomplished/sound.<ext>，重启不丢失）；
 *   2. 配置的 soundFile（启动时读入内存）。
 *
 * 端点（全部为精确路由，优先于 client-modules 的 /plugins 前缀路由）：
 *   GET    /plugins/mission-accomplished/sound   返回当前生效的音频（带正确 MIME）
 *   POST   /plugins/mission-accomplished/sound   上传音频（≤10MB，校验魔数，限同源）
 *   DELETE /plugins/mission-accomplished/sound   清除上传的音频（回退到配置音效）
 *   GET    /plugins/mission-accomplished/status  返回 { source, size, mime }
 *
 * 设计要点：
 *   - 上传的文件按魔数识别格式（wav/mp3/ogg/m4a/flac），不信任 Content-Type；
 *   - 上传/删除仅接受同源请求（Origin 与 Host 一致），阻断跨站写入；
 *   - 音频字节缓存在内存，播放请求零磁盘 IO。
 *
 * 配置（loader 条目 config）：
 *   soundFile  可选。默认音效的 WAV 绝对路径（上传后会优先于它生效）。
 *   debug      可选。打印日志（默认 false）。
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { extname, join, resolve } from 'node:path'

export const name = 'mission-accomplished'

const ROUTE_SOUND = '/plugins/mission-accomplished/sound'
const ROUTE_STATUS = '/plugins/mission-accomplished/status'
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024

const MIME_BY_EXT = {
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.mp4': 'audio/mp4',
  '.flac': 'audio/flac',
  '.aac': 'audio/aac',
}

/** 按魔数识别音频格式（wav/mp3/ogg/m4a/flac），返回扩展名或 null。 */
export function audioExt(buf) {
  if (buf.length >= 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WAVE') return '.wav'
  if (buf.length >= 4 && buf.toString('latin1', 0, 4) === 'OggS') return '.ogg'
  if (buf.length >= 4 && buf.toString('latin1', 0, 4) === 'fLaC') return '.flac'
  if (buf.length >= 8 && buf.toString('latin1', 4, 8) === 'ftyp') return '.m4a'
  if (buf.length >= 3 && buf.toString('latin1', 0, 3) === 'ID3') return '.mp3'
  if (buf.length >= 2 && buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0) return '.mp3'
  return null
}

/** 上传音频的持久化目录：$DSH_HOME/plugin-data/mission-accomplished/ */
export function storageDir(env = process.env) {
  const home = env.DSH_HOME ?? join(homedir(), '.dsh')
  return join(home, 'plugin-data', 'mission-accomplished')
}

function writeJson(res, statusCode, value) {
  const body = JSON.stringify(value)
  res.statusCode = statusCode
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Content-Length', String(Buffer.byteLength(body)))
  res.end(body)
}

/** 同源检查：浏览器请求带 Origin 时，其 host 必须与 Host 头一致。 */
function sameOrigin(req) {
  const origin = req.headers.origin
  if (origin === undefined || origin === '') return true
  try {
    return new URL(origin).host === req.headers.host
  } catch {
    return false
  }
}

/** 收集请求体，超过上限即拒绝。 */
function collectBody(req, cap) {
  return new Promise((resolveBody, reject) => {
    const chunks = []
    let received = 0
    req.on('data', (chunk) => {
      received += chunk.length
      if (received > cap) {
        reject(new Error('too-large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolveBody(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

export default {
  name,
  /** webServer 是硬依赖：必须在服务提供后才激活，否则启动早期会拿不到路由服务。 */
  inject: ['webServer'],
  apply(ctx, config = {}) {
    const debug = config.debug === true
    const webServer = ctx.webServer

    const rawConfigSound = typeof config.soundFile === 'string' && config.soundFile !== '' ? config.soundFile : ''
    const configSound = rawConfigSound === '' ? null : resolve(rawConfigSound)

    let configBytes = null
    if (configSound !== null) {
      try {
        if (!existsSync(configSound)) throw new Error(`sound file not found: ${configSound}`)
        configBytes = readFileSync(configSound)
        if (debug) ctx.logger.info(`[mission-accomplished] configured sound ready: ${configSound} (${configBytes.length} bytes)`)
      } catch (error) {
        ctx.logger.warn(`[mission-accomplished] ${String(error)} — upload audio from Settings, or fix soundFile`)
      }
    } else if (debug) {
      ctx.logger.info('[mission-accomplished] no soundFile configured — users can upload audio from Settings > General')
    }

    const dir = storageDir()

    /** 当前上传的自定义音频（内存缓存；POST/DELETE 后失效）。 */
    let uploaded = null
    function refreshUploaded() {
      let name = null
      try {
        name = readdirSync(dir).find((n) => n.startsWith('sound.') && MIME_BY_EXT[extname(n).toLowerCase()] !== undefined) ?? null
      } catch { /* 目录不存在 */ }
      if (name === null) {
        uploaded = null
        return
      }
      try {
        const path = join(dir, name)
        uploaded = { path, ext: extname(name).toLowerCase(), bytes: readFileSync(path) }
      } catch (error) {
        ctx.logger.warn(`[mission-accomplished] failed to read uploaded audio: ${String(error)}`)
        uploaded = null
      }
    }
    refreshUploaded()

    /** 当前生效的音频：上传优先，其次配置。 */
    const activeAudio = () => {
      if (uploaded !== null) return { ext: uploaded.ext, bytes: uploaded.bytes }
      return configBytes === null ? null : { ext: '.wav', bytes: configBytes }
    }

    const currentStatus = () => {
      if (uploaded !== null) return { source: 'uploaded', size: uploaded.bytes.length, mime: MIME_BY_EXT[uploaded.ext] ?? 'audio/wav' }
      if (configSound !== null) return { source: 'config', size: configBytes === null ? 0 : configBytes.length, mime: 'audio/wav' }
      return { source: 'none', size: 0, mime: null }
    }

    ctx.effect(() => [
      webServer.register({
        kind: 'exact',
        path: ROUTE_SOUND,
        handler: (req, res) => {
          if (req.method === 'GET') {
            const audio = activeAudio()
            if (audio === null) {
              res.statusCode = 404
              res.end('mission-accomplished: no audio configured')
              return
            }
            res.statusCode = 200
            res.setHeader('Content-Type', MIME_BY_EXT[audio.ext] ?? 'audio/wav')
            res.setHeader('Content-Length', String(audio.bytes.length))
            res.setHeader('Cache-Control', 'public, max-age=3600')
            res.end(audio.bytes)
            return
          }
          if (req.method === 'POST') {
            if (!sameOrigin(req)) {
              writeJson(res, 403, { ok: false, error: 'cross-origin upload rejected' })
              return
            }
            collectBody(req, MAX_UPLOAD_BYTES).then(async (body) => {
              if (body.length === 0) {
                writeJson(res, 400, { ok: false, error: 'empty body' })
                return
              }
              const ext = audioExt(body)
              if (ext === null) {
                writeJson(res, 400, { ok: false, error: 'unrecognized audio format (wav/mp3/ogg/m4a/flac)' })
                return
              }
              try {
                mkdirSync(dir, { recursive: true })
                for (const name of readdirSync(dir)) if (name.startsWith('sound.')) unlinkSync(join(dir, name))
                writeFileSync(join(dir, `sound${ext}`), body)
                refreshUploaded()
                if (debug) ctx.logger.info(`[mission-accomplished] uploaded audio saved (${body.length} bytes, ${ext})`)
                writeJson(res, 200, { ok: true, size: body.length, mime: MIME_BY_EXT[ext] })
              } catch (error) {
                ctx.logger.warn(`[mission-accomplished] failed to persist upload: ${String(error)}`)
                writeJson(res, 500, { ok: false, error: 'failed to persist upload' })
              }
            }).catch((error) => {
              writeJson(res, error.message === 'too-large' ? 413 : 400, {
                ok: false,
                error: error.message === 'too-large' ? 'audio too large (max 10 MB)' : 'upload failed',
              })
            })
            return
          }
          if (req.method === 'DELETE') {
            if (!sameOrigin(req)) {
              writeJson(res, 403, { ok: false, error: 'cross-origin delete rejected' })
              return
            }
            try {
              let removed = 0
              for (const name of readdirSync(dir)) if (name.startsWith('sound.')) {
                unlinkSync(join(dir, name))
                removed += 1
              }
              refreshUploaded()
              writeJson(res, 200, { ok: true, removed })
            } catch (error) {
              if (error.code === 'ENOENT') {
                refreshUploaded()
                writeJson(res, 200, { ok: true, removed: 0 })
                return
              }
              ctx.logger.warn(`[mission-accomplished] failed to clear upload: ${String(error)}`)
              writeJson(res, 500, { ok: false, error: 'failed to clear upload' })
            }
            return
          }
          res.statusCode = 405
          res.end()
        },
      }),
      webServer.register({
        kind: 'exact',
        path: ROUTE_STATUS,
        handler: (_req, res) => writeJson(res, 200, currentStatus()),
      }),
    ], 'mission-accomplished audio routes')
  },
}
