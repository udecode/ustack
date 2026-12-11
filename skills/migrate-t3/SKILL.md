---
name: migrate-t3
description: "Migrate a setup from Claude Desktop and Claude Code to T3 Code (Antigravity Gemini 4 Neon, T3 config, MCPs, skills, pstack plugin, browse, cua-driver) and return a manual checklist for OAuth, permissions, and UI steps. Use when the user asks to run migrate-t3 or onboard to T3 Code."
---

# Migrate to T3 Code

Run this end-to-end when invoked inside a T3 Code Antigravity (`gemini-4-neon`) thread (or Claude Code). Do every automatable step without stopping, then finish with the manual checklist below so the user handles only OAuth, permissions, extension pairing, and UI clicks.

Let `<skill-dir>` be the directory holding this `SKILL.md`.

## Execute automatically

1. **Apply local config, T3 settings, and profile symlinks** from the current project checkout (or home directory outside a repo):
   ```sh
   node <skill-dir>/scripts/migrate.mjs --apply
   ```
   This idempotently:
   - Merges curated defaults from `<skill-dir>/assets/t3-defaults.json` into `~/.t3/userdata/settings.json` (Neon lead, Opus fallback, Hydrogen titles, favorites, hidden legacy models, worktree cleanup, semantic branches, device support) and `~/.t3/userdata/client-settings.json` (workflow defaults only), preserving local project UUIDs, microphones, browser profiles, fonts, existing `mcpServers`, and existing `providerInstances` `displayName` and `environment` entries.
   - Ensures every `driver: "antigravity"` instance in `providerInstances` sets `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1`, preserving existing env entries and flagging instances that set `AGY_ACP_FORCE_FILE_STORAGE` without `AGY_CLI_FORCE_FILE_TOKEN_STORAGE`.
   - Audits global `mcpServers` from Claude Desktop (`claude_desktop_config.json`), global Claude Code (`~/.claude.json`, never per-project `projects[cwd].mcpServers`), `~/.gemini/config/mcp_config.json`, and repo `.mcp.json` (skipping `@playwright/mcp` and `playwright`; T3 uses `preview_*`, `browse`, and Playwright CLI). It never writes `mcpServers` directly into `~/.t3/userdata/settings.json`; instead it prints secret-free `todo:` lines (and `--json` `mcpPlan`) for `t3_mcp_server_update`, flags any malformed flat `mcpServers` entries missing `transport`, and removes duplicate servers from `~/.gemini/config/mcp_config.json` once they are validly configured in T3.
   - Adds `~/.agents/skills` (and `~/.claude/skills` when present) to `~/.gemini/config/skills.json`.
   - Copies `~/.claude/CLAUDE.md` to `~/.gemini/AGENTS.md` when missing or empty.
   - Writes `~/.gemini/config/pstack-models.md` (`gemini-4-neon @high`, `inherit` subagents, Neon `@high` UI lead/judge + `opus @high` UI builder, `gemini-4-hydrogen @low`/`@medium` mechanical/routine lanes, 3-family panels with no Opus fallback for Astra) when missing.
   - Symlinks every `~/.t3/userdata/providers/antigravity/*/` profile to `~/.gemini/AGENTS.md` and `~/.gemini/config/{mcp_config.json,skills.json,pstack-models.md,plugins}` (plus `antigravity-acp/mcp_oauth_tokens.json` when present).
   - Strips `~/.gemini/config/plugins/pstack/agents/` (custom agent files like `comment-sicko.md` and `poteto-agent.md`) so Antigravity 1.5.17+ sessions never trigger the 4x custom-agent quota multiplier.
2. **Register global and project MCPs in T3 Code via `t3_mcp_server_update`** (run when inside a T3 Code thread; outside T3 Code, carry pending items into the manual checklist):
   - Call `t3_mcp_servers_read` (via `tool_search` + `tool_call`), inspect `node <skill-dir>/scripts/migrate.mjs --json --no-bin-check` (`mcpPlan`), and register every missing global MCP (stdio, header-auth HTTP, browser-OAuth HTTP, or custom-client OAuth HTTP) plus `browse` (`command: "~/.local/bin/browse"`, `args: ["mcp"]` when installed) via `t3_mcp_server_update`.
   - For project-only MCPs from `<repo>/.mcp.json`, call `t3_mcp_server_update` with `projectId` (from `t3_project_list`).
   - Pass secrets with `{ secretRef, prefix? }` from `request_secret` or `${ENV_VAR}` (never copy raw tokens into `settings.json`), and pass `oauth: { clientId, clientSecret? }` for remote servers requiring a pre-registered OAuth client (such as Google).
   - Re-run `node <skill-dir>/scripts/migrate.mjs --apply` afterward so promoted duplicates are removed from `~/.gemini/config/mcp_config.json`.
3. **Install or update the `pstack` Antigravity plugin** if step 1 reported a missing or stale `pstack` pin. Read the pinned tag from `.claude/settings.json` or `.agents/pstack.json` (default `main`), install globally (falling back to a direct copy when standalone `agy` CLI is not on `PATH`), strip its `agents/` folder, and re-run `--apply` so the T3 profile links `config/plugins`:
   ```sh
   git clone --depth 1 --branch <tag> https://github.com/michael-denyer/pstack-claude /tmp/pstack-claude
   if command -v agy >/dev/null 2>&1; then
     agy plugin install /tmp/pstack-claude/plugins/pstack
   else
     mkdir -p ~/.gemini/config/plugins
     rm -rf ~/.gemini/config/plugins/pstack
     cp -R /tmp/pstack-claude/plugins/pstack ~/.gemini/config/plugins/pstack
   fi
   rm -rf /tmp/pstack-claude ~/.gemini/config/plugins/pstack/agents
   node <skill-dir>/scripts/migrate.mjs --apply
   ```
   Never symlink `.agents/plugins/pstack` inside a repo; `agy` ignores symlinked project plugins.
4. **Install shared global `ustack` skills** if missing (`start`, `cleanup`, `skill-audit`):
   ```sh
   npx --yes skills add udecode/ustack --skill start cleanup skill-audit --agent antigravity claude-code --global -y
   ```
5. **Install required companion CLIs** if step 1 reported either missing:
   - OpenCode `browse` (required for signed-in Chrome and native clipboard; then register `browse mcp` in T3 via `t3_mcp_server_update`):
     ```sh
     curl -fsSL https://opencode.ai/browse/install | bash
     ```
   - `cua-driver` on macOS (required for native macOS app control):
     ```sh
     curl -fsSL https://cua.ai/driver/install.sh | bash
     ```
6. **Verify**:
   - Run `node <skill-dir>/scripts/migrate.mjs --check` and resolve any remaining automatable `todo:` items (if a profile has a non-empty local file conflicting with a symlink, tell the user instead of overwriting it).
   - If the repo has `node tooling/scripts/setup-doctor.mjs` or `node scripts/check-agent-contracts.mjs`, run it and apply any automatable `fix:` lines until it passes (carry any human-only `fix:` lines, such as `mac-watchdog` `sudo` install, into the final checklist).

## Reference, manual checklist, and limits

Read `references/checklist.md` before registering MCPs or writing the final manual checklist (covers global/project MCP rules, exact checklist items to return, and known T3/`agy` limits).
