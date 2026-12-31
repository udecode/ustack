---
name: mac-watchdog
description: Keep a Mac from freezing under agent workloads. A user launchd job records memory and Mach ports every 10 seconds, guards against runaway processes, WindowServer/launchd port leaks, orphaned headless browsers, and idle mobile simulators/emulators; a root job restarts fseventsd past 1 GB. Use to install, check or remove them, after a Mac freezes, swaps hard or logs the user out, when fseventsd holds GBs of memory, or to find which session or process caused it.
---

# mac-watchdog

Two launchd jobs record system state to `~/Library/Logs/mac-watchdog/` and intervene before freezes or WindowServer logouts.

| Job | Runs as | Does |
| --- | --- | --- |
| `dev.ustack.mac-watchdog` | user | Logs memory/ports every 10 s; guards runaways, port leaks, orphaned headless browsers, idle simulators/emulators |
| `dev.ustack.mac-watchdog.fseventsd` | root | Restarts `fseventsd` past 1 GB RSS |

Root never runs user-editable Node code, so `fseventsd.sh` stays a separate root-owned shell script. `<skill>` is this skill's base directory.

## Install, update or remove

1. User recorder: `zsh <skill>/scripts/install.sh` (no sudo). Copies `recorder.mjs` to `~/Library/Application Support/mac-watchdog`, compiles `footprint.c` with `cc`, writes `~/Library/LaunchAgents/dev.ustack.mac-watchdog.plist` using `realpath` of `node`, removes legacy `mem-log` jobs, starts the job, and prints the first sample. Fails if another recorder is running or `cc` is missing (`xcode-select --install`).
2. Root fseventsd watchdog: ask the user to run `sudo zsh <skill>/scripts/install-fseventsd.sh`. Installs `/usr/local/sbin` + `/Library/LaunchDaemons/dev.ustack.mac-watchdog.fseventsd.plist`, removes legacy `fseventsd-watchdog`, starts it, and prints `fseventsd` memory and recent `event table has grown too large` lines.
3. Uninstall: `zsh <skill>/scripts/install.sh uninstall` and `sudo zsh <skill>/scripts/install-fseventsd.sh uninstall` (logs stay).

## Check

- `launchctl print gui/$(id -u)/dev.ustack.mac-watchdog` and `launchctl print system/dev.ustack.mac-watchdog.fseventsd` show job state and exit codes.
- `node <skill>/scripts/report.mjs --last 3` prints recent samples. Stale samples mean the recorder stopped; check `~/Library/Logs/mac-watchdog/stderr.log` (reinstall if `node` moved).

## The recorder

Writes one JSONL line every 10 s to `~/Library/Logs/mac-watchdog/<UTC day>.jsonl` (10-day retention, ~30 MB/day): free memory, pressure, swap traffic, compressor size, footprint (not RSS, which misses compressed/swapped pages), Claude Code session attribution, and aggregate `sim`/`emu` totals when active. Every 6th line adds `top` output covering root daemons (`fseventsd`, `WindowServer` with `windowServerPorts`, `windowServerPid`, `windowServerRatePerMin`, and PID 1 `launchdPorts` + `byPorts`). `gapS` well above 10 means the recorder was starved.

## Guards

Limits: 40% of RAM (51 GB on 128 GB) or 25,000 Mach ports on non-protected user processes (`SIGTERM`, then `SIGKILL` after 10 s). User apps under `/Applications`, `/System/Applications`, `.app` bundles, `/System`, `/usr`, `/bin`, `/sbin`, and `/Library/Apple` are protected, except `LoginItems.appex` and cached Playwright test browsers under `ms-playwright/`.

- **WindowServer Mach-port leak, pressure brake, and orphaned headless browsers:** On macOS 27.x, `WindowServer` leaks Mach ports in its own IPC table each time a short-lived client opens a `CGSConnection` and exits (~3-11 ports per headless Chromium/WebKit/Firefox launch vs 0 per page inside a reused browser), climbing toward its ~307k IPC crash/logout limit. The recorder logs `windowServerPorts` and `windowServerRatePerMin` on every `top` sample, writes `~/Library/Logs/mac-watchdog/windowserver-pressure.json` (`forceSharedBrowser` at `40,000`, `pauseBackgroundBrowsers` at `220,000`), alerts loudly on `HIGH` (`120,000`, 6h cooldown) and `CRITICAL` (`200,000`, 4h cooldown) via `~/.config/mac-watchdog/alerts.json` (Discord DM/channel/webhook and optional macOS sound notification; `50,000` `WARN` is log-only), reaps `1Password Browser Helper` past `5,000` Mach ports, and silently reaps orphaned headless automation browsers (`ms-playwright/` or `chrome-headless-shell`) and orphaned `@playwright/mcp` servers reparented to PID 1 (`ppid === 1`) after 30 minutes.
- **Idle iOS Simulators and headless Android Emulators:** When no active mobile tool (`mobile-e2e`, `agent-device` CLI excluding its idle `daemon.js`, `xcodebuild`, `simctl`, `devicectl`, `expo`, `metro`, `react-native`, `gradle`, `detox`, `maestro`, `appium`, `adb install/shell/emu`) runs continuously: any booted `launchd_sim` silently runs `xcrun simctl shutdown all` after 30 idle minutes (or 10 idle minutes at >= 35 GB, under memory pressure, or when WindowServer >= 40,000 ports; warns at 10m if >= 25 GB or > 400 procs); headless Android emulators (`qemu-system-* -avd ... -no-window/-headless`) log a warning at 6h and silently run `adb -s emulator-<port> emu kill` at 24h (or 2h under pressure).
- **LoginItems / launchd Mach-port leak:** macOS 27.x `LoginItems.appex` leaks `OSLaunchdJob` monitors into PID 1 `launchd` until `MACH_MSG_IPC_SPACE` triggers a watchdog panic. Because System Settings cleanly respawns it, the recorder silently stops `LoginItems.appex` past 256 MB or 5,000 ports, and alerts loudly if PID 1 `launchd` passes 25,000 ports.

Routine cleanups (runaways, orphaned browsers, LoginItems, Mach-port helpers, idle simulators/emulators, and normal `fseventsd` restarts) log to `kills.jsonl` / `fseventsd.log` with no macOS desktop notifications. Only actionable alerts (`WindowServer HIGH/CRITICAL`, `launchd >= 25k`, and failed `fseventsd`/Docker recovery) notify. Override or disable kills with `MAC_WATCHDOG_KILL_GB=<GB> zsh <skill>/scripts/install.sh` (`0` disables kills/shutdowns while keeping logging, pressure state, and alerts).

## The fseventsd leak

On macOS 15.6 to 27.x, `fseventsd`'s event-table sweeper stops advancing after ~8.4M runs, leaking ~350 B per new path past 262,144 buckets (Hixie/contraptions, Apple forum 849819, anthropics/claude-code#98769). The root job checks `fseventsd` every 2 min; at 1 GB RSS it logs evidence to `fseventsd.log`, sends `SIGTERM` then `SIGKILL` (at most hourly; SIP blocks `launchctl kickstart -k`), and checks `docker info` to notify if Docker Desktop needs a restart. Run `sudo zsh <skill>/scripts/fseventsd-diag.sh` to inspect its event sources.

## Read a freeze

1. Find the timestamp: `sysctl -n kern.boottime` for forced restarts, `WindowServer_*.userspace_watchdog_timeout.spin` for logouts, or large `gap=` in logs for recoveries.
2. Print the prior 15 min: `node <skill>/scripts/report.mjs --from <HH:MM> --to <HH:MM> --detail [--day YYYY-MM-DD]`.
3. Check crash logs: `ls -lt /Library/Logs/DiagnosticReports ~/Library/Logs/DiagnosticReports` (`JetsamEvent`, `panic`, `.hang`, `.shutdownStall`, `userspace_watchdog_timeout`).
4. Name the climbing group/process/session or `fseventsd`/`WindowServer`/`launchd` count. Review reports before sharing (they include session titles and command lines).
