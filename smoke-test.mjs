/**
 * 冒烟测试：用假 cordis ctx 挂载插件的 webServer 路由，起本地 http 服务器
 * 跑通 GET status → POST 上传 → GET sound → DELETE 清除 → 跨源拒绝。
 */
import { createServer } from 'node:http'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import plugin from 'file:///E:/deepseek/dsh-plugin-mission-accomplished/lib/index.js'

/** 生成一个最小的合法 WAV（44 字节头 + 静音数据），不依赖任何外部音频文件。 */
function makeWav(dataBytes = 8000) {
  const b = Buffer.alloc(44 + dataBytes)
  b.write('RIFF', 0)
  b.writeUInt32LE(36 + dataBytes, 4)
  b.write('WAVE', 8)
  b.write('fmt ', 12)
  b.writeUInt32LE(16, 16)
  b.writeUInt16LE(1, 20) // PCM
  b.writeUInt16LE(1, 22) // mono
  b.writeUInt32LE(8000, 24) // sample rate
  b.writeUInt32LE(8000 * 2, 28) // byte rate
  b.writeUInt16LE(2, 32) // block align
  b.writeUInt16LE(16, 34) // bits
  b.write('data', 36)
  b.writeUInt32LE(dataBytes, 40)
  return b
}

// 用临时目录作为 DSH_HOME，避免污染真实用户数据
process.env.DSH_HOME = mkdtempSync(join(tmpdir(), 'dshma-test-'))

const routes = new Map()
const fakeWebServer = {
  register: ({ path, handler }) => {
    routes.set(path, handler)
    return () => routes.delete(path)
  },
}
const ctx = {
  webServer: fakeWebServer,
  logger: { info: () => {}, warn: () => {} },
  effect: (callback) => {
    const disposers = callback()
    return () => { for (const d of disposers) d() }
  },
}
plugin.apply(ctx, { debug: false })

const server = createServer((req, res) => {
  const pathname = new URL(req.url, 'http://x').pathname
  const handler = routes.get(pathname)
  if (!handler) { res.statusCode = 404; res.end('nf'); return }
  handler(req, res)
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const base = `http://127.0.0.1:${server.address().port}`
const sound = `${base}/plugins/mission-accomplished/sound`
const status = `${base}/plugins/mission-accomplished/status`

const results = []
function check(name, ok, extra = '') {
  results.push(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  (' + extra + ')' : ''}`)
}

// 1) 初始状态：无音频
let r = await fetch(status)
let j = await r.json()
check('status initial = none', r.status === 200 && j.source === 'none', JSON.stringify(j))

// 2) 上传一个真实 WAV（魔数识别）
const wav = makeWav()
r = await fetch(sound, { method: 'POST', body: new Uint8Array(wav) })
j = await r.json()
check('upload wav = ok', r.status === 200 && j.ok === true, JSON.stringify(j))

// 3) 状态变为 uploaded
r = await fetch(status)
j = await r.json()
check('status after upload = uploaded', j.source === 'uploaded' && j.size === wav.length, JSON.stringify(j))

// 4) GET sound 返回原字节
r = await fetch(sound)
const got = Buffer.from(await r.arrayBuffer())
check('GET sound bytes match', r.status === 200 && r.headers.get('content-type') === 'audio/wav' && got.equals(wav))

// 5) 上传垃圾数据 → 400
r = await fetch(sound, { method: 'POST', body: new Uint8Array(Buffer.from('this is not audio')) })
j = await r.json()
check('upload garbage = 400', r.status === 400 && j.ok === false, JSON.stringify(j))

// 6) 跨源 POST → 403
r = await fetch(sound, { method: 'POST', headers: { Origin: 'http://evil.example' }, body: new Uint8Array(wav) })
j = await r.json()
check('cross-origin upload = 403', r.status === 403, JSON.stringify(j))

// 7) DELETE → 清除
r = await fetch(sound, { method: 'DELETE' })
j = await r.json()
check('delete = ok', r.status === 200 && j.ok === true, JSON.stringify(j))

// 8) 状态回到 none（无配置音效）
r = await fetch(status)
j = await r.json()
check('status after delete = none', j.source === 'none', JSON.stringify(j))

server.close()
console.log(results.join('\n'))
const failed = results.filter((x) => x.startsWith('FAIL')).length
console.log(`\n${results.length - failed}/${results.length} passed`)
process.exit(failed === 0 ? 0 : 1)
