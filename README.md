# KeyCat

> **本项目在开源版基础上加入了像素八爪鱼**：猫和八爪鱼可在菜单里随时切换，选择会被记住。原版功能全部保留，默认仍是猫。

三个版本，按需下载：

- **收费老祖版**：<https://xiaozhilittleone.com/zh/>
- **开源版（仅猫）**：<https://github.com/ElloboDK/KeyCat/releases/latest> · [下载页](https://ellobodk.github.io/KeyCat/)
- **八爪鱼版（本项目）**：<https://yellowsonpower.github.io/KeyCat/>（下载 Windows 安装包，另有在线演示）

一只趴在键盘上的桌面宠物：你打字它伸爪按键，动鼠标它扭头看，摸头会闭眼，没人理会睡着，被烦到会用尾巴捶桌。猫和像素八爪鱼可在菜单里随时切换，选择会被记住。

桌宠本身不联网。它还会「吃文件」：把 Markdown 文档拖给它，它会调用大模型把内容消化成一套落盘的 Wiki 知识库，并生成一份可交互的力导向知识图谱。

开源版（猫）与八爪鱼版（像素八爪鱼）效果：

![KeyCat 猫](docs/screenshots/keycat.gif)
<img src="docs/screenshots/octopus.png" alt="KeyCat 八爪鱼" style="zoom: 33%;" />

## 功能

### 桌面宠物
- **双形态**：🐈 猫 / 🐙 像素八爪鱼随时切换，选择会被记住。
- **互动**：打字时伸爪按键，动鼠标时扭头看，摸头闭眼，没人理会会睡着，被烦到会用尾巴捶桌。

### 吃文件 · 拉粑粑
把任意文件拖到它身上就会吃掉，随后拉出像素风粑粑——纯娱乐，图个开心。

### Wiki 知识库（核心玩法）
拖入 `.md` 文档后，它会调用大模型做真正的分析整理，把**一篇文档拆成多页**互相链接的 Wiki，全部落盘到你指定的目录：
- 每页带 frontmatter 与 `[[双链]]`，并区分 `entity` / `concept` / `source` 三类；
- 自动生成 `index.md` 与 `log.md`；
- 生成一份**独立的 HTML 力导向知识图谱**，节点按类型上色，可直接用浏览器打开；
- 其他格式的文件照吃、照拉粑粑，但不会生成 Wiki 和图谱。

### 本地模型 / API 双模式
Wiki 分析支持两种大模型，菜单里随时切换，两种模式都能一键「测试连接」：
- **DeepSeek API**：自己填 API Key（本地保存），按量付费；
- **本地 Ollama**：连接本机的 `deepseek-r1:7b` 等模型，**不花 API 钱、零配置**，无需手动设置 `OLLAMA_ORIGINS`（桌面版走原生 HTTP 代理，自动绕开 CORS）；
- 喂给大模型的**系统词元可在设置里自由编辑**，换成你自己的整理规则。

## 支持

如果觉得好玩，随意支持，一块钱也是心意（支付宝）：

<img src="docs/screenshots/donate-alipay.jpg" alt="支付宝收款码" width="200">

## 说明

这是一个从零实现的学习项目，形象和交互参考了一款付费桌面宠物应用，仅供个人使用和内部交流，不用于商业分发，也不包含对方的任何素材。three.js 为 MIT 许可（见 `web/THREE_LICENSE`），Tauri 为 MIT / Apache-2.0 双许可。
