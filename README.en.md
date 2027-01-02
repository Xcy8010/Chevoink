<p align="center">
  <a href="https://chevoink.chevolink.com">
    <img src="docs/assets/chevoink-readme-banner.png" alt="Chevoink 启创墨域 — AI writing and reading platform" width="1200">
  </a>
</p>

<h3 align="center">A spark of inspiration. A world in words.</h3>

<p align="center">
  Chevoink is an open-source AI fiction writing and reading platform.<br>
  Develop stories with a writing Agent, collaborate with your personal assistant Xiaomo, and take your ideas all the way to a serialized novel.<br>
  Share stories on Chevoink or export your work to publish elsewhere.<br>
  <sub>Web · Windows · Android</sub>
</p>

<p align="center">
  <a href="https://github.com/Xcy8010/chevoink/releases"><img src="https://img.shields.io/github/v/release/Xcy8010/chevoink?label=Release&amp;color=14b8a6" alt="Latest release"></a>
  <a href="https://github.com/Xcy8010/chevoink/actions/workflows/ci.yml"><img src="https://github.com/Xcy8010/chevoink/actions/workflows/ci.yml/badge.svg" alt="CI status"></a>
  <a href="https://github.com/Xcy8010/chevoink/stargazers"><img src="https://img.shields.io/github/stars/Xcy8010/chevoink?style=flat&amp;logo=github&amp;label=Stars" alt="GitHub Stars"></a>
  <a href="#license"><img src="https://img.shields.io/badge/License-AGPL--3.0-blue" alt="License AGPL-3.0"></a>
  <a href="#community"><img src="https://img.shields.io/badge/QQ-158443235-14b8a6" alt="QQ group 158443235"></a>
</p>

<p align="center">
  <a href="https://chevoink.chevolink.com"><strong>Try Online</strong></a> ·
  <a href="#product-preview">Preview</a> ·
  <a href="#feature-overview">Features</a> ·
  <a href="#meet-xiaomo-10-your-personal-assistant">Xiaomo</a> ·
  <a href="#quick-start">Quick Start</a> ·
  <a href="#download-and-install">Download</a> ·
  <a href="./docs/ENGINEERING.en.md">Engineering</a> ·
  <a href="#community">Community</a>
</p>

<p align="center"><a href="./README.md">简体中文</a> · <strong>English</strong></p>

---

## Feature Overview

| Area | Core capabilities |
| --- | --- |
| AI long-form writing | Agent 5.0 supports research, story development, outlines, chapters, continuation, review and on-demand writing skills. |
| Story organization | Volumes and chapters, worldbuilding, characters and objects, timelines, story memory, 2D and 3D relationship graphs, writing-style learning, cover generation and import/export. |
| Editing and review | Studio and Editor work together; revise text, review diffs, accept or reject paragraph changes, and check saved versions. |
| Personal assistant | Xiaomo searches the web, works across books, saves drafts, manages chapter releases and follows up on tasks you delegate. |
| Publishing and export | Serialize and schedule chapters on Chevoink, or export work to publish on other platforms. |
| Reading | Discovery and search, bookshelf, synchronized reading progress, reader settings, text-to-speech and paragraph comments. |
| Community | Comments, discussions, following authors, private messages and notifications. |
| Cross-platform experience | Web, Windows, Android phones and tablets, with workspace layouts adapted to screen orientation. |
| Models and deployment | Built-in models, custom OpenAI-compatible APIs, local model connectivity and self-hosting. |

Model availability, cloud task execution and usage allowances depend on the official service plan or the services configured in a self-hosted deployment.

## Product Preview

These screenshots illustrate the product; the interface continues to evolve with new releases.

### Desktop

<table>
  <tr>
    <td align="center"><a href="docs/assets/previews/desktop-discover.png"><img src="docs/assets/previews/desktop-discover.png" alt="A wall of book covers with search for stories, authors and discussions" width="420"></a><br>Discover and browse book covers</td>
    <td align="center"><a href="docs/assets/previews/desktop-studio.png"><img src="docs/assets/previews/desktop-studio.png" alt="Agent conversation beside the chapter outline and project tree" width="420"></a><br>Writing chat and chapter outline</td>
  </tr>
  <tr>
    <td align="center"><a href="docs/assets/previews/desktop-relationships.png"><img src="docs/assets/previews/desktop-relationships.png" alt="A story relationship graph of characters, items and other entities beside the writing conversation" width="420"></a><br>Story relationship graph</td>
    <td align="center"><a href="docs/assets/previews/desktop-xiaomo.png"><img src="docs/assets/previews/desktop-xiaomo.png" alt="Xiaomo in its dedicated personal assistant conversation" width="420"></a><br>Xiaomo personal assistant</td>
  </tr>
</table>

### Mobile

<table>
  <tr>
    <td align="center"><a href="docs/assets/previews/mobile-writing-20261231.jpg"><img src="docs/assets/previews/mobile-writing-20261231.jpg" alt="Writing home, chapter editor and Xiaomo personal assistant, from left to right" width="300"></a><br>Writing home, editor and Xiaomo</td>
    <td align="center"><a href="docs/assets/previews/mobile-memory-20261231.jpg"><img src="docs/assets/previews/mobile-memory-20261231.jpg" alt="Story memory cards, Cover Workshop and writing skills" width="300"></a><br>Story memory, cover design and skills</td>
    <td align="center"><a href="docs/assets/previews/mobile-reading-20261231.jpg"><img src="docs/assets/previews/mobile-reading-20261231.jpg" alt="Bookstore and rankings, book details and the reader" width="300"></a><br>Bookstore, book details and reading</td>
  </tr>
</table>

## Writing with Chevoink Agent 5.0

Chevoink Agent 5.0 is designed for long-form fiction. It works with outlines, characters, worldbuilding, existing chapters and project memory, using research, planning, drafting and review tools as needed. Phone and portrait-tablet layouts provide Workspace, Writing, Xiaomo and More, accessible from the bottom navigation or by swiping. Landscape tablets use a wider layout.

Switch views in the upper-left corner of the writing workspace. Use **Studio** to brainstorm with the Agent, follow tasks and review changes. Use **Editor** to organize volumes and chapters, edit prose and preview the manuscript. Both views open the same project.

Tell the Agent what you want, which sources to use and whether to answer in chat or save changes. Adapt these examples to your genre and stage of writing.

| Goal | Example request |
| --- | --- |
| Explore a premise | I want to write about a reunion. Pitch an opening for a mystery, a contemporary drama and a fantasy. Compare how long each story could sustain interest. Keep this in chat. |
| Structure a book | Use the existing characters and setting to outline the book by volume. Identify the protagonist’s goal, pivotal choice and consequences in each volume. Save the outline under Plans. |
| Draft the next chapter | Follow the scene outline I selected and pick up the emotional thread from the previous ending. Keep the same point of view. Save a new chapter and leave earlier chapters intact. |
| Edit a selection | Revise only the selected dialogue. Let each speaker’s background and interests shape their phrasing. Preserve the facts and the outcome. |
| Check continuity | Compare the last few chapters for timeline conflicts and things characters know too early. Quote each passage, name its chapter and suggest a fix. Leave the draft unchanged. |

### From outline to chapter

Try “Read the book outline and the previous chapter. Save a scene outline for the next chapter under Plans. Leave the prose untouched.” Check the chapter link, turning points and ending in Plans before requesting a draft. You can switch chapters while the Agent works. Check the saved file to confirm what changed.

In Studio, select text from an Agent reply or progress update to add it to your prompt. In the chapter viewer, select text or open the line-number menu to quote or copy a passage. For book and scene outlines, switch from Preview to **Markdown** to use line actions and review changes. Green marks additions and red marks deletions by default. Open **More settings** to adjust type size, weight and colors, or hide line numbers, changes or the floating toolbar.

The main Agent follows your selected model and reasoning level. Actual context, output limits and cost depend on the model, configuration and available allowance. Long-form work can be planned and reviewed chapter by chapter.

If Studio finds a conflicting local draft, compare timestamps, lengths and changes. To keep both versions, download and open the Markdown copy before clearing the local draft.

### Check the result

- **Skills and style** — Choose project skills for tasks such as dialogue or continuity. To learn from your own writing, open the style library and check which model will receive your samples. Review the active style before drafting.
- **Saved text** — Expand the writing action and open the chapter to confirm what was saved. A streaming preview can include text that has yet to be saved.
- **Review** — Ask for a read-only prose review with quotations. Check which revision the report covers. For continuity, ask the Agent to compare earlier chapters and flag what each character could know.

### Continuing work and choosing models

Use model assignments to select models and reasoning levels per task, either for this project or across projects. Options include built-in models, custom OpenAI-compatible endpoints and LM Studio or Ollama via the [local connector](./docs/LOCAL-MODELS.en.md). Keep the host computer online.

Long-running tasks record their actual progress and can resume the original task after recoverable interruptions. On the official service, eligible plans can keep already-started cloud Agent tasks running after the client closes. If you lose the connection, reopen the original conversation and check its status before sending another request. Use **Continue** for a paused task. See the [Agent 5.0 engineering notes](./docs/ENGINEERING.en.md) for verified behavior and known limitations.

## Meet Xiaomo 1.0, your personal assistant

Xiaomo is your personal AI assistant across Chevoink. Open it in the desktop workspace sidebar or the bottom navigation on mobile, then choose a name and appearance. Switch between novels in the same conversation. You can also search the web, check messages, set reminders and look up your allowance before creating a single book.

| Try asking | What Xiaomo does |
| --- | --- |
| “Check today’s weather in Changzhou.” Then “Try again.” | Uses the conversation to form a public search query and cites sources. No writing session is needed. |
| “Where did I leave off? Write the next chapter.” | Identifies the book from the conversation and recent work, checks the latest draft and links to the saved chapter. Asks if the target is unclear. |
| “Let’s discuss changes to chapter two. Leave the draft alone.” | Discusses the options. An explicit rewrite saves a new version and keeps earlier drafts. |
| “Sort this file into outlines, characters and chapters.” | Opens the import flow. After you confirm the source and destination, the workspace parses and appends the material. Exports can cover chapters, a volume or the whole book. |
| “Check the first three chapters for timeline, motivation and foreshadowing issues.” | Can review independent questions in parallel, then checks and combines the findings into one response. |
| “Which comments asked about the next update? Draft a reply.” | Finds relevant messages, drafts in context and waits for your approval before sending. |
| “Call me Mo and remind me to proofread at 8 tonight.” | Remembers your preferred name and sets a reminder. You can correct or delete personal memories or turn off long-term memory. |

### From a conversation to a book

**Xiaomo handles requests directly by default.** It can create a book, prepare a synopsis and tags, design a cover, save outlines and chapter plans, and update character profiles, worldbuilding and story memory as you write. Each book has its own material. Personal preferences belong to your account.

- **One-time delegation.** Ask Xiaomo to have the writing Agent review the first three chapters of a specific book. Xiaomo checks the destination and follows that task through to its result.
- **Managed writing.** Confirm the goal and review criteria for an ongoing assignment. Xiaomo plans steps, follows the writing Agent’s progress, reviews results and requests revisions as needed. It pauses for decisions. You can check progress, add constraints, pause or cancel.
- **Chapter publishing.** Choose chapters, timing and audience. A chapter can have its own visibility. Confirm the plan once or grant ongoing permission within a defined scope. You can change or revoke it. At publication time, Xiaomo checks the specified or latest saved version and pauses an unfinished or conflicting chapter for your input.

**Which allowance applies?** Chat, direct web searches and Xiaomo’s reviews use the Xiaomo allowance. Writing Agent work, searches delegated to it and image generation use workspace credits.

### Input and alerts

Xiaomo supports text, on-device voice dictation, quoted messages and attachments. Notification sounds, volume and mute settings are configurable; playback depends on device and browser permissions.

<details>
<summary>View Agent and Xiaomo runtime flows and system architecture</summary>

### Agent runtime flow

The Agent works within the current project, chooses tools as needed, and uses actual execution results to decide the next step.

```mermaid
flowchart TD
  A[Author request or material] --> Start[Locate book, session and task<br/>Check model, access and budget]
  Start --> B[Build context from selections,<br/>files, plans and relevant history]
  B --> C[Load skills and project context<br/>Characters / world / story memory]
  C --> D[Model advances the current step]
  D --> E{Are tools needed?}
  D -->|Missing input| I[Ask the author and wait]
  I -->|Author responds| B
  E -->|Yes| F[Check tool arguments and scope<br/>Wait for approval if required]
  F -->|Research| Read[Search the web or read source text]
  F -->|Delegate| Child[Run subtasks and collect results]
  F -->|Write| Plan[Plan scenes as needed<br/>Check target and draft version]
  Plan --> Write[Save plans, chapters or cards<br/>Record target and revision]
  Write -->|Review required| Review[Check continuity and quality<br/>against the text and setting]
  Review -->|Revise| Plan
  Review -->|Passed| G[Record results<br/>Update context and progress]
  Write -->|No review required| G
  Child --> G
  Read --> G
  G --> D
  E -->|Ready to deliver| Verify{Check tasks, deliverables<br/>and required review evidence}
  Verify -->|More work possible| D
  Verify -->|Verified| H[Report results and open items]
  F -->|Interrupted| J[Keep checkpoint and operations<br/>Verify saved work and usage]
  J -->|Safe to resume| B
  J -->|Unresolved| Stop[Pause and report uncertainty]
```

For writing tasks, the Agent can read [the outline and previous ending](api/lib/agent/writing-local-context.ts), select [writing skills](api/lib/agent/skills/index.ts) and use scene tasks and open promises from the [Story Compiler](api/lib/agent/story-compiler.ts). Brainstorming can stay in chat. A streaming preview shows work in progress. A save receipt identifies the stored revision.

Before delivery, the Agent [checks tasks, saved changes and review records](api/lib/agent/runtime-completion-evidence.ts). A chapter can be saved while its review is still pending. Clients can replay events after reconnecting. If execution stops, the service checks [checkpoints and operation receipts](docs/AGENT-EXECUTION-FRAMES.md) before resuming.

### Xiaomo runtime flow

Xiaomo keeps the conversation with you. Internal tasks return findings to Xiaomo. Only an explicit handoff goes to a writing session.

```mermaid
flowchart TD
  S[Edits, imports and AI writes] --> Save[Coalesce committed saves]
  Save --> T[Quiet review · Dreaming<br/>Book cards, plans and watches]
  A[User message or choice] --> B[Recall relevant history and preferences<br/>Locate the book and current task]
  B --> C[Model understands the request and chooses an approach]
  C --> D{Are tools needed}
  D -->|No| E[Generate a natural reply or reaction]
  D -->|Yes| F[Load tools as needed<br/>Check scope and confirmation]
  F -->|Web search| Net[Search without a writing session<br/>Native search or configured provider]
  Net --> G
  F -->|Edit| Edit[Verify target and version<br/>Save and return a link]
  Edit --> G
  F -->|Memory / reminders / community| G[Verify and record actual tool results]
  G --> C
  F -->|Parallel review| N[Review independently and combine findings]
  N --> G
  F -->|Confirmed managed goal| O[Plan the next step]
  O --> H
  F -->|Explicit handoff| H[Submit to the writing Agent for the corresponding work]
  H --> I[Record and follow actual task status]
  J[Scheduled cloud check] --> K[Check due reminders and agreed task progress]
  I --> K
  K -->|Notification conditions met| L[Sync messages and notifications]
  E --> M[Persist conversation and actual results]
  M --> L
  I -->|Managed task| P[Review saved work]
  P -->|Revision or next step| O
  P -->|Author input needed| Q[Pause and ask the author]
  J --> R[Check scheduled releases<br/>Scope / chapter / version / visibility]
  R -->|Published or paused| L
  T --> U[Connect clues and check for conflicts<br/>Verify against the passage]
  U -->|Evidence found| V[Check revision and duplicates<br/>Defer during quiet hours]
  V -->|Still relevant| L
  U -->|Insufficient evidence| W[Stay silent]
  M --> Idle[Review recent messages when idle]
  Idle --> X[Index duplicates and preserve<br/>conflicts, commitments and sources]
  X -->|New evidence and available budget| Reflect[Reflect on corrections and preferences<br/>Identify reusable writing techniques]
  Reflect --> Recall[Recheck access and sources<br/>on a related request]
  Recall --> B
```

Xiaomo quietly reviews saved revisions. If you ask it to watch for a plot thread, it can connect the revised passage to notes from the same book. A finding needs a direct quote. During a conversation or quiet hours, Xiaomo can hold one finding for up to six hours before it expires.

**Xiaomo also organizes memory when idle.** With long-term memory enabled, [background consolidation](api/lib/ink-assistant/dream.ts) groups duplicate notes while preserving disagreements and sources. A technique like pacing a scene through dialogue can carry across books. Characters and plot details stay with their book.

[Chapter review](api/lib/ink-assistant/attention.ts) and conversation reflection share the platform’s proactive allowance. Without that budget, only local indexing runs. Background work leaves your manuscript, publishing decisions and original notes intact.

### System architecture

```mermaid
flowchart LR
  subgraph Client[Clients]
    WEB[React Web<br/>Studio / Editor / Reader]
    APP[Android Capacitor]
    WIN[Windows Tauri / WebView2]
  end
  subgraph Edge[Edge]
    NGINX[nginx<br/>HTTPS·enforced CSP·static cache]
  end
  subgraph Service[Chevoink services]
    API[Express API<br/>auth·works·community·usage]
    LOOP[Chevoink Agent 5.0<br/>research·planning·writing·revision]
    INK[Xiaomo personal assistant<br/>Chat · Book editing · Parallel review]
    JOBS[Cloud scheduler<br/>Reminders · Managed writing · Publishing]
    DREAM[Quiet review · Dreaming<br/>Memory retrieval · Associations · Reflection]
    SAVES[Chapter save events<br/>Revisions · Deduplication · Recovery]
    RUN[Task runtime<br/>Queue · Leases · Checkpoints]
    BILL[Usage and settlement<br/>Xiaomo / Workspace]
    SKILL[Skill OS<br/>creative skills·on-demand loading]
    STORY[Story Compiler<br/>Memory·Quality Review·Craft Retrieval]
    SSE[SSE Event Stream<br/>persistence·resume·replay]
  end
  subgraph Data[Data]
    PG[(PostgreSQL<br/>Revisions · Tasks · Notes · Receipts)]
    FILES[(Managed uploads and exports)]
  end
  subgraph Providers[Providers]
    LLM[OpenAI-compatible LLM]
    VISION[Vision / Image]
    SEARCH[Native Search / Web Search / Reader]
    TTS[TTS]
  end
  WEB --> NGINX
  APP --> NGINX
  WIN --> NGINX
  NGINX --> API
  API --> LOOP
  API --> INK
  INK -->|Explicit handoff| LOOP
  INK --> JOBS
  JOBS -->|Confirmed goal| LOOP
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

## Download and install

The latest combined GitHub Release contains the Windows standard installer, the Windows installer bundled with WebView2, the signed Android APK, and checksum files. The Windows installers currently remain unsigned preview builds.

[Open the web app](https://chevoink.chevolink.com) to start without installing anything. For desktop and mobile downloads, check the release notes and SHA-256 checksums on [GitHub Releases](https://github.com/Xcy8010/Chevoink/releases/latest).

| Device | Download | Installation and updates |
| --- | --- | --- |
| Windows x64 with WebView2 or internet access | Standard installer ending in `_x64-setup.exe` | Run the installer. Install future client updates manually. |
| Windows x64 requiring offline WebView2 setup | Installer with `webview2-offline` in the name | Includes WebView2 and the same Studio features as the standard package. |
| Android | Signed APK, also available [from the website](https://chevoink.chevolink.com/download/chevoink.apk) | Check for updates in the app and confirm installation when prompted. |

The current Windows installers are distributed unsigned for manual installation. External links and the account center open in the system's default browser. Studio on the web and inside the clients follows the web release selected for the account.

## User Guide

### Authors

1. Verify your phone number and open **Studio**. Create a project or import a project ZIP. Choose writing skills for the project.
2. Draft in Editor or send reference material to the Agent in Studio. Each message accepts up to six images and three files. Use TXT, Markdown, PDF or DOCX. Legacy DOC files require a conversion service, or you can save them as DOCX first.
3. Find, pin or archive tasks in the **Agent Operations Center**. Review chapters and versions in the project. Generate a cover or upload a PNG, JPEG or WebP image up to 10 MiB.
4. Publish or schedule chapters from chapter management. To back up your work, choose **Export** and select the plans, table of contents, chapters and project details to include.

### Readers

Register with an email verification code. Browse by genre or search for a title or author. Tap the center of a page to adjust the background, text size or narration speed. Add the book to your library to keep reading on another device.

## Developer resources

[Engineering guide](./docs/ENGINEERING.en.md) · [Development standards](./docs/DEVELOPMENT-STANDARDS.en.md) · [Agent evaluations (Chinese)](./tests/agent-evals/README.md) · [Windows client](./desktop/windows/README.md) · [Deployment and releases](#deployment--releases)

## Tech Stack

| Layer | Technology |
| --- | --- |
| Frontend | React 18 · Vite 6 · TypeScript · TailwindCSS · React Query 5 · Zustand 5 · React Router 7 |
| Backend | Express 4 · Prisma 6 · PostgreSQL · Zod |
| AI | built-in and custom text models · configurable vision models · OpenAI-compatible image generation · Edge TTS speech synthesis · platform web search and page fetching with configurable search providers and fallback engines |
| Agent | Agent Runtime (`api/lib/agent`): creative skills, project memory, chapter planning, research, review and real-time events |
| Xiaomo | `api/lib/ink-assistant` · Conversation, web research, book editing, parallel review, reminders, managed writing and scheduled publishing |
| Clients | Windows: Tauri / WebView2; Android: Capacitor |
| Testing | Vitest + Supertest + Testing Library (unit, PostgreSQL integration and UI interaction) |
| Deployment | PM2 + nginx · GitHub Actions (type check, lint, full coverage suite with isolated PostgreSQL, build, Agent evaluation, production and full dependency audits) |

## Directory Structure

```
├── api/               # Express backend (routes, lib business modules, config)
├── src/               # React frontend (app shell & routes, feature domains, shared components)
├── shared/contracts/  # Type contracts shared by frontend & backend
├── prisma/            # Data model schema, migrations, seed data
├── tests/             # Unit, PostgreSQL integration, UI interaction, Chevoink-CN-Fiction-Eval
├── docs/              # Engineering docs (ENGINEERING & DEVELOPMENT-STANDARDS, both bilingual)
├── plan/              # Design proposals and roadmap
├── deploy/            # nginx config & server deployment scripts
├── scripts/           # Workspace checks, CI, evaluation, and releases
├── desktop/windows/   # Tauri / WebView2 Windows client (main)
└── public/            # Static assets
```

## Quick Start

Work from the repository root on `main` with Node **22.23.2** and npm **10.9.8**. The setup command installs locked dependencies, verifies the runtime, and generates Prisma Client.

```sh
node scripts/start-work.mjs
node scripts/cloud-setup.mjs --install
cp .env.example .env
```

Use `Copy-Item .env.example .env` in Windows PowerShell. Fill in your local development settings and connect to a dedicated development PostgreSQL database before applying migrations to it. Vite proxies `/api` to the default API port 3001.

```sh
npm run prisma:migrate:deploy
npm run dev
```

Common scripts:

| Command | Description |
| --- | --- |
| `npm run dev` | Frontend + backend parallel development |
| `npm run check` | TypeScript type check |
| `npm test` | Run Vitest. Full database checks require a separately configured isolated test database. |
| `npx vitest run --coverage` | Generate coverage. CI applies its thresholds after merging all shards. |
| `npm run agent3:eval` | Emit a versioned deterministic skill routing evaluation snapshot with hashes and code SHA |
| `npm run lint` | ESLint check |
| `npm run build` | Production build |
| `pwsh -NoProfile -File scripts/deploy-production.ps1 -ExpectedCurrentRevision <full-live-SHA> -CiRunId <CI-run-ID>` | Authorized same-SHA CI deployment through PowerShell 7 |

## Deployment & Releases

- Web and API source live on `main`. A frontend-only release promotes an immutable build through the [web release channels](docs/APP-RELEASES.en.md) after full CI passes for the same commit. API deployments use the PowerShell entrypoint above and the observed live SHA.
- **Android** builds the Capacitor shell from `android/` on the `android-shell` branch of this repository. APKs are distributed through [Releases](https://github.com/Xcy8010/chevoink/releases).
- **Windows** source lives in `desktop/windows/` on `main`. The `chevoink-windows` branch is historical. See the [Windows client guide](desktop/windows/README.md).

## Environment Variables

All secrets are injected via `.env` (database, session signing, Tencent Cloud SMS, AI services, etc.); the template is at [.env.example](.env.example). Model API keys are encrypted at rest with AES-256-GCM. Production must use a dedicated `MODEL_CONFIG_ENCRYPTION_KEY`; back it up and rotate it deliberately, because losing it makes stored keys undecryptable. Sensitive files such as `.env`, certificates and keystores are excluded by `.gitignore` and never enter the repository.

## Community

Join the **Chevoink community group** (QQ group: `158443235`) to discuss the experience, report issues or contribute:

[Join the QQ group](https://qun.qq.com/universal-share/share?ac=1&authKey=O%2Bhtn0O51Qt5fW67Pj%2BSV7v0QI1%2FESTce7xHduNryLjTadVyekW9TMJcs0Wd5Qap&busi_data=eyJncm91cENvZGUiOiIxNTg0NDMyMzUiLCJ0b2tlbiI6ImdkU3I4ckRWR1M1L3hjTklTTGxHUnVYdVJ6bFNJeXN0c2ozbk1qd0pEeXpZb0JrdkZsbVNyUGtXY3lHZUFGYXQiLCJ1aW4iOiIyNDQ5MTI5ODYyIn0%3D&data=ys8RFeB2nMSORLKaLMkGLLRE8N8WU2t9WCjktU9Dg5YogAZktMZLLLMTj5t2KvcXA8K4p4J2NLPUEV0FO9OpRw&svctype=4&tempid=h5_group_info)

## Contributors and team

<p>
  <a href="https://github.com/Xcy8010"><img align="left" src="docs/assets/xcy-avatar.jpg" width="52" height="52" alt="XCY's GitHub avatar"></a>
  <strong><a href="https://github.com/Xcy8010">XCY</a></strong> · Project contributor<br>
  Contributes to all development and maintenance work on Chevoink, and shares source code and releases on GitHub.
</p>
<br clear="left">

<p>
  <a href="https://chevolink.com"><img align="left" src="docs/assets/chevolink-studio.jpg" width="52" height="52" alt="Chevolink logo"></a>
  <strong><a href="https://chevolink.com">Chevolink · 启创联科网络科技工作室</a></strong> · Development team<br>
  The studio behind Chevoink, developing the tools authors use to write and readers use to enjoy their stories.
</p>
<br clear="left">

## License

This project is open-sourced under the [GNU AGPL-3.0 License](LICENSE): free to use, modify, and distribute. **If you provide it as an online service (SaaS / web server), you must offer the corresponding, modifiable source code to that service's users.** Closed-source commercial deployment requires a separate [commercial licence](./docs/COMMERCIAL-LICENSE.md) from the original author.

## Special Thanks

Thank you to the maintainers, contributors and documentation authors behind these projects.

### Product and engineering references

| Project or documentation | Where it applies |
| --- | --- |
| [OpenAI Codex](https://github.com/openai/codex) | Tool progress in chat, collapsible panels, color-coded diffs and paragraph review. See [writing intent](./docs/AGENT-WRITING-INTENT.md) and [writing collaboration](./docs/AGENT-WRITING-COLLABORATION.md) for tool routing and Skill catalog references. |
| [Claude Code](https://github.com/anthropics/claude-code) | The [Skills guide](https://code.claude.com/docs/en/skills) informed the distinction between a discoverable catalog and detailed instructions loaded for a task. |
| [OpenCode](https://github.com/anomalyco/opencode) | The [compaction design](https://opencode.ai/docs/compaction/) helped us compare ways to retain summaries, recent text and long tool results. |
| [ZCode](https://zcode.z.ai/cn/docs/qa) | The public documentation helped us compare how model windows, tool results and reserved output space affect compaction. |
| OpenAI Dots / ChatGPT | Product design references for natural personal-assistant interaction, consistent identity, memory and task activity. |
| OpenClaw, Letta | Design research into assistant identity, layered memory and continuity; not a claim that their frameworks are directly integrated. |

### Open-source components used in the project

| Project or documentation | Where it applies |
| --- | --- |
| [React Flow / xyflow](https://github.com/xyflow/xyflow) | The [memory graph](./src/features/studio/components/MemoryGraphCanvas.tsx) uses `@xyflow/react` for nodes, edges, zoom, pan and minimap navigation. |
| [react-markdown](https://github.com/remarkjs/react-markdown) | Renders Markdown in [Agent replies](./src/features/studio/agent/components/AgentMarkdownText.tsx) and [plan previews](./src/features/studio/components/PlanMarkdownEditor.tsx). |
| [Lucide](https://github.com/lucide-icons/lucide) | The workspace uses `lucide-react` icons for toolbar, sidebar and task controls. |
| [dsh-pet · PC2005-cloud](https://github.com/PC2005-cloud/dsh-pet) | Source of the fish companion animations. Chevoink adapts the timing and transitions. The character credits are listed in the [upstream notes](https://github.com/PC2005-cloud/dsh-pet#许可). |
| [Three.js](https://github.com/mrdoob/three.js) | 3D graphics and relationship visualization. |
| [Milkdown](https://github.com/Milkdown/milkdown) | Markdown rich-text editing capabilities. |
| [Tauri](https://github.com/tauri-apps/tauri) / [Capacitor](https://github.com/ionic-team/capacitor) | Application frameworks for the Windows and Android clients. |

See [package.json](./package.json) for the full dependency list and version ranges. Product design references do not imply an official partnership, endorsement, or direct use of their source code.
