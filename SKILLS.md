# ustack skills

20 skills: 20 maintained in ustack, plus 0 unchanged upstream skills installed with named npx skills add commands. The engineering method (poteto-mode, its playbooks, the principle skills and pstack's review skills) comes from the pstack plugin, not from ustack. Methods load only when relevant; tool access is separate from installation.

## Review (6)

| Skill | Purpose |
| --- | --- |
| [bill-guard](skills/bill-guard/SKILL.md) | Audit billing, rate-limit, auth, and abuse-protection guardrails across Cloudflare, Vercel, GitHub Actions, Upstash, Puppeteer, and AI routes. |
| [blind-arena](skills/blind-arena/SKILL.md) | Run a clean-room, anonymized multi-model blind shootout comparing your product against real competitors from a buyer, developer, or coding-agent perspective. Use for /blind-arena, blind competitor benchmarks, pricing/API/docs/perf/UI evaluations, or simulating external choice without repo bias. |
| [skill-audit](skills/skill-audit/SKILL.md) | Audit custom skills, playbooks, AGENTS.md rules, coding/vision docs, sync-pstack assets, and pstack overrides for drift, overlap, dead routes, size bloat, and routing bloated coding prose to pstack:no-prose. |
| [check-audit](skills/check-audit/SKILL.md) | Audit tests, landing speed, Local CI reliability, check tiers, verification hooks, and tooling scripts to cut bloat, flakes, and dead gates while keeping E2E, public boundary, and invariant coverage intact. |
| [retro](skills/retro/SKILL.md) | Run an out-of-the-loop third-eye factory, codebase, or shipped-product audit (dynamic fact/dogfooding miners, Neon xhigh + cross-model judges, retro self-audit, interactive dashboard, and post-fix convergence loop) to catch bloat, missing gates, live UX/install breaks, and bold 50%+ cuts auto-/ceo misses. Use manually for /retro, /retro product, /factory-audit, "how is the queue / progress going? hhf", or "are we over-engineering?". |
| [sota](skills/sota/SKILL.md) | Establish the Greenfield SOTA ceiling from zero (no worthness filter), run Stage 0a 20-scout literature research and Stage 0b synthesis, front-load a 3-model /architect panel to catch major misses before writing code, prove surviving bets in parallel 2-round control-arm pilots and formal checks, lock a hard freeze, and ship direct-to-trunk waves with Shift-Left gates. Use for /sota, /zero-bridge, Greenfield SOTA design, SOTA pivots, bridge audits, package merges, or breaking first-principles redesigns. |

## Communication (3)

| Skill | Purpose |
| --- | --- |
| [clip](skills/clip/SKILL.md) | Record, check and render demo clips or stacked before-and-after images/clips for chat, team posts, social posts, or bug repros. Use before recording any app clip or attaching before/after screenshots. |
| [launch-film](skills/launch-film/SKILL.md) | Produce studio-grade product launch films, raw zero-music technical explainers, and multi-clip X launch threads by dissecting fresh top launches, directing on real mounted UI, and looping blind QA plus full-audio watches to 60 fps masters. Use for /launch-film, flagship launch videos, raw architectural explainers, X launch threads, or grading a launch cut against current benchmarks. |
| [video-transcripts](skills/video-transcripts/SKILL.md) | Extract one-frame-per-second stills, contact sheets, and speech audio from a local or linked video, transcribe them with the active agent or subagent (or unmodified headless agy from CLI runtimes), and verify the transcript against the frames. |

## Workflow (5)

| Skill | Purpose |
| --- | --- |
| [loop](skills/loop/SKILL.md) | Run a lightweight persistent goal loop via T3 Workflows (worker -> deterministic goalCmd -> finish-line "Nothing forgot / Is that best?" challenge, delegating code reviews and landing to pstack). Use for /loop, persistent mode, "go all phases without pause", or multi-turn goals with a clear check command. |
| [pandora](skills/pandora/SKILL.md) | Run Pandora's Box v10 via T3 Workflows (Greenfield SOTA ambition with zero effort filter, clean-room pilot before rejecting bold bets, verifyCmd gate, durable land checks, stop-after-round, 5-round plateau pause, 3-model review + Blind Challenger). |
| [passwords](skills/passwords/SKILL.md) | Set up unattended 1Password access on a Mac or sign in to websites and apps without repeated human approvals. Use for new-device setup, passwords, authenticator codes, email or SMS verification, passkey alternatives, and blocked logins. |
| [redo](skills/redo/SKILL.md) | Redo a prior pstack run at a higher effort or stronger model, treating its plan as a draft and rerunning only units below target. Use for \"redo <plan, page or PR>\" or a Babysit levels failure. |
| [start](skills/start/SKILL.md) | Launch one or more standalone top-level T3 Code worktree threads (`t3_thread_launch` / `create_threads`) from a short prompt or the current chat's agreed plan. Use for /start, /start <task>, or spinning off independent work. |

## Maintenance (3)

| Skill | Purpose |
| --- | --- |
| [cleanup](skills/cleanup/SKILL.md) | Audit disk usage and remove idle git worktrees, Next.js caches, test Postgres DBs, and unused Bun/npx/uv/Docker caches while preserving active checkouts. Use for /cleanup, /cleanup disk, or freeing worktree/build disk space. |
| [migrate-t3](skills/migrate-t3/SKILL.md) | Migrate a setup from Claude Desktop and Claude Code to T3 Code (Antigravity Gemini 4 Neon, T3 config, MCPs, skills, pstack plugin, browse, cua-driver) and return a manual checklist for OAuth, permissions, and UI steps. Use when the user asks to run migrate-t3 or onboard to T3 Code. |
| [sync-pstack](skills/sync-pstack/SKILL.md) | Set up pstack in a project and keep every managed project on one pinned tag and shared AGENTS.md overrides block. Use to install, sync, bump, or compare pstack setups, change project review rules, or propagate a shared workflow lesson. |

## Monitoring (3)

| Skill | Purpose |
| --- | --- |
| [mac-watchdog](skills/mac-watchdog/SKILL.md) | Keep a Mac from freezing under agent workloads. A user launchd job records memory and Mach ports every 10 seconds, guards against runaway processes, WindowServer/launchd port leaks, orphaned headless browsers, and idle mobile simulators/emulators; a root job restarts fseventsd past 1 GB. Use to install, check or remove them, after a Mac freezes, swaps hard or logs the user out, when fseventsd holds GBs of memory, or to find which session or process caused it. |
| [pstack-doctor](skills/pstack-doctor/SKILL.md) | Check every running agent session for a stuck or endless loop, find the pstack rule, override or project playbook that drives it, and propose a steer message and a rule fix. Use for /pstack-doctor, "is any session stuck or endless?", "are my sessions making progress?", a session that has run more than a day, a stop the doctor's Stop hook blocked, and the owner's regular sanity check. |
| [pstack-pulse](skills/pstack-pulse/SKILL.md) | Show Claude Code and Codex pstack sessions on the iPhone lock screen through ActivitySmith and in the Mac menubar, with each plan's pipeline, and buzz when a session needs you, ships or fails. |

## Unchanged upstream installation

For a project-local install, run these from the project directory and name each agent; use `--global` only for an explicitly requested user-wide install. Skip a skill whose pinned contents already match.

```sh
```

Project rules govern testing, native tools and publication; do not fork an unchanged method just to add a routing sentence.

## Capability requirements

These skills remain installed when a tool is absent; an unavailable live action or independent review is reported, never marked as passed.

- **bill-guard:** Node.js 22+.
- **blind-arena:** Node.js 22+ (plus T3 Code `t3_project_list` + `delegate_task` across 3 model families for clean-room judging).
- **check-audit:** Node.js 22+.
- **cleanup:** Node.js 22+, Git and lsof; a session tool that lists sessions with their folders, or a one-day wait before a worktree counts as unused.
- **clip:** Bun, ffmpeg and ffprobe; Chromium for playwright-core, which the skill installs on first use.
- **launch-film:** Node.js 22+, ffmpeg, ffprobe, and Gemini API access (or 1Password CLI via passwords) plus multi-model T3 Code delegation (`claude-opus-5-6` and `gpt-6.3-astra`).
- **loop:** Node.js 22+, Git, and T3 Code (with Labs Workflows enabled for ~/.t3/workflows/loop.ts).
- **mac-watchdog:** macOS with launchd, Node.js and the Xcode command line tools for cc; sudo once for the fseventsd watchdog.
- **migrate-t3:** Node.js 22+, T3 Code, the agy (Antigravity) CLI, OpenCode browse (Chrome extension) and cua-driver (macOS); Claude Code and Codex CLIs for UI slices and multi-family panels.
- **pandora:** Node.js 22+, Git, and T3 Code (with Labs Workflows enabled for ~/.t3/workflows/pandora.ts).
- **passwords:** macOS login Keychain, 1Password CLI and an account with service-account access; authorized browser or native-app controls that can consume credentials without exposing them.
- **pstack-doctor:** Node.js 22+, Git and ripgrep; pstack-pulse for live session state, Antigravity ACP transcripts for Gemini 4 Neon sessions, and a session tool that lists sessions for the rest.
- **pstack-pulse:** macOS with launchd and the Keychain, Node.js 22+ and sqlite3; an ActivitySmith account and key; Tailscale Funnel for the session list.
- **retro:** Node.js 22+ and Git; optional sibling skill-audit/check-audit scanners, T3 CLI, and launchctl.
- **skill-audit:** Node.js 22+.
- **sota:** Git, ripgrep, and curl (plus T3 Code workflows for saturation research loops and multi-model panels).
- **start:** A T3 Code session with the t3-code MCP tools (`t3_thread_launch` and `create_threads`, directly or via `acp-mcp-call`).
- **sync-pstack:** Node.js 22+ and Git; the Claude Code and Codex CLIs for plugin pins and smoke tests.
- **video-transcripts:** ffmpeg, ffprobe, curl, and jq.

## Deliberate boundaries

ustack holds shared methods that pstack does not cover. It excludes product-specific schemas, routes, fixtures, provider adapters, release environments and personal configuration; those belong to each project. Framework packages (React, Next.js, Prisma, tRPC and the like) are stack-specific: install named official packages with the Skills CLI after source review. The skills contain no accounts, credentials, personal histories or connector configuration.
