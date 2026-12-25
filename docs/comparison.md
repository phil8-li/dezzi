# How Dezzi Compares to Other Agentic Design Tools

Dezzi is an open-source (MIT), local-first agentic design tool that attaches to a running React (Next.js or Vite), Angular, or plain HTML dev server over a loopback proxy (`127.0.0.1`) and hands visual edits and pinned notes to your coding agent via ACP or remote HTTP MCP (`http://127.0.0.1:5747/mcp`). Your host app never imports Dezzi, and 0 KB ships to production.

This guide compares Dezzi honestly against other visual editors, AI UI builders, and developer inspection tools—including where another tool is the better choice. For an interactive summary on the web, see the [Dezzi comparison page](https://phil8-li.github.io/dezzi-landing-page/compare/).

---

## Side-by-side comparison

### Architecture, footprint, and frameworks

| Tool | Architecture | Edits existing codebase | Host app footprint | Supported frameworks |
| --- | --- | --- | --- | --- |
| **Dezzi** | Local loopback proxy (`127.0.0.1`) + Electron Mac app & CLI (from git clone) | Yes (any local dev server) | **0 KB in prod / zero host imports** (`package.json` untouched from clone; local state in `.local/dezzi/`) | React (Next.js, Vite with React), Angular, plain HTML |
| **Onlook (v2.0)** | Local-first Electron desktop app running Git worktrees + dev server | Yes (local Git repos) | Zero runtime SDK | Web frameworks your local dev server runs |
| **Stagewise** | Local desktop agentic IDE with integrated Chromium browser | Yes (local repos) | Zero host imports | Framework-agnostic web apps |
| **Lovable (Visual Edits)** | Cloud prompt-to-app workspace + managed hosting | Primarily greenfield / GitHub-synced Lovable apps | Cloud-hosted project | React + Tailwind CSS |
| **v0 by Vercel (Design Mode)** | Cloud AI UI builder + Vercel preview sandbox | Primarily v0 chats / GitHub-synced projects | Cloud sandbox runtime | React, Next.js, Tailwind CSS, shadcn/ui, HTML |
| **Figma (Dev Mode / MCP)** | Cloud vector design tool + optional official MCP server | No (edits Figma files, not live app DOM) | None (separate design file) | Design-file source of truth |
| **Builder.io Code (formerly Fusion)** | Cloud visual IDE & PR platform (+ local workspaces) | Yes (GitHub, GitLab, Bitbucket, Azure DevOps) | Connects to Git repo & DS index | React, Next.js, Vue, Svelte, Angular |
| **Browser DevTools** | Built-in browser DOM & CSS inspector | No (edits are ephemeral in memory) | 0 KB | Any web page |

### Design systems, coding-agent protocols, privacy, and licensing

| Tool | Design-system tokens & lint | Coding-agent integration | Privacy, accounts & API keys | License & pricing |
| --- | --- | --- | --- | --- |
| **Dezzi** | Project-native token pickers, box-model snapping, icon sets, built-in DS linting | **ACP local runs** (Claude Code, Cursor, Codex, Gemini CLI, Antigravity; adapters needed for Claude Code & Codex) + **Remote HTTP MCP** (11 tools) + **MCP App panel** | **Local-first** (`127.0.0.1`), 0 accounts, 0 API keys, 0 telemetry (GitHub update check optional; agent calls its own model) | **MIT**; free |
| **Onlook (v2.0)** | Design-system-aware prompting & responsive frames | Connects to Claude Code or ChatGPT/Codex + MCP connectors | Local desktop app; official binaries enable usage telemetry by default | **Apache-2.0** source (bundled icons/brand assets proprietary); free desktop app |
| **Stagewise** | Prompt-driven inspection & console/debugger context | Built-in multi-agent orchestrator (BYOK, some coding subscriptions, or local Ollama & vLLM) | Local IDE; uses BYOK API keys, supported subscriptions, or local model | **AGPL-3.0**; free BYOK/local, paid hosted/enterprise |
| **Lovable (Visual Edits)** | Pro+ design systems; direct Tailwind class edits | Built-in Lovable agent + MCP connectors | Cloud account required | **Proprietary SaaS**; Free tier, Pro $25/mo, Business $50/mo |
| **v0 by Vercel (Design Mode)** | Tailwind & shadcn/ui visual side panel | Built-in v0 models (Mini / Pro / Max) | Cloud account required | **Proprietary SaaS**; Free tier, paid Plus plan, Business $100/user/mo (check v0.app/pricing for current Plus rate) |
| **Figma (Dev Mode / MCP)** | Native Figma Variables & Code Connect | Official Figma MCP (`mcp.figma.com/mcp`) bridges design files to agents | Cloud account required | **Proprietary SaaS**; paid Dev/Full seats for heavy MCP usage |
| **Builder.io Code (formerly Fusion)** | Indexed design systems; Design System Intelligence on Enterprise | Built-in AI + Builder MCP (sync branches with Claude Code, Cursor, Codex) + Slack/Jira | Cloud account required; AI training on by default on Free & Pro | **Proprietary SaaS**; Free (60 credits/mo), Pro $24/user/mo, Team $40/user/mo (verify billing cycle on builder.io/pricing) |
| **Browser DevTools** | Raw computed CSS variables only | None built in (separate Chrome DevTools MCP adds inspection only) | Local in browser | Built into browser; free |

*Competitor facts checked against primary sources on 2026-12-25: [Onlook](https://github.com/onlook-dev/onlook), [Stagewise](https://github.com/stagewise-io/stagewise), [Lovable pricing](https://lovable.dev/pricing), [v0 pricing](https://v0.app/pricing), [Figma MCP](https://www.figma.com/developers), [Builder.io pricing](https://www.builder.io/pricing).*

*Note on React-only annotation and middleware tools:* Tools such as **Agentation** (`npm install agentation -D`, React 18+ only, PolyForm Shield) and **Frontman** (Next.js/Astro/Vite middleware, Apache-2.0 / AGPL-3.0) require adding packages or middleware inside your host app. Dezzi avoids any host-app dependency by attaching as an external loopback proxy.

---

## When Dezzi is the right fit

- **You already have a running web app** — including vibe-coded React (Next.js or Vite with React), Angular, or plain HTML apps — and want Figma-like visual editing instead of describing spacing, typography, and color tweaks in chat.
- **You want no imports and no production code in your repository.** Your app never imports Dezzi, 0 KB ships to production, and `package.json` stays untouched when run from a git clone. Local dev state goes in `.local/dezzi/` (add to `.gitignore`).
- **You already use a local coding agent** (Claude Code, Cursor, Codex, Gemini CLI, Antigravity, VS Code Copilot, or OpenCode) and want that agent to write every visual edit into source code (Dezzi itself writes files only for one-click lint fixes, saved control defaults, and checkpointed **Undo** on local runs).
- **Privacy and licensing matter.** Dezzi binds strictly to `127.0.0.1`, stores no API keys, requires no account, sends zero telemetry, and uses the permissive **MIT** license. (Dezzi checks GitHub for updates unless `DEZZI_NO_UPDATE_CHECK=1` is set, and your agent uses its own model service.)
- **You care about design-system fidelity and visual precision.** Dezzi provides nested four-side box-model spacing with token snapping, rulers and snapping guides, Option-hover gap measurement, built-in design-system linting, multi-route Canvas view (up to 16 routes), and pinned comments plus freehand drawing on the live app.

## When another tool fits better

- **Greenfield prompt-to-app creation with instant hosting and backend:** Pick **Lovable** or **v0 by Vercel** when you do not have a codebase yet and want a managed cloud sandbox, database wiring, and one-click web deployment.
- **Cloud visual editing for non-technical teammates without local dev servers:** Pick **Builder.io Code (formerly Fusion)** when PMs or marketers need browser-based cloud previews, SSO/RBAC, Slack/Jira bots, and PR approval workflows without running Node locally.
- **Early-stage exploration, brand systems, and multiplayer vector design before code exists:** Pick **Figma** (with Dev Mode and Figma MCP) for open-ended ideation, wireframing, vector illustration, and design orgs whose source of truth stays in Figma files.
- **Packaged Windows desktop installer or Git-worktree multi-viewport canvas:** Dezzi runs cross-platform from a git clone via `npx dezzi` (GitHub Actions CI is configured for macOS and Ubuntu but currently disabled on `phil8-li/dezzi`, last `main` CI run 2026-10-23; last full local macOS test run 2026-12-25; Windows is expected to run but untested), while its downloadable Electron app (`.dmg`, unsigned in `v0.1.1`) is currently macOS-first. If a native Windows desktop installer with Git-worktree frame isolation is mandatory today, evaluate **Onlook (v2.0)**.
- **Full standalone agentic IDE replacement with open-weight BYOK/local models:** Pick **Stagewise** if you want an all-in-one IDE + browser orchestrated around OpenRouter, supported coding subscriptions, or local Ollama/vLLM models rather than attaching to Claude Code, Cursor, or Codex.
- **Low-level network, memory, console, and DOM debugging:** Keep **Browser DevTools** open alongside Dezzi. Dezzi focuses on visual design editing, design tokens, annotations, and agent handoff—not performance profiling or breakpoint debugging.
- **Native mobile apps (iOS SwiftUI, Android Jetpack Compose) or Vue/Svelte/Solid/Astro apps:** Dezzi currently supports React (Next.js/Vite), Angular, and plain HTML served over HTTP. Vue, Svelte, Solid, and Astro are not supported.

---

## Tool-by-tool breakdown

### Dezzi vs. Onlook (v2.0)
- **What Onlook does well:** Runs local Git repositories in isolated worktrees inside an Electron desktop app (macOS and Windows), works with the web frameworks your local dev server runs, renders responsive frames on an infinite canvas, connects to Claude Code or Codex, and exports HTML/image/PDF artifacts.
- **Where Dezzi differs:** Dezzi provides a full Figma-style property inspector (nested box-model spacing with live token snapping, rulers/guides, built-in design-system linting, pinned notes + freehand drawing, multi-route Canvas view up to 16 pages), exposes an open remote HTTP MCP server + MCP App side panel for any MCP host, collects zero telemetry, and ships under pure MIT licensing without proprietary bundled assets.

### Dezzi vs. Stagewise
- **What Stagewise does well:** Combines a standalone desktop IDE, embedded Chromium browser, console/debugger context, and BYOK, coding-subscription, or local model orchestration (OpenRouter, Ollama, vLLM).
- **Where Dezzi differs:** Dezzi does not replace your editor or coding agent. It attaches to your running app as a focused visual design surface, keeps Claude Code / Cursor / Codex / Gemini CLI / Antigravity as the code writer via ACP or MCP, and is MIT-licensed rather than AGPL-3.0.

### Dezzi vs. Lovable & v0 by Vercel
- **What Lovable and v0 do well:** Fastest zero-setup cloud workflow to generate a brand-new React/Next.js/Tailwind app from prompts, tweak it visually in a cloud sandbox, and deploy immediately.
- **Where Dezzi differs:** Dezzi is built for existing local codebases (React, Next.js, Vite with React, Angular, or plain HTML) with zero cloud sync, zero accounts, zero per-seat or credit subscriptions, and full support for your own local coding agent over ACP and MCP.

### Dezzi vs. Figma (Dev Mode & Figma MCP)
- **What Figma does well:** Unmatched multiplayer vector design, prototyping, variable systems, and collaborative exploration before code exists, with an official MCP server that brings Figma frames into coding agents.
- **Where Dezzi differs:** Figma edits a separate design artifact that can drift from production code. Dezzi attaches directly to your live, running app—with real data, real CSS layout, and your repository's own design tokens—so every visual adjustment maps straight to source files when matched.

### Dezzi vs. Builder.io Code (formerly Fusion)
- **What Builder.io Code does well:** Cloud-hosted visual IDE with broad framework support (React, Next.js, Vue, Svelte, Angular), enterprise governance (SSO, RBAC, SOC 2), and Git PR automation for teammates who do not run local dev servers.
- **Where Dezzi differs:** Dezzi runs locally on `127.0.0.1` with zero repo uploads, zero seat or credit costs, zero AI training by Dezzi, and permissive MIT open source.

### Dezzi vs. Browser DevTools
- **What Browser DevTools does well:** Essential for inspecting computed styles, network requests, console logs, accessibility trees, and JavaScript debugging on any web page.
- **Where Dezzi differs:** DevTools edits disappear on reload and do not map back to JSX/Angular/HTML source files or design-system tokens. Dezzi turns live visual edits and pinned annotations into structured briefs with component source locations (when matched) for your coding agent to implement cleanly in code.

---

## Learn more

- [Dezzi README](../README.md) — install commands, quick start, and FAQ
- [Agent handoff (MCP & ACP)](agent-handoff.md) — all 11 MCP tools, local agent runs, Undo, and MCP App side panel
- [Agent plugin](agent-plugin.md) — one-step plugin install for Claude Code, Cursor, Codex, and Antigravity
- [Architecture](architecture.md) — loopback security model, zero host footprint, and what Dezzi writes
- [Interactive comparison on the web](https://phil8-li.github.io/dezzi-landing-page/compare/) — web comparison matrix and demos
