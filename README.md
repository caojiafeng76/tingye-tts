# 听页 · 网页朗读

独立开发的 Chrome 扩展，支持朗读网页正文或选区、逐句高亮和续读。语音由火山引擎「豆包语音合成」提供，默认音色为「甜美桃子 2.0」。需要 Chrome 116 或更高版本。

[从 Chrome 网上应用店安装「听页 · 网页朗读」](https://chromewebstore.google.com/detail/%E5%90%AC%E9%A1%B5-%C2%B7-%E7%BD%91%E9%A1%B5%E6%9C%97%E8%AF%BB/ckngfadonchhkildkhgilhgobfikglfk?hl=zh-CN) · [在 B 站观看 30 秒演示](https://www.bilibili.com/video/BV1AGUazNEkj/)

[![听页 · 让网页读给你听，点击观看 B 站演示](store/images/tingye-tts-cover.png)](https://www.bilibili.com/video/BV1AGUazNEkj/)

## 使用

1. 打开扩展选项，阅读[隐私政策](https://gist.github.com/caojiafeng76/b2870bd9a8126a0e5bc372f90f633dc9)，同意云端朗读后填写自己的火山引擎凭证，点击「试听」。合成文字和预取可能消耗额度或产生费用。
   - 新版控制台：API Key
   - 旧版控制台：AppID + Access Token
2. 在普通网页上开始朗读，有三种方式：
   - 点工具栏图标；
   - 按 `Ctrl+Shift+U`（再按一次关闭）；
   - 右键选「大声朗读此页」或「朗读选中文字」。

页面顶部的工具栏可以播放/暂停、切换上一句/下一句、调语速、换音色。点击正文里的某一句可以直接跳过去。

> 2.0 音色需要在火山引擎控制台开通「豆包语音合成 2.0」。如果要用其他音色或声音复刻，选「自定义音色」，填写 speaker 和资源 ID。

## 续读和快捷键

再次打开同一篇文章并启动朗读时，默认从上次实际听到的那一句开头继续。点击工具栏的「从头」可以重新朗读。用图标或快捷键启动时，当前选中文字的位置优先。右键「朗读选中文字」只读选区，不读取或更新正文进度。

文章有改动时，插件会根据原句和前后文重新定位。找不到可靠匹配时，从当前视口内的第一句开始。正文读完自动清除断点。进度仅保存在本机，最多记录 100 篇，保存内容为网址摘要、句序和句子指纹。无痕窗口不记录进度。选项页可以关闭续读或清空全部进度。

| 默认快捷键 | 操作 |
|---|---|
| `Ctrl+Shift+U` | 启动或关闭朗读 |
| `Alt+Shift+K` | 暂停或继续 |
| `Alt+Shift+←` | 上一句 |
| `Alt+Shift+→` | 下一句 |

暂停、继续和切句只控制当前标签页已打开的朗读工具栏。快捷键被占用时，可在选项页查看实际分配结果，点击「修改快捷键」重新设置。

## 开发

1. 安装依赖并构建：`pnpm install && pnpm build`
2. 打开 `chrome://extensions`，开启「开发者模式」，点「加载已解压的扩展程序」，选择 `.output/chrome-mv3`。

```bash
pnpm dev        # 启动带热更新的 Chrome
pnpm test       # 单元测试（正文与选区、续读与快捷键、音频流、播放队列、试听与缓存）
pnpm compile    # 类型检查
pnpm test:e2e   # 重新构建并运行浏览器测试
pnpm check      # 类型检查、单元测试、生产构建、浏览器测试

# 用真实凭证直接测一次火山接口，结果保存为 mp3
VOLC_API_KEY=xxx node scripts/test-volc.ts [speaker] [resourceId] [out.mp3]
```

### 自动化验证

首次在本机运行完整检查时安装 Playwright 使用的 Chromium。CI 使用 Node.js 26 和 pnpm 12.4.1。

```bash
pnpm install --frozen-lockfile
pnpm exec playwright install --no-shell chromium
pnpm check
```

- 浏览器测试在独立的临时用户配置中加载扩展副本。测试副本只连接本机 HTTP 服务，使用自动生成的静音 MP3，不需要火山引擎凭证、现有浏览器配置或本地音频文件。
- 测试覆盖边收边播、断流重试、取消请求、多标签页切换、选区保护、刷新后续读、读完清除进度、设置保存和试听鉴权。通过扩展消息触发播放控制，系统快捷键冲突和真实音色仍需在目标设备上确认。
- 失败时查看 `.output/playwright/`。修改测试后可用 `pnpm exec playwright test --grep "长文"` 单独重跑匹配用例。修改扩展代码后先重新构建。
- GitHub Actions 在推送和拉取请求时执行相同的完整检查。

## 结构

| 路径 | 作用 |
|---|---|
| `entrypoints/background.ts` | 处理图标点击、快捷键和右键菜单；按需注入 content script；在 tab 和 offscreen 之间转发消息 |
| `entrypoints/offscreen/` | 按句播放 MP3，串行预取并预装载后面 2 句。同一凭证下最多缓存 60 条合成结果 |
| `entrypoints/content/` | 正文提取（Readability）、分句（`Intl.Segmenter`）、高亮（CSS Custom Highlight API）、工具栏 |
| `entrypoints/options/` | 管理凭证、音色、语速和续读设置，试听音色，查看快捷键 |
| `lib/progress.ts`、`lib/progress-store.ts` | 定位上次朗读的句子，在后台按顺序保存和清除阅读进度 |
| `lib/tts/volc.ts` | 火山 V3 HTTP Chunked 单向流式接口客户端 |

说明：
- 音频放在 offscreen 文档里播放，原因有二：一是不受页面 CSP 限制；二是火山接口的 CORS 不允许 `X-Api-Key` 请求头，只有带 `host_permissions` 的扩展页面能直接调用。
- 正文朗读使用 `MediaSource` 边收边播。浏览器不支持 MP3 流式解码或解码失败时，使用同一次请求的完整音频。
- 合成请求连续 30 秒没有收到数据时会中止。遇到超时或响应被截断时，点击播放可重试当前句。
- 暂停会保留当前句的播放位置，允许当前句合成完毕，并中止未完成的预取。跳到预取中的句子会复用该请求。
- 停止、切换音色、跳出预取范围或离开页面会中止不再需要的请求。已发送的文字无法撤回，费用以服务端记录为准。
- 调整语速只改变 `playbackRate`。更换鉴权凭证会清空旧缓存并暂停朗读，点击继续后用新凭证重新合成当前句。
- 凭证和进度以 AES-GCM 加密保存在本机。密钥由扩展自己的 IndexedDB 保存，不能防止有权操作同一浏览器配置的人使用扩展。

## Chrome 网上应用店

商店文案、权限说明、测试步骤和素材见 [store/LISTING.md](store/LISTING.md)。发布新版本时更新 `package.json` 中的版本号，运行 `pnpm check` 和 `pnpm zip`，将 `.output/tingye-tts-<版本>-chrome.zip` 上传到开发者后台。使用 `pnpm exec playwright test -c tests/store/playwright.config.ts` 可基于刚构建的扩展和本机模拟语音生成商店截图及宣传图。修改数据处理方式时，需同步更新本地与线上隐私政策及商店声明。
