<p align="center">
  <a href="https://chevoink.chevolink.com">
    <img src="docs/assets/chevoink-readme-banner.png" alt="Chevoink 启创墨域 — AI writing and reading platform" width="1200">
  </a>
</p>

<h3 align="center">A spark of inspiration. A world in words.</h3>

<p align="center">
  Chevoink is a platform for writing and reading long-form fiction.<br>
  Keep outlines, character relationships and chapters together. Work with an AI partner to shape the plot, revise a draft and share your story with readers.<br>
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
  <a href="#quick-start">Quick Start</a> ·
  <a href="#download-and-install">Download</a> ·
  <a href="./docs/ENGINEERING.en.md">Engineering</a> ·
  <a href="#community">Community</a>
</p>

<p align="center"><a href="./README.md">简体中文</a> · <strong>English</strong></p>

---

## Product Preview

### Desktop

<table>
  <tr>
    <td align="center"><a href="docs/assets/previews/desktop-discover.png"><img src="docs/assets/previews/desktop-discover.png" alt="A wall of book covers with search for stories, authors and discussions" width="420"></a><br>Discover and browse book covers</td>
    <td align="center"><a href="docs/assets/previews/desktop-studio.png"><img src="docs/assets/previews/desktop-studio.png" alt="Agent conversation beside the chapter outline and project tree" width="420"></a><br>Writing chat and chapter outline</td>
  </tr>
  <tr>
    <td align="center"><a href="docs/assets/previews/desktop-relationships.png"><img src="docs/assets/previews/desktop-relationships.png" alt="A selected character with connected nodes highlighted and relationships listed in a floating card" width="420"></a><br>Character relationships</td>
    <td align="center"><a href="docs/assets/previews/desktop-galaxy.png"><img src="docs/assets/previews/desktop-galaxy.png" alt="Characters, items and other story entities connected across the galaxy view" width="420"></a><br>3D galaxy view</td>
  </tr>
</table>

### Mobile

<table>
  <tr>
    <td align="center"><a href="docs/assets/previews/mobile-writing.jpg"><img src="docs/assets/previews/mobile-writing.jpg" alt="Agent chat, chapter editor and conversations grouped by work, from left to right" width="300"></a><br>Writing workspace, editor and chats</td>
    <td align="center"><a href="docs/assets/previews/mobile-memory.jpg"><img src="docs/assets/previews/mobile-memory.jpg" alt="A character card, the story graph and skills enabled for the work" width="300"></a><br>Story memory, relationships and skills</td>
    <td align="center"><a href="docs/assets/previews/mobile-reading.jpg"><img src="docs/assets/previews/mobile-reading.jpg" alt="New arrivals, a book detail page and a selected passage in the reader" width="300"></a><br>Discovering and reading a book</td>
  </tr>
</table>

## Writing with Chevoink Agent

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

The main Agent keeps your selected reasoning level. On the built-in Speed route with High selected, about 8,192 tokens is a guideline for a drafting turn. Generation can continue past that point. Reasoning and output together can use up to 32,768 tokens, subject to model limits, configuration and available context. Charges depend on actual usage.

If Studio finds a conflicting local draft, compare timestamps, lengths and changes. To keep both versions, download and open the Markdown copy before clearing the local draft.

### Check the result

- **Skills and style** — Choose project skills for tasks such as dialogue or continuity. To learn from your own writing, open the style library and check which model will receive your samples. Review the active style before drafting.
- **Saved text** — Expand the writing action and open the chapter to confirm what was saved. A streaming preview can include text that has yet to be saved.
- **Review** — Ask for a read-only prose review with quotations. Check which revision the report covers. For continuity, ask the Agent to compare earlier chapters and flag what each character could know.

### Continuing work and choosing models

Use model assignments to select models and reasoning levels per task, either for this project or across projects. Options include built-in models, custom OpenAI-compatible endpoints and LM Studio or Ollama via the [local connector](./docs/LOCAL-MODELS.en.md). Keep the host computer online.

If you lose the connection, reopen the original conversation and check its status before sending another request. Use **Continue** for a paused task. See the [Agent 5.0 engineering notes](./docs/ENGINEERING.en.md) for verified behavior and known limitations.

<details>
<summary>Explore the Agent workflow and system architecture</summary>

### Runtime flow

The Agent works within the current project, chooses tools as needed, and uses actual execution results to decide the next step.

```mermaid
flowchart TD
  A[Author request or source material] --> B[Read relevant project context]
  B --> C[Select relevant skills as needed]
  C --> D[Model advances the current step]
  D --> E{Are tools needed}
  E -->|Yes| F[Use the required tools<br/>Research / read and write / review as needed]
  F --> G[Record actual results<br/>Update context and progress]
  G --> D
  E -->|Ready to respond| H[Summarize actual results and remaining work]
  D -->|Missing information or confirmation| I[Ask the author]
  I -->|Author responds| B
  F -->|Unable to continue| J[Keep existing work and explain the blocker]
  J --> H
```

You can discuss a plot point, research a detail or plan a chapter without drafting prose. Drafting and review depend on the task.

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
    LOOP[Agent Runtime<br/>research·planning·writing·revision]
    SKILL[Skill OS<br/>creative skills·on-demand loading]
    STORY[Story Compiler<br/>Memory·Quality Review·Craft Retrieval]
    SSE[SSE Event Stream<br/>persistence·resume·replay]
  end
  subgraph Data[Data]
    PG[(PostgreSQL<br/>schema·migrations)]
    FILES[(Managed uploads and exports)]
  end
  subgraph Providers[Providers]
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

## Meet Xiaomo, your personal assistant

On desktop, open **你的小墨** below **新对话** in the Studio sidebar. Choose a name and appearance, then select **开始聊天**. On a phone, tap **进入创作区** in the site’s bottom bar, then **小墨**. Switch from full-screen chat to **工作台** or **写作** to resume work. The shortcut follows your assistant’s name. Changing appearance keeps the conversation.

- **Find a book or conversation** by asking for its title, then ask where you left off. Check the book and conversation when names overlap. Follow a link in the reply to open the result.
- **Create a book** by specifying whether you want a blank private book or help planning it. A blank book may require confirmation under your permissions. Initial planning requires confirmation and uses the Studio allowance.
- **Delegate work** by naming the book, conversation and scope. For example, ask the first-draft conversation to flag conflicting dates in the first three chapters. Review the target, instructions and attachments on the card. Confirm to queue the work. Individual steps may still need approval. Studio tasks, web searches and image generation use the Studio allowance. Everyday chat has its own allowance. Applying a generated image as a cover needs separate confirmation.
- **Check progress** on desktop by selecting the assistant’s name at the top of chat. In **活动**, choose a recent task to see the related conversation and results you can access. **文件** links to images. **已送达** means the server received your message. **已读** means the model provider acknowledged receipt. Check the operation result for completion. Avoid resubmitting while the outcome is uncertain.
- **Manage names and memory** under the assistant’s name → **自定义**. **编辑名字和形象** changes the assistant. You can also say how you prefer to be addressed privately. Changing your public account nickname needs separate review and confirmation. Open **管理记忆** to inspect, correct or delete memories or turn off long-term memory. Deleting a memory preserves the conversation.
- **Check usage and messages** by asking about each allowance or requesting an unread summary. Ask explicitly to read a private message. Review the destination and content before confirming a post, comment or private message.

### Input and alerts

Expand a multiline draft to edit it and press Esc to collapse it. Select the microphone or use the default Ctrl+Shift+D shortcut to start dictation. Follow the prompts for the on-device speech pack and microphone access. While recording, press Esc to transcribe into the draft, select × to cancel, or use the send arrow to send after transcription.

In Studio **设置 → 通知**, choose alert types, select default, custom or muted audio and adjust the volume. Sounds can alert you when you leave the conversation or switch tabs or apps. Browser permissions, background restrictions and system mute settings can prevent playback.

## Feature Overview

| Area | What you can do |
| --- | --- |
| Writing | Manage conversations, tasks and project skills in Studio. Organize chapters, edit and preview prose in Editor. Switch panels on mobile. |
| Reading | Browse by genre, adjust fonts and page turns, listen with text-to-speech and sync your library and progress across devices. |
| Community | Comment on stories, join discussions, follow authors and send private messages. |
| Account | Sign in with an email address or phone number. Review active devices and sign out a specific device. |

## Download and install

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

### Open-source components used in the workspace

| Project or documentation | Where it applies |
| --- | --- |
| [React Flow / xyflow](https://github.com/xyflow/xyflow) | The [memory graph](./src/features/studio/components/MemoryGraphCanvas.tsx) uses `@xyflow/react` for nodes, edges, zoom, pan and minimap navigation. |
| [react-markdown](https://github.com/remarkjs/react-markdown) | Renders Markdown in [Agent replies](./src/features/studio/agent/components/AgentMarkdownText.tsx) and [plan previews](./src/features/studio/components/PlanMarkdownEditor.tsx). |
| [Lucide](https://github.com/lucide-icons/lucide) | The workspace uses `lucide-react` icons for toolbar, sidebar and task controls. |

See [package.json](./package.json) for the full dependency list and version ranges.
