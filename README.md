<p align="center">
  <a href="https://chevoink.chevolink.com">
    <img src="docs/assets/chevoink-readme-banner.png" alt="Chevoink 启创墨域 — AI 创作与阅读平台" width="1200">
  </a>
</p>

<h3 align="center">一念启创，落墨成域。</h3>

<p align="center">
  Chevoink 是一个面向长篇小说的 AI 写作与阅读平台。<br>
  把大纲、人物关系和章节放在同一部作品里，和 Agent 一起推敲情节、修订正文，再把故事分享给读者。<br>
  <sub>Web · Windows · Android</sub>
</p>

<p align="center">
  <a href="https://github.com/Xcy8010/chevoink/releases"><img src="https://img.shields.io/github/v/release/Xcy8010/chevoink?label=Release&amp;color=14b8a6" alt="最新 Release"></a>
  <a href="https://github.com/Xcy8010/chevoink/actions/workflows/ci.yml"><img src="https://github.com/Xcy8010/chevoink/actions/workflows/ci.yml/badge.svg" alt="CI 状态"></a>
  <a href="https://github.com/Xcy8010/chevoink/stargazers"><img src="https://img.shields.io/github/stars/Xcy8010/chevoink?style=flat&amp;logo=github&amp;label=Stars" alt="GitHub Stars"></a>
  <a href="#license"><img src="https://img.shields.io/badge/License-AGPL--3.0-blue" alt="License AGPL-3.0"></a>
  <a href="#交流群"><img src="https://img.shields.io/badge/QQ-158443235-14b8a6" alt="QQ 交流群 158443235"></a>
</p>

<p align="center">
  <a href="https://chevoink.chevolink.com"><strong>在线体验</strong></a> ·
  <a href="#产品预览">产品预览</a> ·
  <a href="#功能一览">核心能力</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#下载与安装">客户端下载</a> ·
  <a href="./docs/ENGINEERING.md">工程文档</a> ·
  <a href="#交流群">社区交流</a>
</p>

<p align="center"><strong>简体中文</strong> · <a href="./README.en.md">English</a></p>

---

## 产品预览

### 桌面端

<table>
  <tr>
    <td align="center"><a href="docs/assets/previews/desktop-discover.png"><img src="docs/assets/previews/desktop-discover.png" alt="发现页以多列封面墙展示作品，顶部可搜索作品、作者和讨论" width="420"></a><br>发现页与作品封面墙</td>
    <td align="center"><a href="docs/assets/previews/desktop-studio.png"><img src="docs/assets/previews/desktop-studio.png" alt="创作对话、章节细纲预览和作品目录并排显示" width="420"></a><br>创作对话与章节细纲</td>
  </tr>
  <tr>
    <td align="center"><a href="docs/assets/previews/desktop-relationships.png"><img src="docs/assets/previews/desktop-relationships.png" alt="选中人物后，关系网突出相连节点，浮层列出关联人物与物品" width="420"></a><br>关系网与人物详情</td>
    <td align="center"><a href="docs/assets/previews/desktop-galaxy.png"><img src="docs/assets/previews/desktop-galaxy.png" alt="作品中的人物、物品与其他实体以星点和连线呈现" width="420"></a><br>三维星系关系网</td>
  </tr>
</table>

### 移动端

<table>
  <tr>
    <td align="center"><a href="docs/assets/previews/mobile-writing.jpg"><img src="docs/assets/previews/mobile-writing.jpg" alt="从左至右为 Agent 对话、章节编辑器和按作品整理的会话" width="300"></a><br>创作工作台、正文编辑与对话列表</td>
    <td align="center"><a href="docs/assets/previews/mobile-memory.jpg"><img src="docs/assets/previews/mobile-memory.jpg" alt="人物记忆卡、小说关系网和本作品已启用的技能" width="300"></a><br>创作记忆、关系网与作品技能</td>
    <td align="center"><a href="docs/assets/previews/mobile-reading.jpg"><img src="docs/assets/previews/mobile-reading.jpg" alt="浏览最近上新、打开作品详情，在阅读器中选择段落" width="300"></a><br>新书发现、作品详情与阅读</td>
  </tr>
</table>

## 使用 Chevoink Agent 创作

在创作区左上角切换视图。**Studio** 适合和 Agent 讨论构思、推进任务、核对改动。**Editor** 适合整理卷章、编辑正文和预览。两种视图使用同一部作品。

告诉 Agent 你想得到什么、可以参考哪些资料，以及结果要留在对话里还是写入作品。下面的例子可以按题材和写作阶段自由调整。

| 想做什么 | 可以这样说 |
| --- | --- |
| 构思一个新故事 | 我想写一个关于重逢的故事。分别从悬疑、现实和幻想的角度设计一个开局，比较各自能支撑多长的故事。先在对话里讨论。 |
| 整理故事结构 | 根据现有人物和世界观，整理分卷大纲。标出每卷主角的目标、关键选择和后果，保存到「计划」。 |
| 续写章节 | 按我指定的细纲续写下一章，接住上一章结尾的情绪。沿用原来的视角，写入新章节，保留前文。 |
| 修改选区 | 只改选中的对白。让人物的措辞体现各自的经历和立场，保留原有信息和结局。 |
| 检查连续性 | 对照前几章，找出人物提前知道的消息和时间线矛盾。列出章节、原句和修改建议，先不改稿。 |

### 从细纲到正文

可以先说“读全书大纲和上一章，写下一章细纲并保存到计划，先不写正文”。在作品树的「计划」里核对关联章节、各场转折和结尾，再决定要不要写正文。等待时可以切换章节。进度动效表示任务仍在处理，是否保存请查看对应文件。

在 Studio 中，可以选取 Agent 回复或进度汇报里的文字添加到输入框。在章节查看器中，选中文字或打开行号菜单即可引用或复制。查看大纲和细纲时，切换到 **Markdown** 才能使用行号菜单和差异操作。绿色和红色默认分别表示新增和删除。查看器的「更多设置」可以调整字号、字重和配色，也可以隐藏行号、差异或悬浮操作条。

主 Agent 沿用你选择的推理档位。使用内置极速线路的 High 档写正文或细纲时，单轮约 8,192 个 token 是节省推理的参考值，超过后仍可继续生成。推理和输出合计最高可达 32,768 个 token，实际额度取决于模型、配置和剩余上下文。费用按实际用量计算。

切换章节遇到草稿冲突时，先比较修改时间、字数和差异。不确定选哪一份，可以下载 Markdown 副本并打开核对，再处理本地草稿。

### 怎么核对结果

- **技能与文笔**　在作品里选择适合对白或衔接等任务的技能。用自己的样章学习文笔时，先确认接收原文的模型，学完后检查作品当前使用的文笔。
- **正文保存**　展开写入记录，再打开对应章节核对内容。流式预览里可能还有未保存的文字。
- **审稿**　可以请 Agent 对保存稿做人类感检查，引用原句、先不改稿。核对报告对应的版本。要查前后衔接，可以指定前几章，追查人物何时得知秘密。

### 连续创作与模型选择

在「模型分工」里为不同工作选择模型和推理强度，设置可以应用到当前作品或所有作品。支持内置模型、自定义 OpenAI 兼容服务，以及通过[本地连接器](./docs/LOCAL-MODELS.md)使用 LM Studio 或 Ollama。使用本地模型时，请保持运行模型的电脑在线。

断线后先回到原对话查看状态，避免重复提交。任务显示暂停时，再点击「继续」。[Agent 5.0 工程说明](./docs/ENGINEERING.md)列出了已验证的行为和仍待解决的问题。

<details>
<summary>查看 Agent 运行流程与系统架构</summary>

### 运行流程

Agent 围绕当前作品推进任务，按需要选择工具，并根据实际执行结果继续处理。

```mermaid
flowchart TD
  A[作者提出需求或提供素材] --> B[读取相关作品上下文]
  B --> C[按需选择创作技能]
  C --> D[模型推进当前步骤]
  D --> E{是否需要工具}
  E -->|需要| F[调用所需工具<br/>研究 / 读写 / 按需审校]
  F --> G[记录实际结果<br/>更新上下文与执行进展]
  G --> D
  E -->|可直接反馈| H[向作者概括实际成果与待处理事项]
  D -->|信息不足或需要确认| I[询问作者]
  I -->|收到补充| B
  F -->|暂时无法继续| J[保留已有成果并说明阻碍]
  J --> H
```

只想讨论情节、查找资料或整理大纲时，可以单独进行这些工作。章节写作和审校按任务要求执行。

### 系统架构

```mermaid
flowchart LR
  subgraph Client[客户端]
    WEB[React Web<br/>Studio / Editor / Reader]
    APP[Android Capacitor]
    WIN[Windows Tauri / WebView2]
  end
  subgraph Edge[接入层]
    NGINX[nginx<br/>HTTPS·强制 CSP·静态缓存]
  end
  subgraph Service[Chevoink 服务]
    API[Express API<br/>认证·作品·社区·用量]
    LOOP[Agent Runtime<br/>研究·规划·写作·修订]
    SKILL[Skill OS<br/>创作技能·按需加载]
    STORY[Story Compiler<br/>Memory·Quality Review·Craft Retrieval]
    SSE[SSE Event Stream<br/>持久化·续传·回放]
  end
  subgraph Data[数据层]
    PG[(PostgreSQL<br/>schema·migrations)]
    FILES[(受管上传与导出)]
  end
  subgraph Providers[外部能力]
    LLM[OpenAI-compatible LLM]
    VISION[Vision / Image]
    SEARCH[Web Search / Reader]
    TTS[TTS]
  end
  WEB --> NGINX
  APP --> NGINX
  WIN --> NGINX
  NGINX --> API
  API --> LOOP
  LOOP --> SKILL
  LOOP --> STORY
  LOOP --> SSE
  API --> PG
  LOOP --> PG
  API --> FILES
  LOOP --> LLM
  LOOP --> VISION
  LOOP --> SEARCH
  API --> TTS
  SSE --> WEB
  SSE --> APP
  SSE --> WIN
```

</details>

## 你的私人助理小墨

电脑上，在 Studio 左侧栏“新对话”下方打开“你的小墨”，取名、选好形象后点“开始聊天”。手机上，点站点底栏的“进入创作区”，再点底部的“小墨”。从全屏对话切回“工作台”或“写作”就能继续创作。改名后入口显示新名字，切换形象仍保留同一份对话。

- **查找作品和会话**时，可以说“帮我找一下《收声人》”，再问“这本书上次写到哪儿了？”遇到重名，请核对作品和会话后再选。点回复中的链接可打开相应内容。
- **新建作品**时，说明只要私有空白作品，还是要写作助手一起做初始规划。前者按权限可能需要确认，后者需要确认并使用创作区额度。
- **交办写作任务**时，说明作品、会话和范围，例如“让《夜航》的「初稿」会话核对前三章的日期，只列疑点”。先核对卡片上的目标、原文和附件，确认后才排队。后续操作可能另需审批。创作任务、联网检索和生图使用创作区额度，日常聊天单独计量。生成图片后，应用到封面还需另行确认。
- **查看进度**时，在电脑上点对话顶部的伙伴名，打开“活动”，从最近的任务中选一条查看关联对话和结果。这里仅展示获准查看的相关记录。“文件”可定位图片。“已送达”表示服务器已收到消息，“已读”表示已有模型服务商的接收回执。请看操作结果判断任务是否完成，状态待核对时避免重复提交。
- **改名和管理记忆**时，点伙伴名进入“自定义”。“编辑名字和形象”改的是伙伴。你也可以告诉小墨私下怎么称呼你。更改公开账号昵称需单独核对并确认。“管理记忆”可查看、更正、删除记忆或关闭长期记忆，删除记忆会保留原对话。
- **查看用量和消息**时，可以分别问创作区和小墨还剩多少额度，或让小墨汇总未读通知。查看私信正文需要明确提出。代发帖子、评论或私信前，请核对预览里的对象和内容。

### 输入和提醒

输入多行文字后可点展开按钮编辑，按 Esc 收起。点麦克风或使用默认快捷键 Ctrl+Shift+D 开始听写，首次使用按提示准备设备端语音包和麦克风权限。录音中按 Esc 停止并转写到草稿，点 × 取消，点发送箭头则转写后发送。

在创作区“设置 → 通知”中选择提醒类型，设置默认、自定义或静音，也可调节音量。提示音用于离开对应会话、切换标签页或应用时提醒。浏览器权限、后台限制和系统静音都会影响实际播放。

## 功能一览

| 场景 | 可以做什么 |
| --- | --- |
| 创作 | 在 Studio 中管理对话、任务和作品技能，在 Editor 中整理卷章、编辑和预览正文。手机端可切换创作面板。 |
| 阅读 | 按题材找书，调整字体和翻页方式，开启语音朗读，跨设备同步书架与阅读进度。 |
| 交流 | 在作品下评论，参与社区话题，关注作者或发送私信。 |
| 账号 | 使用邮箱或手机号登录，在设备管理中查看登录记录并让指定设备退出。 |

## 下载与安装

可直接使用[网页版](https://chevoink.chevolink.com)。安装客户端前，请在 [GitHub Releases](https://github.com/Xcy8010/Chevoink/releases/latest) 核对更新说明和文件的 SHA-256 校验值。

| 设备 | 选择哪个安装包 | 如何使用 |
| --- | --- | --- |
| Windows x64，已有 WebView2 或可联网安装 | 普通版，文件名以 `_x64-setup.exe` 结尾 | 运行安装程序。后续客户端更新需手动安装。 |
| Windows x64，需要离线安装 WebView2 | 文件名含 `webview2-offline` 的版本 | 安装包内含 WebView2，创作功能与普通版一致。 |
| Android | 已签名的 APK，也可[从官网直接下载](https://chevoink.chevolink.com/download/chevoink.apk) | 安装后可在应用内检查更新，按提示确认安装。 |

当前 Windows 安装包采用未签名的手动分发方式。桌面应用中的外部链接和账号中心由系统默认浏览器打开。网页版和客户端内的创作区均随领取到的网页版本更新。

## 使用教程

### 作者

1. 验证手机号，进入**创作区**新建作品或导入作品 ZIP。在「作品技能」中选择适合这部作品的写作方式。
2. 在 Editor 中起草正文，或在 Studio 中向 Agent 提供素材。每条消息最多附 6 张图片和 3 个文件。支持 TXT、Markdown、PDF 和 DOCX，旧版 DOC 需要转换服务，也可先另存为 DOCX。
3. 在 **Agent 操作中心**查找、置顶或归档任务。回到作品核对章节和版本，生成封面或上传 PNG、JPEG、WebP 图片，单张不超过 10 MiB。
4. 在章节管理中发布或定时更新。需要备份时，选择「导出作品」，勾选规划、目录、章节和作品信息。

### 读者

用邮箱验证码注册，在发现页按题材找书，或直接搜索作者和作品。打开章节后点击屏幕中央调出阅读菜单，选择纸色、字号或听书语速。把作品加入书架，换设备也能接着读。

## 开发者入口

[工程文档](./docs/ENGINEERING.md) · [开发规范](./docs/DEVELOPMENT-STANDARDS.md) · [Agent 评测](./tests/agent-evals/README.md) · [Windows 客户端](./desktop/windows/README.md) · [部署与发布](#部署与发布)

## 技术栈

| 层 | 技术 |
| --- | --- |
| 前端 | React 18 · Vite 6 · TypeScript · TailwindCSS · React Query 5 · Zustand 5 · React Router 7 |
| 后端 | Express 4 · Prisma 6 · PostgreSQL · Zod |
| AI | 内置及自定义文本模型 · 可配置的视觉模型 · OpenAI 兼容图像生成 · Edge TTS 语音合成 · 平台联网搜索与网页读取（支持配置搜索服务和备用引擎） |
| Agent | Agent Runtime（`api/lib/agent`）：创作技能、作品记忆、章节编排、研究与审校、实时事件流 |
| 测试 | Vitest + Supertest + Testing Library（单元、PostgreSQL 集成与界面交互） |
| 部署 | PM2 + nginx · GitHub Actions（类型检查、Lint、隔离 PostgreSQL 全量覆盖率测试、构建、Agent 评测、生产和全依赖审计） |

## 目录结构

```
├── api/               # Express 后端（routes 路由、lib 业务模块、config 环境配置）
├── src/               # React 前端（app 壳与路由、features 业务域、components 通用组件）
├── shared/contracts/  # 前后端共享的类型契约
├── prisma/            # 数据模型 schema 与迁移、种子数据
├── tests/             # 单元、PostgreSQL 集成、UI 交互与 Chevoink-CN-Fiction-Eval
├── docs/              # 工程文档（ENGINEERING 与 DEVELOPMENT-STANDARDS，均中英文双语）
├── plan/              # 设计方案与路线图
├── deploy/            # nginx 配置与服务器部署脚本
├── scripts/           # 开工检查、CI、评测与发布
├── desktop/windows/   # Tauri / WebView2 Windows 客户端（main）
└── public/            # 静态资源
```

## 快速开始

从 `main` 的仓库根目录操作，使用 Node **22.23.2** 和 npm **10.9.8**。依赖准备会按锁文件安装、核对运行时并生成 Prisma Client。

```sh
node scripts/start-work.mjs
node scripts/cloud-setup.mjs --install
cp .env.example .env
```

Windows PowerShell 用 `Copy-Item .env.example .env` 创建本地配置。按模板填写本地开发配置并连接专用开发 PostgreSQL，再向该库应用迁移。Vite 代理 `/api` 到默认的 API 端口 3001。

```sh
npm run prisma:migrate:deploy
npm run dev
```

常用脚本：

| 命令 | 说明 |
| --- | --- |
| `npm run dev` | 前后端并行开发 |
| `npm run check` | TypeScript 类型检查 |
| `npm test` | 运行 Vitest。完整数据库验证需要另行配置隔离测试库。 |
| `npx vitest run --coverage` | 生成覆盖率。CI 合并全部分片后执行 CI 阈值。 |
| `npm run agent3:eval` | 生成带版本、Hash 与代码 SHA 的 技能路由确定性评测快照 |
| `npm run lint` | ESLint 检查 |
| `npm run build` | 生产构建 |
| `pwsh -NoProfile -File scripts/deploy-production.ps1 -ExpectedCurrentRevision <线上完整SHA> -CiRunId <CI编号>` | 已授权的同 SHA CI 维护部署（PowerShell 7） |

## 部署与发布

- Web 和 API 源码都在 `main`。单独发布前端时，使用通过同一提交完整 CI 的不可变产物，通过[版本通道](docs/APP-RELEASES.md)发布。API 部署使用上方 PowerShell 入口和实测线上 SHA。
- **Android** 从同仓库的 `android-shell` 分支构建 Capacitor 壳，原生项目位于该分支的 `android/`。APK 通过 [Releases](https://github.com/Xcy8010/chevoink/releases) 分发。
- **Windows** 当前源码在 `main` 的 `desktop/windows/`。`chevoink-windows` 是历史分支。见[Windows 客户端说明](desktop/windows/README.md)。

## 环境变量

所有密钥通过 `.env` 注入（数据库、会话签名、腾讯云短信、AI 服务等），模板见 [.env.example](.env.example)。模型配置的 API Key 使用 AES-256-GCM 加密落库，生产环境应单独设置 `MODEL_CONFIG_ENCRYPTION_KEY`；该密钥只能备份和轮换，不能丢失。`.env`、证书、密钥库等敏感文件均已被 `.gitignore` 排除，不会进入仓库。

## 交流群

欢迎加入 **启创墨域交流群**（QQ 群号：`158443235`），讨论使用体验、反馈问题或参与共建：

[点击加入 QQ 交流群](https://qun.qq.com/universal-share/share?ac=1&authKey=O%2Bhtn0O51Qt5fW67Pj%2BSV7v0QI1%2FESTce7xHduNryLjTadVyekW9TMJcs0Wd5Qap&busi_data=eyJncm91cENvZGUiOiIxNTg0NDMyMzUiLCJ0b2tlbiI6ImdkU3I4ckRWR1M1L3hjTklTTGxHUnVYdVJ6bFNJeXN0c2ozbk1qd0pEeXpZb0JrdkZsbVNyUGtXY3lHZUFGYXQiLCJ1aW4iOiIyNDQ5MTI5ODYyIn0%3D&data=ys8RFeB2nMSORLKaLMkGLLRE8N8WU2t9WCjktU9Dg5YogAZktMZLLLMTj5t2KvcXA8K4p4J2NLPUEV0FO9OpRw&svctype=4&tempid=h5_group_info)

## 贡献者与团队

<p>
  <a href="https://github.com/Xcy8010"><img align="left" src="docs/assets/xcy-avatar.jpg" width="52" height="52" alt="XCY 的 GitHub 头像"></a>
  <strong><a href="https://github.com/Xcy8010">XCY</a></strong> · 项目贡献者<br>
  参与启创墨域的所有开发与维护，在 GitHub 上分享项目源码和版本更新。
</p>
<br clear="left">

<p>
  <a href="https://chevolink.com"><img align="left" src="docs/assets/chevolink-studio.jpg" width="52" height="52" alt="启创联科标志"></a>
  <strong><a href="https://chevolink.com">启创联科网络科技工作室</a></strong> · 开发团队<br>
  启创墨域背后的工作室，围绕作者创作和读者阅读体验持续完善产品。
</p>
<br clear="left">

## License

本项目基于 [GNU AGPL-3.0 License](LICENSE) 开源：可自由使用、修改与分发；**若作为在线服务（SaaS / 网络服务器）对外提供，须向该服务用户提供对应、可修改的源代码**。需要闭源商业化部署时，请另行取得原作者的[商业授权](./docs/COMMERCIAL-LICENSE.md)。

## 特别鸣谢

感谢以下项目的维护者、贡献者和文档作者。

### 产品与工程设计参考

| 项目或文档 | 对应内容 |
| --- | --- |
| [OpenAI Codex](https://github.com/openai/codex) | 对话中的工具进度、可折叠侧栏、红绿差异和逐段采纳交互。工具路由与 Skill 目录的具体参考见[写作意图](./docs/AGENT-WRITING-INTENT.md)和[写作协作](./docs/AGENT-WRITING-COLLABORATION.md)。 |
| [Claude Code](https://github.com/anthropics/claude-code) | 参考 [Skills 文档](https://code.claude.com/docs/en/skills)中按需加载说明的方式，区分技能目录与当前任务使用的详细写作指导。 |
| [OpenCode](https://github.com/anomalyco/opencode) | 参考[上下文压缩设计](https://opencode.ai/docs/compaction/)，比较历史摘要、近期原文和较长工具结果的保留方式。 |
| [ZCode](https://zcode.z.ai/cn/docs/qa) | 参考公开文档中模型上下文窗口、工具结果估算和输出空间预留的说明。 |

### 创作区直接使用的开源组件

| 项目或文档 | 对应内容 |
| --- | --- |
| [React Flow / xyflow](https://github.com/xyflow/xyflow) | [作品记忆关系图](./src/features/studio/components/MemoryGraphCanvas.tsx)使用 `@xyflow/react` 绘制节点与连线，支持缩放、平移和缩略图导航。 |
| [react-markdown](https://github.com/remarkjs/react-markdown) | 渲染 [Agent 回复](./src/features/studio/agent/components/AgentMarkdownText.tsx)和[计划预览](./src/features/studio/components/PlanMarkdownEditor.tsx)中的 Markdown。 |
| [Lucide](https://github.com/lucide-icons/lucide) | 创作区通过 `lucide-react` 展示工具栏、侧栏和任务操作图标。 |

完整依赖及版本范围见 [package.json](./package.json)。
