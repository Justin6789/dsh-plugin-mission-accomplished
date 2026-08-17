# dsh-plugin-mission-accomplished

> A DSH dual-face plugin: plays a sound in the browser every time an assistant
> turn completes, with an adjustable volume slider in Settings.
> 中文说明见下文。

DSH **双面插件**：每当主会话中助手的一轮回答**正常完成**时，在浏览器里播放一段
音效，并且**音量可以在设置页里实时调整**（设置 → 通用设置 → 回答完成音效）。

- **Host 半边**（`lib/index.js`）：把配置的 WAV 文件通过
  `/plugins/mission-accomplished/sound.wav` 精确路由提供给浏览器。
- **Client 半边**（`lib/client.js`）：
  - 通过 `conversationEvents` 注册 state-only 定义监听 `turn/end`，过滤
    「completed 且刚发生（20 秒内）」的轮次后播放——页面加载的历史轮次不响，
    中断/报错的轮次不响；
  - 在设置页提供 0–100 音量滑块 + 试听按钮，音量保存在浏览器 localStorage，
    回答完成与试听共用同一音量。

## ⚠️ 声音文件：不随仓库分发

本仓库**不包含任何音频素材**，原因：

- 音频版权归属其来源方（例如游戏 UI 音效），即使**非商用**，把音频文件公开
  分发仍可能构成侵权或违反其用户协议；
- 插件本身通过 `soundFile` 配置指向你自己的音频文件，**只引用、不分发**。

请使用你有权使用的音频（自制、免费授权、CC0 等）。

## 安装

需要已安装 DSH 与 pnpm（`dsh plugin` 内部转发给 pnpm）。

```sh
# 方式一：GitHub 仓库地址
dsh plugin --profile web add https://github.com/Justin6789/dsh-plugin-mission-accomplished

# 方式二：本地路径（先 clone 或下载）
dsh plugin --profile web add /path/to/dsh-plugin-mission-accomplished
```

### 手动挂载（无 pnpm 时的备选）

1. 把本插件目录链接/复制进 profile 的 node_modules：
   `C:\Users\<you>\.dsh\profiles\node_modules\dsh-plugin-mission-accomplished`；
2. 编辑 profile 的 `cordis.patch.yml`
   （`C:\Users\<you>\.dsh\profiles\web\cordis.patch.yml`），加入：

```yaml
- insert:
    - id: mission-accomplished
      name: dsh-plugin-mission-accomplished
      config:
        soundFile: E:\your\sound\file.wav
```

3. 重启 `dsh web`。

## 配置

| 键 | 必填 | 说明 |
|---|---|---|
| `soundFile` | ✅ | 要播放的 WAV 文件**绝对路径**。未配置时插件休眠并输出指引 |
| `debug` | | `true` 时打印 Host 日志（默认 `false`） |

`soundFile` 建议写在你**自己的 profile** 的 `cordis.patch.yml` 里覆盖（如上），
而不是改本插件 bundle 内的默认 patch。

## 工作原理

```
agent-loop 每轮结束追加 turn/end（reason.kind = completed）
  → 浏览器会话窗口收到事件（client 的 conversationEvents 定义）
  → 过滤：仅最近 20 秒内完成的轮次（排除历史回放）
  → <audio src="/plugins/mission-accomplished/sound.wav">.play()
  → Host 半边从 soundFile 读取字节、按请求提供（精确路由优先于 /plugins 前缀）
```

为什么用浏览器播放而不是 Host 播放：DSH 的设置通道对自定义命名空间是白名单
封闭的，自定义 Client→Host RPC 也是封闭的；而 `<audio>.volume` 是浏览器原生
音量控制，滑块直接映射，无需任何 Host 往返。

## 已知限制

- **自动播放策略**：浏览器要求页面先有过一次用户交互（点发送即是）；
  被拦截时会在下一次点击/按键时自动补播。
- **视图切换**：回答完成瞬间若停留在其他视图标签（如轨迹页），声音可能延迟
  到切回聊天视图才播放（播放挂接在会话事件上，事件流本身不依赖视图）。

## 许可

插件代码：**MIT**（见 [LICENSE](LICENSE)）。

音频素材：**不在本仓库内**，其版权与使用边界由你自行确认。
