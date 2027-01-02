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
| 私人助理 | 小墨能直接联网、跨作品查资料、保存新稿、安排章节发布，还能跟进你委派或托管的创作任务。 |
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

## 使用 Chevoink Agent 5.0 创作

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

小墨是贯穿启创墨域的私人 AI 助理。你可以在创作区侧栏或手机底栏打开小墨，给它取名、选择形象。**聊到哪本书，就接着处理哪本书。** 即使没有创建作品，也能查公开资料、看社区消息、设提醒或查询额度。

| 你可以这样说 | 小墨会怎么做 |
| --- | --- |
| “帮我查一下今天常州的天气。”接着说“再查一次。” | 结合上文整理检索词，直接联网并列出来源。无需打开创作会话。 |
| “我上次写到哪儿了？接着写下一章。” | 结合对话和最近的作品定位原稿，核对上一章的保存进度，续写后给出可打开的章节链接。目标不清楚时先问你。 |
| “第二章先讨论怎么改，别动原稿。” | 先讨论方案。等你明确要求重写，再保存为新版本，保留原有版本。 |
| “把这份文档里的大纲、人物和正文分别放好。” | 打开作品导入入口，你核对原件和目标并确认后，创作区会解析并分类追加。导出时可指定章节、整卷或全书。 |
| “核对前三章的时间线、角色动机和伏笔。” | 在条件允许时并行审读，主小墨核对结果，集中列出冲突和修改建议。 |
| “看看昨晚有哪些新评论，挑出问更新时间的，帮我拟个回复。” | 查找相关消息，结合原文拟稿，发送前由你确认。 |
| “以后叫我阿墨，今晚八点提醒我审稿。” | 记住称呼、安排提醒。你可以更正或删除私人记忆，也可以关闭长期记忆。 |

### 从一句话到一部作品

**小墨默认亲自处理。** 你可以让它新建作品、整理简介和标签、设计封面，把大纲和细纲写进计划，或在推进正文时更新角色卡、世界观和剧情记忆。作品资料跟随各自的书，私人偏好跟随你的账号。

- **单次委派**　明确说“让《夜航》的写作 Agent 检查前三章”，小墨会核对作品与会话，跟进这一次任务。
- **持续托管**　例如“把下一卷的细纲交给你托管，每章都核对人物动机”。确认目标和范围后，小墨安排步骤、跟进写作 Agent、审查结果并按需返工。遇到需要你决定的问题会暂停等待。你可以查进度、补充要求、暂停或取消。
- **按章发布**　指定章节、时间和可见范围，整书与单章可以分别设置。默认发布前统一确认一次。持续发布只覆盖你授权的范围，可修改或撤销。到点复核指定版本或最新保存版，发现未完稿或冲突时暂停该章并询问你。

**额度怎么算？** 小墨聊天和直接联网检索使用小墨额度。写作 Agent 的执行、委派给它的检索及生图使用创作区额度。托管中小墨的审稿按小墨额度计量。

### 输入和通知

支持文字、设备端语音听写、引用与附件。通知可在创作区设置中选择提示音、音量或静音，实际播放受设备与浏览器权限影响。

<details>
<summary>查看 Agent 和小墨运行流程与系统架构</summary>

### Agent 运行流程

Agent 围绕当前作品推进任务，按需要选择工具，并根据实际执行结果继续处理。

```mermaid
flowchart TD
  A[作者提出需求或提供素材] --> Start[定位作品、会话与任务<br/>核对模型、权限和额度]
  Start --> B[组装本轮上下文<br/>选区 / 附件 / 计划 / 历史]
  B --> C[按需加载技能与作品资料<br/>角色 / 世界观 / 创作记忆]
  C --> D[模型推进当前步骤]
  D --> E{是否需要工具}
  D -->|信息不足| I[询问作者，等待补充]
  I -->|收到答复| B
  E -->|需要| F[校验工具参数与操作范围<br/>需要授权时等待确认]
  F -->|查阅| Read[检索公开资料或作品原文]
  F -->|分工| Child[派发子任务并收集结果]
  F -->|创作| Plan[按需拆解大纲与场景<br/>核对章节目标和原稿版本]
  Plan --> Write[保存计划、章节或资料卡<br/>记录目标与保存版本]
  Write -->|任务要求审校| Review[对照原文与设定<br/>检查连续性与章节质量]
  Review -->|需修订| Plan
  Review -->|通过| G[记录实际结果<br/>更新上下文与任务进度]
  Write -->|无需审校| G
  Child --> G
  Read --> G
  G --> D
  E -->|准备交付| Verify{核对待办、交付物<br/>及必要的审校证据}
  Verify -->|仍有可执行的步骤| D
  Verify -->|核对完成| H[向作者说明成果和未完成项]
  F -->|执行中断| J[保留检查点与操作记录<br/>核对写入和用量回执]
  J -->|可安全继续| B
  J -->|结果未明| Stop[暂停并说明待核对项]
```

写作任务按需读取[细纲和前章结尾](api/lib/agent/writing-local-context.ts)，结合[创作技能](api/lib/agent/skills/index.ts)和 [Story Compiler](api/lib/agent/story-compiler.ts) 中的场景任务与待兑现线索。只讨论构思时，可以直接回复。需要写入时，流式预览展示正在生成的内容，保存回执记录实际写入的版本。

交付前，Agent [核对待办、写入结果和审校记录](api/lib/agent/runtime-completion-evidence.ts)。如果正文已保存、审校还在等待回执，两项进度会分开处理。断线后，客户端可以回放事件。任务执行中断时，服务端依据[检查点和操作回执](docs/AGENT-EXECUTION-FRAMES.md)判断能否继续。

### 小墨运行流程

你始终和主小墨对话。内部子任务只把结果交回小墨，明确委派的任务才进入写作会话。

```mermaid
flowchart TD
  S[编辑 / 导入 / AI 写入章节] --> Save[合并已提交的保存事件]
  Save --> T[做梦 · 后台静默回顾<br/>关联本书资料卡、计划与关注点]
  A[用户消息或选项] --> B[召回相关历史与偏好<br/>定位作品与未完成的任务]
  B --> C[理解意图，选择处理方式]
  C --> D{是否需要工具}
  D -->|不需要| E[生成自然回复或反馈]
  D -->|需要| F[按需加载工具<br/>核对操作范围与授权]
  F -->|独立联网| Net[无需创作会话<br/>原生搜索或配置的检索服务]
  Net --> G
  F -->|直接创作| Edit[核对作品与原稿版本<br/>写入后返回内容链接]
  Edit --> G
  F -->|记忆 / 提醒 / 社区| G[核对实际执行结果并记录]
  G --> C
  F -->|并行审读| N[独立审读，主小墨汇总]
  N --> G
  F -->|已确认托管| O[安排当前步骤与验收要求]
  O --> H
  F -->|明确委派| H[提交到对应作品的写作 Agent]
  H --> I[记录并跟踪实际任务状态]
  J[云端定时检查] --> K[核对到期提醒与任务进展]
  I --> K
  K -->|符合通知条件| L[同步消息与通知]
  E --> M[保存对话及实际结果]
  M --> L
  I -->|托管任务| P[回读产物并审查]
  P -->|返工或继续| O
  P -->|需要作者决定| Q[暂停相应步骤并询问作者]
  J --> R[到期复核发布计划<br/>章节 / 版本 / 可见范围]
  R -->|已发布或暂停待确认| L
  T --> U[联想线索，核对前后矛盾<br/>回看原文依据]
  U -->|有依据| V[复核权限、版本并去重<br/>免打扰时暂存]
  V -->|仍有效且适合提醒| L
  U -->|证据不足| W[保持安静]
  M --> Idle[空闲后整理近期对话]
  Idle --> X[归并重复笔记的索引<br/>保留冲突与约定的来源]
  X -->|有新线索和后台额度| Reflect[反思纠正与偏好<br/>提炼可跨书借鉴的方法]
  Reflect --> Recall[再次聊到相关话题时<br/>核对权限与来源]
  Recall --> B
```

小墨在后台静默回顾作品。比如你让它留意一条伏笔，后来改了章节，它可以把新段落和这本书的记忆放在一起看。只有找到能对照的原句，才可能来提醒你。若你正在聊天或开启了免打扰，一条发现最多暂存六小时，过期就放下。

**小墨空闲时也会整理记忆。** 开启长期记忆后，小墨会在[后台整理](api/lib/ink-assistant/dream.ts)时把重复笔记归到一起，保留不同说法和原始出处。比如你在一本书里摸索出用对话控制节奏的方法，写另一本书时也可以借鉴。人物和剧情仍归各自的作品。

[章节回顾](api/lib/ink-assistant/attention.ts)和对话反思共用平台主动调用额度。没有可用的后台额度时，只做本地整理。小墨不会因后台整理自行改稿、发布或覆盖你的原始笔记。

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
    LOOP[Chevoink Agent 5.0<br/>研究·规划·写作·修订]
    INK[小墨私人助理<br/>对话·作品读写·并行审读]
    JOBS[云端调度<br/>提醒·创作托管·定时发布]
    DREAM[做梦 · 后台静默回顾<br/>记忆召回·联想·反思]
    SAVES[章节保存事件<br/>版本核验·去重·恢复]
    RUN[任务执行与恢复<br/>排队·执行租约·检查点]
    BILL[用量与结算<br/>小墨额度 / 创作区额度]
    SKILL[Skill OS<br/>创作技能·按需加载]
    STORY[Story Compiler<br/>Memory·Quality Review·Craft Retrieval]
    SSE[SSE Event Stream<br/>持久化·续传·回放]
  end
  subgraph Data[数据层]
    PG[(PostgreSQL<br/>作品版本·任务·记忆·回执)]
    FILES[(受管上传与导出)]
  end
  subgraph Providers[外部能力]
    LLM[OpenAI-compatible LLM]
    VISION[Vision / Image]
    SEARCH[原生搜索 / 检索与网页读取]
    TTS[TTS]
  end
  WEB --> NGINX
  APP --> NGINX
  WIN --> NGINX
  NGINX --> API
  API --> LOOP
  API --> INK
  INK -->|明确委派| LOOP
  INK --> JOBS
  JOBS -->|确认托管| LOOP
  PG --> SAVES
  SAVES --> DREAM
  JOBS --> DREAM
  DREAM --> BILL
  DREAM --> PG
  DREAM --> LLM
  INK --> VISION
  INK --> SEARCH
  INK --> PG
  INK --> LLM
  LOOP --> SKILL
  LOOP --> STORY
  LOOP --> SSE
  API --> PG
  LOOP --> RUN
  RUN --> PG
  INK --> BILL
  LOOP --> BILL
  BILL --> PG
  API --> FILES
  JOBS --> PG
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
| 小墨 | `api/lib/ink-assistant` · 对话与记忆、联网检索、作品读写、并行审读、提醒、创作托管与发布调度 |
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
