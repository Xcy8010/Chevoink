<p align="center">
  <a href="https://chevoink.chevolink.com">
    <img src="docs/assets/chevoink-readme-banner.png" alt="Chevoink 启创墨域 — AI 创作与阅读平台" width="1200">
  </a>
</p>

<h3 align="center">一念启创，落墨成域。</h3>

<p align="center">
  启创墨域 Chevoink 是一个开源的 AI 小说创作与阅读平台。<br>
  从灵感构思到长篇连载，与写作 Agent 一起创作，让私人助理小墨帮你管理作品与日常任务。<br>
  在墨域分享故事，也可以导出作品后发布至其他平台。<br>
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
  <a href="#你的私人助理小墨-10">小墨</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#下载与安装">客户端下载</a> ·
  <a href="./docs/ENGINEERING.md">工程文档</a> ·
  <a href="#交流群">社区交流</a>
</p>

<p align="center"><strong>简体中文</strong> · <a href="./README.en.md">English</a></p>

---

## 功能一览

| 场景 | 核心能力 |
| --- | --- |
| AI 长篇创作 | Agent 5.0 支持资料研究、故事构思、大纲与细纲、章节写作、续写、审校和按需使用创作技能。 |
| 作品管理 | 卷章目录、世界观、角色与物品、时间线、创作记忆、二维及三维关系网、文笔学习、封面生成与作品导入导出。 |
| 正文编辑 | Studio 与 Editor 协作，支持正文编辑、差异审阅、逐段采纳或撤回，以及章节版本核对。 |
| 私人助理 | 小墨支持长期记忆、跨作品检索、任务协作、提醒及活动记录，拥有可自定义的名字和形象。 |
| 发布与导出 | 可在墨域发布连载、定时更新，也可将作品导出后发布至其他平台。 |
| 阅读 | 发现与搜索、书架、跨端阅读进度、字体与阅读设置、语音朗读、段落评论。 |
| 社区 | 作品评论、话题讨论、关注作者、私信和通知。 |
| 多端体验 | Web、Windows、Android 手机和平板，针对屏幕方向适配创作区布局和操作方式。 |
| 模型与部署 | 可使用内置模型、自定义 OpenAI 兼容 API 或本地模型连接器，开源项目支持自行部署。 |

官方平台不同套餐和部署环境的模型、云端运行及额度权益可能不同；自部署功能以配置的服务和实际能力为准。

## 产品预览

以下为产品界面示例；实际界面随版本持续迭代。

### 桌面端

<table>
  <tr>
    <td align="center"><a href="docs/assets/previews/desktop-discover.png"><img src="docs/assets/previews/desktop-discover.png" alt="发现页以多列封面墙展示作品，顶部可搜索作品、作者和讨论" width="420"></a><br>发现页与作品封面墙</td>
    <td align="center"><a href="docs/assets/previews/desktop-studio.png"><img src="docs/assets/previews/desktop-studio.png" alt="创作对话、章节细纲预览和作品目录并排显示" width="420"></a><br>创作对话与章节细纲</td>
  </tr>
  <tr>
    <td align="center"><a href="docs/assets/previews/desktop-relationships.png"><img src="docs/assets/previews/desktop-relationships.png" alt="创作对话旁展示作品中人物、物品和其他实体的关系网" width="420"></a><br>作品关系网</td>
    <td align="center"><a href="docs/assets/previews/desktop-xiaomo.png"><img src="docs/assets/previews/desktop-xiaomo.png" alt="小墨私人助理的独立聊天界面" width="420"></a><br>小墨私人助理</td>
  </tr>
</table>

### 移动端

<table>
  <tr>
    <td align="center"><a href="docs/assets/previews/mobile-writing-20261231.jpg"><img src="docs/assets/previews/mobile-writing-20261231.jpg" alt="从左至右为创作首页、章节正文编辑器和小墨私人助理" width="300"></a><br>创作首页、正文编辑与小墨</td>
    <td align="center"><a href="docs/assets/previews/mobile-memory-20261231.jpg"><img src="docs/assets/previews/mobile-memory-20261231.jpg" alt="创作记忆卡片、封面工坊和作品技能管理" width="300"></a><br>创作记忆、封面工坊与作品技能</td>
    <td align="center"><a href="docs/assets/previews/mobile-reading-20261231.jpg"><img src="docs/assets/previews/mobile-reading-20261231.jpg" alt="书城与榜单、作品详情和阅读器" width="300"></a><br>书城、作品详情与阅读</td>
  </tr>
</table>

## 使用 Chevoink Agent 创作

Chevoink Agent 5.0 是面向长篇小说的写作智能体。它可以结合作品大纲、角色、世界观、已有章节与创作记忆，按需调用资料研究、规划、写作和审校工具，持续推进作者交办的任务。

在桌面端，**Studio** 适合讨论构思、推进任务和核对改动；**Editor** 适合整理卷章、编辑正文和预览。在手机和竖屏平板上，创作区提供工作台、写作、小墨、更多四个页面，可通过底栏或左右滑动切换；横屏平板采用适合宽屏的布局。所有创作视图使用同一部作品。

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

主 Agent 使用你选择的模型和推理强度。实际上下文、输出长度与费用取决于模型、配置及剩余额度。对于长篇创作，可以按照需求分章规划、执行和核对结果，不必将整部小说压在一次对话里。

切换章节遇到草稿冲突时，先比较修改时间、字数和差异。不确定选哪一份，可以下载 Markdown 副本并打开核对，再处理本地草稿。

### 怎么核对结果

- **技能与文笔**　在作品里选择适合对白或衔接等任务的技能。用自己的样章学习文笔时，先确认接收原文的模型，学完后检查作品当前使用的文笔。
- **正文保存**　展开写入记录，再打开对应章节核对内容。流式预览里可能还有未保存的文字。
- **审稿**　可以请 Agent 对保存稿做人类感检查，引用原句、先不改稿。核对报告对应的版本。要查前后衔接，可以指定前几章，追查人物何时得知秘密。

### 连续创作与模型选择

在「模型分工」里为不同工作选择模型和推理强度，设置可以应用到当前作品或所有作品。支持内置模型、自定义 OpenAI 兼容服务，以及通过[本地连接器](./docs/LOCAL-MODELS.md)使用 LM Studio 或 Ollama。使用本地模型时，请保持运行模型的电脑在线。

长任务会记录实际执行进度，遇到可恢复的中断可在原任务中继续。官方平台支持符合套餐权益的云端 Agent 任务，已开始的任务可在关闭客户端后继续处理。断线后先回到原对话查看状态，任务显示暂停时可点击「继续」；状态尚待确认时不要重复提交。[Agent 5.0 工程说明](./docs/ENGINEERING.md)列出了已验证的行为和仍待解决的问题。

## 你的私人助理小墨 1.0

小墨 1.0 是启创墨域中独立于写作 Agent 的私人 AI 助理。它可以陪你聊灵感、记住你希望保留的偏好与约定，也可以在多部小说之间帮你查找资料、交办任务和跟进创作进度。它不是某一本书的角色，而是你的创作伙伴。

| 能力 | 可以做什么 |
| --- | --- |
| 日常交流 | 自然对话、语音输入、引用消息，支持自定义名字和形象。 |
| 长期记忆 | 记住你提供的称呼、偏好和重要约定；可查看、更正、忘记或关闭长期记忆。换肤不改变助理身份或已有对话。 |
| 跨作品协作 | 查找作品与会话，了解最近写作进展，把明确的创作需求交给对应作品的写作 Agent，并回看结果。 |
| 提醒与活动 | 设置日常提醒，查看关联任务、活动记录、文件和消息，接收完成或异常通知。 |
| 创作与社区 | 按权限协助新建作品、查找资料、生成图片、查看通知，以及准备评论或私信。 |

**试着跟小墨说：**

- “我上次写《夜航》写到哪里了？”
- “让《夜航》的初稿会话检查前三章时间线，先只列问题。”
- “明天晚上八点提醒我整理下一卷大纲。”
- “以后叫我阿墨，记住我写对白时喜欢自然一点。”

在电脑的创作区侧栏或手机创作区底栏打开小墨，设置名字与形象后即可聊天。可以在同一创作区切回工作台或写作页面。

小墨的日常聊天与创作区额度分别计量；交办写作任务、联网检索和生图按相应创作额度使用。需要授权的操作会显示具体目标与内容，确认后再执行。对话、活动及记忆以实际记录为准，状态待确认时避免重复提交。

### 输入和通知

支持文字、设备端语音听写、引用与附件。通知可在创作区设置中选择提示音、音量或静音，实际播放受设备与浏览器权限影响。

<details>
<summary>查看 Agent 和小墨运行流程与系统架构</summary>

### Agent 运行流程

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

### 小墨运行流程

小墨以个人助理的身份处理日常对话、记忆、提醒及跨作品协作。它按需读取相关信息和调用工具；需要写作 Agent 执行的创作任务交给对应作品会话。云端独立核对到期提醒及已约定的任务进展，依据实际状态同步结果。

```mermaid
flowchart TD
  A[用户消息或任务] --> B[读取当前会话、相关历史、记忆与实时上下文]
  B --> C[模型理解意图并选择处理方式]
  C --> D{是否需要工具}
  D -->|不需要| E[生成自然回复或反馈]
  D -->|需要| F[调用工具<br/>检索资料 / 更新记忆 / 设置提醒 / 协作]
  F --> G[核对实际执行结果并记录]
  G --> C
  F -->|委托创作任务| H[提交到对应作品的写作 Agent]
  H --> I[记录并跟踪实际任务状态]
  J[云端定时检查] --> K[核对到期提醒与已约定的任务进展]
  I --> K
  K -->|符合通知条件| L[同步消息与通知]
  E --> M[保存对话及实际结果]
  M --> L
```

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
    LOOP[Writing Agent Runtime<br/>研究·规划·写作·修订]
    INK[小墨私人助理<br/>记忆·提醒·任务协作]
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
  API --> INK
  INK --> LOOP
  INK --> PG
  INK --> LLM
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

## 下载与安装

可直接使用[网页版](https://chevoink.chevolink.com)。安装客户端前，请在 [GitHub Releases](https://github.com/Xcy8010/Chevoink/releases/latest) 核对更新说明和文件的 SHA-256 校验值。

| 设备 | 选择哪个安装包 | 如何使用 |
| --- | --- | --- |
| Windows x64，已有 WebView2 或可联网安装 | 普通版，文件名以 `_x64-setup.exe` 结尾 | 运行安装程序。后续客户端更新需手动安装。 |
| Windows x64，需要离线安装 WebView2 | 文件名含 `webview2-offline` 的版本 | 安装包内含 WebView2，创作功能与普通版一致。 |
| Android | 已签名的 APK，也可[从官网直接下载](https://chevoink.chevolink.com/download/chevoink.apk) | 安装后可在应用内检查更新，按提示确认安装。 |

当前 Windows 安装包为未签名、手动分发的预览版。最新联合 Release 可同时下载 Windows 普通版、内嵌 WebView2 版及 Android APK，并提供校验文件。桌面应用中的外部链接和账号中心由系统默认浏览器打开。网页版和客户端内的创作区均随领取到的网页版本更新。

## 使用教程

### 作者

1. 验证手机号，进入**创作区**新建作品或导入作品 ZIP。在「作品技能」中选择适合这部作品的写作方式。
2. 在 Editor 中起草正文，或在 Studio 中向 Agent 提供素材。每条消息最多附 6 张图片和 3 个文件。支持 TXT、Markdown、PDF 和 DOCX，旧版 DOC 需要转换服务，也可先另存为 DOCX。
3. 在 **Agent 操作中心**查找、置顶或归档任务。回到作品核对章节和版本，生成封面或上传 PNG、JPEG、WebP 图片，单张不超过 10 MiB。
4. 在章节管理中发布或定时更新。需要备份或在其他平台发布时，选择「导出作品」，勾选需要的规划、目录、章节和作品信息。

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
| 小墨 | 私人助理服务（`api/lib/ink-assistant`）与多端聊天界面：记忆、任务协作、提醒、活动与消息 |
| 客户端 | Windows：Tauri / WebView2；Android：Capacitor |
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
| OpenAI Dots / ChatGPT | 私人助理的自然交流、持续身份、长期记忆与任务活动的产品设计参考。 |
| OpenClaw、Letta | 私人助理身份、分层记忆及长期连续性设计调研；不代表直接集成其框架。 |

### 项目直接使用的开源组件

| 项目或文档 | 对应内容 |
| --- | --- |
| [React Flow / xyflow](https://github.com/xyflow/xyflow) | [作品记忆关系图](./src/features/studio/components/MemoryGraphCanvas.tsx)使用 `@xyflow/react` 绘制节点与连线，支持缩放、平移和缩略图导航。 |
| [react-markdown](https://github.com/remarkjs/react-markdown) | 渲染 [Agent 回复](./src/features/studio/agent/components/AgentMarkdownText.tsx)和[计划预览](./src/features/studio/components/PlanMarkdownEditor.tsx)中的 Markdown。 |
| [Lucide](https://github.com/lucide-icons/lucide) | 创作区通过 `lucide-react` 展示工具栏、侧栏和任务操作图标。 |
| [dsh-pet · PC2005-cloud](https://github.com/PC2005-cloud/dsh-pet) | 鱼酱的动画源自该项目，启创墨域调整了节奏和衔接。形象原型与设计署名见[原项目说明](https://github.com/PC2005-cloud/dsh-pet#许可)。 |
| [Three.js](https://github.com/mrdoob/three.js) | 三维图形与关系网相关能力。 |
| [Milkdown](https://github.com/Milkdown/milkdown) | Markdown 富文本编辑相关能力。 |
| [Tauri](https://github.com/tauri-apps/tauri) / [Capacitor](https://github.com/ionic-team/capacitor) | Windows 和 Android 客户端的应用框架。 |

完整依赖及版本范围见 [package.json](./package.json)。上述产品参考不代表官方合作、背书或直接使用其源代码。
