# dsh-plugin-mission-accomplished

回答完成音效：每次助手回答完，自动播放一段你喜欢的音效。

## 功能

- **自动播放**：每轮回答正常完成时播放音效——被中断或报错的回答不响，翻看历史记录不响
- **音量调节**：设置 → 通用设置 → 回答完成音效，滑块实时调节（0–100），记住你的选择
- **开关**：一行开关随时启用/关闭，不影响试听和上传
- **上传自己的音频**：不用改任何配置，直接在设置页上传本地音频（wav / mp3 / ogg / m4a / flac，≤10MB），上传后立即生效，再传一次即替换
- **试听**：随时点「试听」确认当前音效
- **跟随主题**：亮/暗主题下都是原生控件样式

## 快速开始

```sh
dsh plugin --profile web add https://github.com/Justin6789/dsh-plugin-mission-accomplished
```

装好后**重启 `dsh web`**，打开 **设置 → 通用设置 → 回答完成音效**：

1. 点虚线框上传一个音频文件；
2. 拖动滑块调音量，点「试听」确认；
3. 完成——以后每次回答结束都会按这个音量播放；不想用时点右上角开关关掉。

不想走页面，也可以直接配置默认音效（profile 的 `cordis.patch.yml`）：

```yaml
- insert:
    - id: mission-accomplished
      name: dsh-plugin-mission-accomplished
      config:
        soundFile: D:\sounds\done.wav
```

## 说明

- **不包含音频**：请使用你有权使用的音频（自制、免费授权、CC0 等）；上传的文件保存在 `$DSH_HOME/plugin-data/mission-accomplished/`，重启不丢
- **原理**：回答完成事件触发浏览器播放；音量/开关/上传都在设置页完成，改这些**不需要重启**
- **版本兼容**：同一份 client bundle 同时支持两代客户端的事件注册表——`0.1.0-rc.6` 的 `conversationEvents` 服务，以及 `0.2.0-rc.2` 起改名的 `uiConversation.events`。插件**不把版本专属服务写进 `inject`**：`0.2.0-rc.2` 已经没有 `conversationEvents`，硬注入会让插件永远 pending，而新版会把「entry 永远 pending」直接判定为 web boot 失败（表现为网页端起不来）。图标名同样跨版本回退（rc.6 的 `Icon*Outline16` / rc.2 的 `Icon*OutlineRegular`）。
- **自动播放限制**：浏览器要求页面至少点击过一次才允许自动播放（点发送即是）；万一被拦截，下一次点击/按键时会自动补播

## 许可

MIT（见 [LICENSE](LICENSE)）；音频素材不在仓库内，版权由使用者自行确认。
