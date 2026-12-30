# 听页 · 网页朗读

## 商店字段

| 字段 | 填写内容 |
| --- | --- |
| 商店地址 | [听页 · 网页朗读](https://chromewebstore.google.com/detail/%E5%90%AC%E9%A1%B5-%C2%B7-%E7%BD%91%E9%A1%B5%E6%9C%97%E8%AF%BB/ckngfadonchhkildkhgilhgobfikglfk?hl=zh-CN) |
| 开发者后台 | [Chrome 网上应用店](https://chrome.google.com/webstore/devconsole) |
| 上传包 | [tingye-tts-0.2.0-chrome.zip](../.output/tingye-tts-0.2.0-chrome.zip) |
| 语言 | 简体中文 |
| 分类 | 无障碍功能（Accessibility） |
| 分发 | 公开，所有支持的地区 |
| 隐私政策 | [听页隐私政策](https://gist.github.com/caojiafeng76/b2870bd9a8126a0e5bc372f90f633dc9) |
| 图标 | [128 × 128](../public/icon/128.png) |
| 截图，按顺序上传 | [正文朗读](images/01-reading.png) · [选区朗读](images/02-selection.png) · [设置](images/03-settings.png)，均为 1280 × 800 |
| 宣传图 | [小图 440 × 280](images/promo-440x280.png) · [大图 1400 × 560](images/promo-1400x560.png) |

## 商店详细说明

听页把网页文章读给你听。你需要自备火山引擎豆包语音凭证，并开通对应的语音合成服务。扩展本身免费，朗读、预取和试听可能消耗你的服务额度或产生费用。

想听整篇文章，点击扩展图标即可。文字会随朗读逐句高亮，页面自动跟随。中途离开，下次打开同一篇文章再启动朗读，就能从上次听到的句子继续。

只想听一段时，选中文字，右键选择「朗读选中文字」。如果选中文字后直接点击扩展图标，听页会从选区所在的句子开始，接着读后面的正文。

播放时可以做什么

- 在页面顶部暂停、继续、切换前后句，或点击正文中的句子跳转。
- 在 0.75 倍到 2.5 倍之间调整速度，试听并切换音色，或配置自己的音色和资源 ID。
- 可在设置中另行授权 OpenAI 或 DeepSeek，首次听一本书时手动开启「小说模式」。听页根据文字区分旁白和角色，按场景预读，按书记住声音及明确的别名、关系和人物特征。支持纠正说话人、音色和别名，换声建议可先试听再确认。分析失效时可用旁白继续。
- 听页会记住同一域名下每本小说的默认存档和开关。点击「改变存档」可为整本书切换配音和剧情记忆，旧档仍保留。点击「关闭小说」后，换章也保持普通朗读。
- 在「管理小说档案」中可改名、按姓名或别名搜索、新建角色、指定性别和锁定音色，并用同一句话比较配音。试听暂停正文，按播放键继续。保存后从下一片段起使用新音色。
- 小说模式默认按书加密记住听过的关键情节，后续分析可参考相关摘要、事件、关系变化和身份揭示。可逐章查看、按书暂停或清空。
- 点击「从头」重新开始。可以关闭续读，或随时清空本机进度。

第一次使用

1. 打开扩展选项，阅读数据说明并允许云端朗读。
2. 在火山引擎豆包语音控制台获取自己的 API Key，填入设置页。旧版控制台可使用 AppID 和 Access Token。
3. 选择账号已开通的音色并点击「试听」。默认音色「小何 2.0」需要语音合成 2.0 服务。
4. 打开普通网页，点击扩展图标，或按 Ctrl+Shift+U。浏览器内部页面和应用商店等受限页面不支持朗读。

数据与隐私

听页只在你主动启动后读取当前网页。朗读或试听的文字、鉴权凭证和音色等参数通过 HTTPS 直接发送给火山引擎。播放时最多提前合成后两句，请勿朗读敏感内容。凭证和阅读进度在本机加密保存。你可以随时在设置页关闭云端朗读、清除凭证或清空进度。开发者不接收朗读请求。

小说模式会向你选定的分析服务发送该服务的密钥、分段文字、必要上下文、相关角色的姓名与别名、已确认的性别、年龄段、特征、称呼关系，以及连续引语和近期对话的说话人、听者与语气。启用剧情记忆时还会发送本书相关前情，包含已听内容的原文短分句，可能另行计费。设置页可分别清除分析密钥和本机加密保存的书籍档案。

听页由第三方独立开发，与火山引擎、豆包及其运营方没有官方隶属关系。

## 单一用途

按用户指令将当前网页正文或选定文字转换为可播放的语音，并提供逐句高亮、播放控制和续读功能。

## 权限用途

| 权限 | 审核说明 |
| --- | --- |
| activeTab | 用户点击图标、执行启动快捷键或选择右键朗读时，临时访问当前标签页的文字，在本地定位朗读进度。 |
| scripting | 仅在用户启动朗读后向当前标签页注入打包在扩展内的脚本和高亮样式，用于提取正文、显示工具栏及标注当前句。 |
| contextMenus | 提供「大声朗读此页」和「朗读选中文字」两个右键菜单项。 |
| offscreen | 在扩展的隐藏文档中解码、缓存及播放语音音频，使用 MediaSource 和 Blob URL，支持暂停、切句和流式播放。 |
| storage | 在当前设备保存加密的凭证、角色档案与阅读进度、授权开关、语速和音色等设置。没有云同步。 |
| https://openspeech.bytedance.com/* | 在用户同意并启动朗读或试听后，直接调用火山引擎语音合成服务。只接收合成结果、状态信息及音频，不下载或执行远程代码。 |
| https://api.openai.com/* （可选） | 选择并同意 OpenAI 分析时申请，用于判断小说片段的说话人与语气。 |
| https://api.deepseek.com/* （可选） | 选择并同意 DeepSeek 分析时申请，处理相同范围的文字。 |

## 数据使用声明

使用远程代码选「否」。可执行代码均随扩展打包，云端接口返回数据和 MP3 音频。

按实际数据范围披露以下类别，提交前核对控制台的类别定义和声明。

- 身份验证信息。用户自己提供的 API Key，或 AppID 和 Access Token，按服务分别向火山引擎及用户选定的分析服务鉴权。
- 网站内容。主动朗读的正文和选中文字，以及用户输入的试听内容，用于语音合成。另行启用小说分析后，相关原文、上下文、人物姓名、别名、相关称呼关系和对话轮次信息用于配音。
- 网络历史记录。识别书籍或开启续读时在本机处理用户主动朗读的页面地址，保存摘要以识别该篇文章。不会读取浏览器历史记录列表。
- 用户活动。处理朗读操作、选区和句子位置，在本机保存续读进度。没有行为分析或广告追踪。

数据仅用于用户请求的朗读功能，不出售、不用于广告、信用判断或无关功能。仅向已授权的合成或分析服务提供完成请求所需的数据。隐私政策须与安装包行为及最终勾选项保持一致。

## 给审核员的测试说明

This independent extension uses the user's own Volcengine Doubao Speech credentials. No separate extension account is needed. No credentials are bundled.

1. Open Extension options. The cloud speech consent checkbox is initially off. On a regular article page, click the extension icon to see the setup prompt. No speech request will be made before consent.
2. For audio playback, enable cloud speech in Options and enter a Volcengine Speech API Key with access to Speech Synthesis 2.0. Select 小何 2.0 and click 试听 to preview a short sentence. The API may incur charges on the key owner's account.
3. Open a regular HTTPS article, e.g. https://developer.chrome.com/docs/webstore/publish. Click the toolbar icon. Verify sentence highlighting and the pause, previous, next and speed controls. Close the toolbar, reload and start again to test resume.
4. Select one paragraph and use the 朗读选中文字 context menu item. Only the selected text should play. Return to Options to withdraw consent, clear credentials or clear progress.
5. Optional novel mode requires separate consent, an API key and host permission for the chosen provider. Enable 小说模式 in the reading toolbar. Verify 角色管理 and 关闭小说. Use 管理小说档案 in Options to delete the book.

## 提交前核对

使用开发者后台的非公开测试说明栏提供审核所需的访问方式。如需测试凭证，使用单独授权的限额测试凭证。切勿把日常密钥放进安装包、公开文案、截图、Gist 或源码。

可查阅 [Google 发布流程](https://developer.chrome.com/docs/webstore/publish)、[隐私字段](https://developer.chrome.com/docs/webstore/cws-dashboard-privacy)、[图片规范](https://developer.chrome.com/docs/webstore/images)和[测试说明](https://developer.chrome.com/docs/webstore/cws-dashboard-test-instructions)。
