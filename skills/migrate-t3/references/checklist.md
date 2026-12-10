# T3 Migration Reference: MCPs, Manual Checklist, and Known Limits

## Global and project MCPs

T3 Code manages all MCP server types natively: stdio (`command` + `args`, `env`), header-auth HTTP (`url` + `headers`), browser-OAuth HTTP (`url`), and pre-registered OAuth HTTP (`url` + `oauth`), both globally and per-project (`projectId`). It injects them into every Antigravity account, Claude, and Codex session automatically while keeping secrets in T3's secret store.

- **Always configure MCPs via `t3_mcp_server_update`, never by editing `~/.t3/userdata/settings.json` directly.** T3 persists `{ enabled, transport: { type, ... } }` and redacts secrets into `~/.t3/userdata/secrets/`.
- **Global MCPs** (such as `browse` via `browse mcp`, or `slack`): omit `projectId` on `t3_mcp_server_update`.
- **Project-only MCPs** (such as `linear`, `planetscale`, `sentry`, or `cloudflare`): pass `projectId` on `t3_mcp_server_update` so their schemas load only in that project and do not bloat every other project's prompt prefix. Passing `{ enabled }` alone with `projectId` toggles an environment-level server for that project.
- **Avoid duplicates:** Once a server is configured in T3 Code, remove it from `~/.gemini/config/mcp_config.json` (which `migrate.mjs --apply` does automatically) so Antigravity does not register the server twice. Only keep standalone `agy`-CLI-only servers in `~/.gemini/config/mcp_config.json` if you run `agy` outside T3 Code.

## Reply with the manual checklist

End your reply with a brief list of what changed plus this exact checklist (omit only items `migrate.mjs --check` already verified complete, and fill in the real `<skill-dir>` path):

```markdown
### Manual checklist

- [ ] **Quit and reopen T3 Code, then start a fresh Antigravity thread** so `pstack`, skills, `AGENTS.md`, and T3 settings load. If T3 overwrote `settings.json` on quit, close T3 and run `node <skill-dir>/scripts/migrate.mjs --apply --t3-only`, then reopen T3.
- [ ] **Ensure `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1` is set on every Antigravity provider instance before signing in, then sign in once per account:** Antigravity ignores T3's `AGY_ACP_FORCE_FILE_STORAGE`, so multiple accounts share one macOS Keychain slot and clobber each other without `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1`. After restarting T3 Code with that env var set on every Antigravity account, sign in once per account so each writes its own `antigravity-oauth-token` file.
- [ ] **Sign in to Claude (`opus`) and Codex in T3 Code** so fallback, UI/visual delegation, and multi-family panels work.
- [ ] **Pair the OpenCode `browse` Chrome extension** (for signed-in Chrome and native clipboard): install from https://chromewebstore.google.com/detail/mfnicocicmmlkpjnaffgihfjhdgjkdjg, run `browse pair`, and paste the pairing code in the extension until `browse status` shows `Extension: connected`.
- [ ] **Grant `cua-driver` macOS permissions** (for native macOS apps): run `cua-driver permissions grant` and approve Accessibility and Screen Recording for `CuaDriver.app` until `cua-driver permissions status` reports both `true`.
- [ ] **Import signed-in Chrome profile into T3 Browser (macOS):** System Settings -> Privacy & Security -> Full Disk Access -> enable T3 Code -> quit Chrome (`Cmd+Q`) -> T3 Settings (`Cmd+,`) -> Browser -> Browser profiles -> `+ Add profile` -> Import from Chrome -> allow Keychain (disable Full Disk Access afterward if preferred).
- [ ] **Complete browser OAuth for remote T3 MCPs:** approve OAuth prompts in T3 Code for remote servers (such as Slack, Linear, Sentry, or Cloudflare); T3 shares them across Antigravity, Claude, and Codex automatically. (If you ran `migrate-t3` outside T3 Code, add any pending MCPs in T3 Settings -> MCP or re-run `migrate-t3` inside a T3 thread.)
- [ ] **Add issue tracker API keys** (such as Linear) in T3 Settings -> Source control & issues.
- [ ] **Verify in the fresh thread:** run `node .agents/pstack/lead.mjs` (in a pstack repo) and confirm `gemini-4-neon @high`.
```

## Known T3 and agy limits

- **Multi-account token storage:** Antigravity ignores T3's `AGY_ACP_FORCE_FILE_STORAGE` env var, so multiple Antigravity accounts share one macOS Keychain slot and clobber each other unless every `driver: "antigravity"` instance sets `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1` before signing in. After adding it, sign in once per account so each writes its own `antigravity-oauth-token` file.
- **Profile isolation:** Adding another Antigravity account creates a new hash folder; re-run `migrate.mjs --apply` so the new instance gets `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1` and profile symlinks.
- **Size caps:** `agy` truncates rule files past 24,000 bytes and drops skills past ~16,000 description chars.
- **Deferred T3 MCP tools:** T3 tools omitted from direct declarations (`t3_mcp_server_update`, `preview_*`, `t3_thread_*`, `watch_pull_request`, etc.) run via `tool_search` + `tool_call`, falling back to `acp-mcp-call` only when T3 MCP tools are absent.
- **Preview clipboard:** `preview_act` `Meta+c/v/a` does not drive native `<textarea>` clipboard; use `browse`.
- **Restart resume bug:** Resuming an old Antigravity thread after a T3 server restart can raise a false model-unavailable error; start a new thread or switch provider and back.
