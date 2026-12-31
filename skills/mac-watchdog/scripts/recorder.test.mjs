import assert from 'node:assert/strict';
import test from 'node:test';

import {
  EMU_PRESSURE_SHUTDOWN_AGE_S,
  EMU_SHUTDOWN_AGE_S,
  EMU_WARN_AGE_S,
  ONE_PASSWORD_HELPER_LIMIT_PORTS,
  ORPHAN_HEADLESS_MIN_AGE_S,
  SIM_IDLE_GRACE_MS,
  SIM_IDLE_SHUTDOWN_MS,
  SIM_SHUTDOWN_MB,
  SIM_WARN_MB,
  SIM_WARN_PROCS,
  WS_FORCE_SHARED_BROWSER_PORTS,
  WS_PAUSE_BACKGROUND_BROWSERS_PORTS,
  buildWindowServerPressure,
  dispatchAlert,
  evaluateSimAndEmu,
  evaluateWindowServerAlert,
  guard,
  hasActiveMobileWork,
  isProtected,
  parseEtimeSeconds,
  simAndEmuStats,
  updateWindowServerRate,
  windowServerSuspects,
} from './recorder.mjs';

test('parseEtimeSeconds parses ps etime formats', () => {
  assert.equal(parseEtimeSeconds('00:45'), 45);
  assert.equal(parseEtimeSeconds('12:34'), 12 * 60 + 34);
  assert.equal(parseEtimeSeconds('02:15:10'), 2 * 3600 + 15 * 60 + 10);
  assert.equal(parseEtimeSeconds('04-18:33:40'), 4 * 86400 + 18 * 3600 + 33 * 60 + 40);
  assert.equal(parseEtimeSeconds('bad'), null);
  assert.equal(parseEtimeSeconds(undefined), null);
});

test('isProtected shields user apps and system binaries, allows cached ms-playwright browsers', () => {
  assert.equal(isProtected('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'), true);
  assert.equal(isProtected('/Applications/Claude.app/Contents/MacOS/Claude'), true);
  assert.equal(isProtected('/Applications/Discord.app/Contents/MacOS/Discord'), true);
  assert.equal(isProtected('/Applications/Linear.app/Contents/MacOS/Linear'), true);
  assert.equal(isProtected('/Applications/Cursor.app/Contents/MacOS/Cursor'), true);
  assert.equal(isProtected('/Applications/T3 Code (Nightly).app/Contents/MacOS/T3 Code (Nightly)'), true);
  assert.equal(isProtected('/System/Library/CoreServices/Finder.app/Contents/MacOS/Finder'), true);
  assert.equal(
    isProtected('/Users/dev/Library/Caches/ms-playwright/chromium-1228/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'),
    false,
  );
  assert.equal(
    isProtected('/Users/dev/Library/Caches/ms-playwright/chromium_headless_shell-1228/chrome-headless-shell-mac-arm64/chrome-headless-shell --headless'),
    false,
  );
  assert.equal(isProtected('node test.mjs'), false);
});

test('updateWindowServerRate computes ports/min and resets on PID change', () => {
  const history = [];
  const t0 = 1_700_000_000_000;
  assert.equal(updateWindowServerRate(history, t0, 414, 10_000), null);
  assert.equal(updateWindowServerRate(history, t0 + 30_000, 414, 10_050), null);
  assert.equal(updateWindowServerRate(history, t0 + 60_000, 414, 10_120), 120);
  assert.equal(updateWindowServerRate(history, t0 + 120_000, 414, 10_300), 150);
  // WindowServer restart resets history cleanly.
  assert.equal(updateWindowServerRate(history, t0 + 180_000, 70853, 4_200), null);
  assert.equal(history.length, 1);
  assert.equal(updateWindowServerRate(history, t0 + 240_000, 70853, 4_220), 20);
});

test('evaluateWindowServerAlert logs WARN silently, alerts loudly on HIGH and CRITICAL, and resets on PID change', () => {
  const state = { pid: null, level: null, lastAt: 0 };
  const t0 = 1_700_000_000_000;

  // Below WARN threshold stays silent.
  let res = evaluateWindowServerAlert(state, { now: t0, pid: 414, ports: 49_999, ratePerMin: 20, suspects: 'headless-browsers:2' });
  assert.equal(res.level, null);
  assert.equal(res.notifyText, null);

  // Crossing WARN logs warning text without spamming alerts.
  res = evaluateWindowServerAlert(state, { now: t0 + 60_000, pid: 414, ports: 50_100, ratePerMin: 25, suspects: 'headless-browsers:4' });
  assert.equal(res.level, 'WARN');
  assert.equal(res.notifyText, null);
  assert.match(res.warn, /suspects=\[headless-browsers:4\]/);

  // Within WARN cooldown stays log-only.
  res = evaluateWindowServerAlert(state, { now: t0 + 120_000, pid: 414, ports: 55_000, ratePerMin: 25, suspects: 'headless-browsers:4' });
  assert.equal(res.level, 'WARN');
  assert.ok(res.warn);
  assert.equal(res.notifyText, null);

  // Escalating WARN -> HIGH alerts immediately.
  res = evaluateWindowServerAlert(state, { now: t0 + 180_000, pid: 414, ports: 120_500, ratePerMin: 80, suspects: 'headless-browsers:8' });
  assert.equal(res.level, 'HIGH');
  assert.match(res.notifyText, /HIGH.*120,500/);

  // Escalating HIGH -> CRITICAL bypasses HIGH cooldown immediately and warns about ~307k limit.
  res = evaluateWindowServerAlert(state, { now: t0 + 240_000, pid: 414, ports: 200_000, ratePerMin: 110, suspects: 'headless-browsers:12' });
  assert.equal(res.level, 'CRITICAL');
  assert.match(res.notifyText, /CRITICAL.*200,000/);
  assert.match(res.notifyText, /307k/);

  // After WindowServer PID changes and restarts low, state resets cleanly.
  res = evaluateWindowServerAlert(state, { now: t0 + 300_000, pid: 70853, ports: 4_300, ratePerMin: 0, suspects: 'none' });
  assert.equal(res.level, null);
  assert.equal(state.pid, 70853);
  assert.equal(state.level, null);
});

test('guard reaps old orphaned headless browsers while shielding active children and user apps', () => {
  const procs = new Map([
    [
      1001,
      {
        pid: 1001,
        ppid: 1,
        fpMB: 180,
        rssMB: 120,
        comm: 'chrome-headless',
        age: '00:45:00',
        cmd: '/Users/dev/Library/Caches/ms-playwright/chromium_headless_shell-1228/chrome-headless-shell-mac-arm64/chrome-headless-shell --headless',
      },
    ],
    [
      1002,
      {
        pid: 1002,
        ppid: 999, // still owned by live parent runner
        fpMB: 180,
        rssMB: 120,
        comm: 'chrome-headless',
        age: '01:00:00',
        cmd: '/Users/dev/Library/Caches/ms-playwright/chromium_headless_shell-1228/chrome-headless-shell-mac-arm64/chrome-headless-shell --headless',
      },
    ],
    [
      1003,
      {
        pid: 1003,
        ppid: 1,
        fpMB: 120,
        rssMB: 80,
        comm: 'chrome-headless',
        age: '00:05:00', // younger than 30 min threshold
        cmd: '/Users/dev/Library/Caches/ms-playwright/chromium_headless_shell-1228/chrome-headless-shell-mac-arm64/chrome-headless-shell --headless',
      },
    ],
    [
      1004,
      {
        pid: 1004,
        ppid: 1,
        fpMB: 800,
        rssMB: 600,
        comm: 'Google Chrome',
        age: '05-00:00:00',
        cmd: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      },
    ],
    [
      1005,
      {
        pid: 1005,
        ppid: 1,
        fpMB: 10,
        rssMB: 8,
        comm: 'chrome_crashpad',
        age: '02:00:00',
        cmd: '/Users/dev/Library/Caches/ms-playwright/chromium-1228/chrome-mac-arm64/Google Chrome for Testing.app/Contents/Frameworks/Helpers/chrome_crashpad_handler',
      },
    ],
  ]);

  assert.equal(ORPHAN_HEADLESS_MIN_AGE_S, 1800);
  const killed = [];
  const notices = [];
  const res = guard(procs, null, {
    now: 1_700_000_000_000,
    killMB: 50_000,
    terminatedMap: new Map(),
    wsState: { pid: null, level: null, lastAt: 0 },
    mobileState: { simIdleSince: 0, lastSimWarnAt: 0, lastSimShutdownAt: 0, emuIdleSince: 0, lastEmuWarnAt: 0, lastEmuShutdownAt: 0 },
    killFn: (pid, sig) => killed.push([pid, sig]),
    notifyFn: (msg) => notices.push(msg),
    shutdownSimulatorsFn: () => false,
    killEmulatorFn: () => false,
  });

  assert.deepEqual(killed, [[1001, 'SIGTERM']]);
  assert.equal(res.kills.length, 1);
  assert.equal(res.kills[0].reason, 'orphaned-headless-browser');
  assert.equal(notices.length, 0);
});

test('hasActiveMobileWork detects real mobile commands and ignores idle adb fork-server and agent-device daemon', () => {
  const idle = new Map([
    [10, { pid: 10, ppid: 1, fpMB: 10, comm: 'adb', cmd: 'adb -L tcp:5037 fork-server server --reply-fd 4' }],
    [11, { pid: 11, ppid: 1, fpMB: 20, comm: 'node', cmd: 'node server.mjs' }],
    [
      12,
      {
        pid: 12,
        ppid: 1,
        fpMB: 64,
        comm: 'node',
        cmd: '/Users/dev/.local/share/fnm/node-versions/v24.14.1/installation/bin/node /Users/dev/.local/share/fnm/node-versions/v24.14.1/installation/lib/node_modules/agent-device/dist/src/daemon.js',
      },
    ],
  ]);
  assert.equal(hasActiveMobileWork(idle), false);

  for (const activeCmd of [
    'pnpm run mobile-e2e',
    'agent-device snapshot',
    '/usr/bin/xcodebuild test -scheme App',
    'node /repo/node_modules/.bin/expo start',
    'xcrun simctl boot AAAA-BBBB',
    'adb -s emulator-5554 install app.apk',
  ]) {
    const map = new Map([[20, { pid: 20, ppid: 1, fpMB: 50, comm: 'proc', cmd: activeCmd }]]);
    assert.equal(hasActiveMobileWork(map), true, `expected active for: ${activeCmd}`);
  }
});

test('simAndEmuStats aggregates launchd_sim and headless Android emulators', () => {
  const procs = new Map([
    [100, { pid: 100, ppid: 1, fpMB: 200, comm: 'launchd_sim', cmd: '/Library/Developer/CoreSimulator/launchd_sim' }],
    [101, { pid: 101, ppid: 100, fpMB: 1500, comm: 'SpringBoard', cmd: 'SpringBoard' }],
    [
      200,
      {
        pid: 200,
        ppid: 1,
        fpMB: 5800,
        comm: 'qemu-system-aar',
        age: '03-04:00:00',
        cmd: '/Users/dev/Android/Sdk/emulator/qemu/darwin-aarch64/qemu-system-aarch64-headless -avd Pixel_9_API_36 -no-window -port 5554',
      },
    ],
  ]);
  const { sim, emus } = simAndEmuStats(procs);
  assert.deepEqual(sim, { mb: 1700, n: 2 });
  assert.equal(emus.length, 1);
  assert.equal(emus[0].serial, 'emulator-5554');
  assert.equal(emus[0].avd, 'Pixel_9_API_36');
  assert.equal(emus[0].ageS, 3 * 86400 + 4 * 3600);
});

test('evaluateSimAndEmu enforces idle grace, warns at 25G/400 procs, shuts down idle sims >=35G or under pressure, and kills 24h+ idle emulators', () => {
  const state = {
    simIdleSince: 0,
    lastSimWarnAt: 0,
    lastSimShutdownAt: 0,
    emuIdleSince: 0,
    lastEmuWarnAt: 0,
    lastEmuShutdownAt: 0,
  };
  const t0 = 1_700_000_000_000;
  let simShutdowns = 0;
  const killedSerials = [];
  const notices = [];

  // First observation starts grace timer without shutting down yet.
  let res = evaluateSimAndEmu(state, {
    now: t0,
    sim: { mb: SIM_WARN_MB + 100, n: SIM_WARN_PROCS + 10 },
    emus: [{ pid: 200, mb: 5800, age: '00-08:00:00', ageS: EMU_WARN_AGE_S + 60, serial: 'emulator-5554', avd: 'Pixel', cmd: 'qemu -avd Pixel -no-window -port 5554' }],
    mobileActive: false,
    pressure: 'normal',
    allowShutdown: true,
    shutdownSimulators: () => (++simShutdowns, true),
    killEmulator: (s) => (killedSerials.push(s), true),
    notifyFn: (m) => notices.push(m),
  });
  assert.equal(simShutdowns, 0);
  assert.equal(killedSerials.length, 0);
  assert.equal(notices.length, 0);

  // Active mobile work resets grace timer.
  evaluateSimAndEmu(state, {
    now: t0 + SIM_IDLE_GRACE_MS - 1000,
    sim: { mb: SIM_SHUTDOWN_MB + 1000, n: 900 },
    emus: [],
    mobileActive: true,
    pressure: 'warn',
    allowShutdown: true,
    shutdownSimulators: () => (++simShutdowns, true),
    killEmulator: (s) => (killedSerials.push(s), true),
    notifyFn: (m) => notices.push(m),
  });
  assert.equal(state.simIdleSince, 0);
  assert.equal(simShutdowns, 0);

  // Restart idle timer; after full grace period at 26 GB normal pressure -> warn only, no shutdown.
  const t1 = t0 + SIM_IDLE_GRACE_MS;
  evaluateSimAndEmu(state, {
    now: t1,
    sim: { mb: SIM_WARN_MB + 1024, n: 300 },
    emus: [{ pid: 200, mb: 5800, age: '08:00:00', ageS: EMU_WARN_AGE_S + 60, serial: 'emulator-5554', avd: 'Pixel', cmd: 'qemu -avd Pixel -no-window -port 5554' }],
    mobileActive: false,
    pressure: 'normal',
    allowShutdown: true,
    shutdownSimulators: () => (++simShutdowns, true),
    killEmulator: (s) => (killedSerials.push(s), true),
    notifyFn: (m) => notices.push(m),
  });
  res = evaluateSimAndEmu(state, {
    now: t1 + SIM_IDLE_GRACE_MS,
    sim: { mb: SIM_WARN_MB + 1024, n: 300 },
    emus: [{ pid: 200, mb: 5800, age: '08:00:00', ageS: EMU_WARN_AGE_S + 60, serial: 'emulator-5554', avd: 'Pixel', cmd: 'qemu -avd Pixel -no-window -port 5554' }],
    mobileActive: false,
    pressure: 'normal',
    allowShutdown: true,
    shutdownSimulators: () => (++simShutdowns, true),
    killEmulator: (s) => (killedSerials.push(s), true),
    notifyFn: (m) => notices.push(m),
  });
  assert.equal(simShutdowns, 0);
  assert.equal(killedSerials.length, 0);
  assert.equal(notices.length, 0);
  assert.equal(res.warns.length, 2);

  // At >= 35 GB idle (and emulator >= 24h idle) -> clean shutdowns run.
  res = evaluateSimAndEmu(state, {
    now: t1 + SIM_IDLE_GRACE_MS + 10_000,
    sim: { mb: SIM_SHUTDOWN_MB + 512, n: 1200 },
    emus: [{ pid: 200, mb: 5800, age: '02-00:00:00', ageS: EMU_SHUTDOWN_AGE_S + 60, serial: 'emulator-5554', avd: 'Pixel', cmd: 'qemu -avd Pixel -no-window -port 5554' }],
    mobileActive: false,
    pressure: 'normal',
    allowShutdown: true,
    shutdownSimulators: () => (++simShutdowns, true),
    killEmulator: (s) => (killedSerials.push(s), true),
    notifyFn: (m) => notices.push(m),
  });
  assert.equal(simShutdowns, 1);
  assert.deepEqual(killedSerials, ['emulator-5554']);
  assert.deepEqual(
    res.actions.map((a) => a.reason),
    ['idle-simulators', 'idle-android-emulator'],
  );

  // Under memory pressure, emulator >= 2h idle shuts down too.
  state.lastEmuShutdownAt = 0;
  res = evaluateSimAndEmu(state, {
    now: t1 + SIM_IDLE_GRACE_MS + 20_000,
    sim: { mb: 0, n: 0 },
    emus: [{ pid: 201, mb: 5800, age: '02:30:00', ageS: EMU_PRESSURE_SHUTDOWN_AGE_S + 1800, serial: 'emulator-5556', avd: 'Space', cmd: 'qemu -avd Space -no-window -port 5556' }],
    mobileActive: false,
    pressure: 'warn',
    allowShutdown: true,
    shutdownSimulators: () => true,
    killEmulator: (s) => (killedSerials.push(s), true),
    notifyFn: (m) => notices.push(m),
  });
  assert.deepEqual(killedSerials, ['emulator-5554', 'emulator-5556']);
});

test('windowServerSuspects highlights headless automation browsers and top port holders', () => {
  const procs = new Map([
    [10, { pid: 10, ppid: 9, fpMB: 100, comm: 'chrome-headless', cmd: '/Users/dev/Library/Caches/ms-playwright/chromium_headless_shell-1228/chrome-headless-shell --headless' }],
    [11, { pid: 11, ppid: 9, fpMB: 100, comm: 'chrome-headless', cmd: '/Users/dev/Library/Caches/ms-playwright/chromium_headless_shell-1228/chrome-headless-shell --type=gpu-process' }],
  ]);
  const topSnap = {
    byPorts: [
      { pid: 1, ports: 5500, comm: 'launchd' },
      { pid: 414, ports: 125_000, comm: 'WindowServer' },
      { pid: 536, ports: 3400, comm: 'coreaudiod' },
    ],
  };
  const s = windowServerSuspects(procs, topSnap, [{ g: 'top:node', n: 45, mb: 4000 }]);
  assert.match(s, /headless-browsers:2/);
  assert.match(s, /coreaudiod:3400p/);
  assert.match(s, /node\(45\)/);
});

test('guard reaps 1Password Browser Helper past 5k ports and orphaned @playwright/mcp past 30m while keeping active parents', () => {
  const procs = new Map([
    [
      2001,
      {
        pid: 2001,
        ppid: 1,
        fpMB: 30,
        rssMB: 25,
        comm: '1Password Browse',
        age: '02:00:00',
        cmd: '2BUA8C4S2C.com.1password.browser-helper',
      },
    ],
    [
      2002,
      {
        pid: 2002,
        ppid: 1,
        fpMB: 45,
        rssMB: 40,
        comm: 'node',
        age: '00:45:00',
        cmd: 'node /Users/dev/.npm/_npx/123/node_modules/.bin/playwright-mcp --browser chrome',
      },
    ],
    [
      2003,
      {
        pid: 2003,
        ppid: 68223, // still owned by live parent
        fpMB: 45,
        rssMB: 40,
        comm: 'node',
        age: '05:00:00',
        cmd: 'node /Users/dev/.npm/_npx/123/node_modules/.bin/playwright-mcp --browser chrome',
      },
    ],
  ]);
  const topSnap = {
    rows: [],
    byPorts: [{ pid: 2001, ports: ONE_PASSWORD_HELPER_LIMIT_PORTS, comm: '1Password Browse' }],
  };
  const killed = [];
  const res = guard(procs, topSnap, {
    now: 1_700_000_000_000,
    killMB: 50_000,
    terminatedMap: new Map(),
    wsState: { pid: null, level: null, lastAt: 0 },
    mobileState: { simIdleSince: 0, lastSimWarnAt: 0, lastSimShutdownAt: 0, emuIdleSince: 0, lastEmuWarnAt: 0, lastEmuShutdownAt: 0 },
    killFn: (pid, sig) => killed.push([pid, sig]),
    notifyFn: () => {},
    shutdownSimulatorsFn: () => false,
    killEmulatorFn: () => false,
  });
  assert.deepEqual(killed, [
    [2001, 'SIGTERM'],
    [2002, 'SIGTERM'],
  ]);
  assert.deepEqual(
    res.kills.map((k) => k.reason),
    ['one-password-helper-ports', 'orphaned-playwright-mcp'],
  );
});

test('evaluateSimAndEmu shuts down any idle booted iOS simulator after 30m or after 10m under WindowServer pressure', () => {
  const state = {
    simIdleSince: 0,
    lastSimWarnAt: 0,
    lastSimShutdownAt: 0,
    emuIdleSince: 0,
    lastEmuWarnAt: 0,
    lastEmuShutdownAt: 0,
  };
  const t0 = 1_700_000_000_000;
  let simShutdowns = 0;

  // Low-RAM idle simulator (323 procs, 4 GB) starts timer at t0, does not shut down at 10m under normal WS ports.
  evaluateSimAndEmu(state, {
    now: t0,
    sim: { mb: 4096, n: 323 },
    emus: [],
    mobileActive: false,
    pressure: 'normal',
    wsPorts: 10_000,
    allowShutdown: true,
    shutdownSimulators: () => (++simShutdowns, true),
    killEmulator: () => false,
    notifyFn: () => {},
  });
  evaluateSimAndEmu(state, {
    now: t0 + SIM_IDLE_GRACE_MS,
    sim: { mb: 4096, n: 323 },
    emus: [],
    mobileActive: false,
    pressure: 'normal',
    wsPorts: 10_000,
    allowShutdown: true,
    shutdownSimulators: () => (++simShutdowns, true),
    killEmulator: () => false,
    notifyFn: () => {},
  });
  assert.equal(simShutdowns, 0);

  // At 30m continuous idle -> shuts down cleanly regardless of low RAM/proc count.
  const res30 = evaluateSimAndEmu(state, {
    now: t0 + SIM_IDLE_SHUTDOWN_MS,
    sim: { mb: 4096, n: 323 },
    emus: [],
    mobileActive: false,
    pressure: 'normal',
    wsPorts: 10_000,
    allowShutdown: true,
    shutdownSimulators: () => (++simShutdowns, true),
    killEmulator: () => false,
    notifyFn: () => {},
  });
  assert.equal(simShutdowns, 1);
  assert.equal(res30.actions[0].reason, 'idle-simulators');

  // Under WindowServer >= 40k pressure, shuts down after 10m idle grace.
  const stateWs = { simIdleSince: 0, lastSimWarnAt: 0, lastSimShutdownAt: 0, emuIdleSince: 0, lastEmuWarnAt: 0, lastEmuShutdownAt: 0 };
  let wsShutdowns = 0;
  evaluateSimAndEmu(stateWs, {
    now: t0,
    sim: { mb: 4096, n: 323 },
    emus: [],
    mobileActive: false,
    pressure: 'normal',
    wsPorts: WS_FORCE_SHARED_BROWSER_PORTS,
    allowShutdown: true,
    shutdownSimulators: () => (++wsShutdowns, true),
    killEmulator: () => false,
    notifyFn: () => {},
  });
  evaluateSimAndEmu(stateWs, {
    now: t0 + SIM_IDLE_GRACE_MS,
    sim: { mb: 4096, n: 323 },
    emus: [],
    mobileActive: false,
    pressure: 'normal',
    wsPorts: WS_FORCE_SHARED_BROWSER_PORTS,
    allowShutdown: true,
    shutdownSimulators: () => (++wsShutdowns, true),
    killEmulator: () => false,
    notifyFn: () => {},
  });
  assert.equal(wsShutdowns, 1);
});

test('buildWindowServerPressure flips forceSharedBrowser at 40k, high at 120k, and pauseBackgroundBrowsers at 220k', () => {
  const normal = buildWindowServerPressure({ now: 1_700_000_000_000, pid: 10, ports: 25_000, ratePerMin: 12 });
  assert.equal(normal.level, 'normal');
  assert.equal(normal.forceSharedBrowser, false);
  assert.equal(normal.pauseBackgroundBrowsers, false);

  const shared = buildWindowServerPressure({ now: 1_700_000_000_000, pid: 10, ports: WS_FORCE_SHARED_BROWSER_PORTS, ratePerMin: 30 });
  assert.equal(shared.level, 'normal');
  assert.equal(shared.forceSharedBrowser, true);
  assert.equal(shared.pauseBackgroundBrowsers, false);

  const high = buildWindowServerPressure({ now: 1_700_000_000_000, pid: 10, ports: 120_000, ratePerMin: 55 });
  assert.equal(high.level, 'high');
  assert.equal(high.forceSharedBrowser, true);
  assert.equal(high.pauseBackgroundBrowsers, false);

  const brake = buildWindowServerPressure({ now: 1_700_000_000_000, pid: 10, ports: WS_PAUSE_BACKGROUND_BROWSERS_PORTS, ratePerMin: 70 });
  assert.equal(brake.level, 'critical');
  assert.equal(brake.forceSharedBrowser, true);
  assert.equal(brake.pauseBackgroundBrowsers, true);
});

test('dispatchAlert sends Discord DM for actionable alerts and skips macOS banner when disabled', async () => {
  const calls = [];
  const fakeFetch = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    if (url.endsWith('/users/@me/channels')) return { ok: true, status: 200, json: async () => ({ id: 'dm-123' }) };
    return { ok: true, status: 200, json: async () => ({ id: 'msg-1' }) };
  };
  let osascriptCalls = 0;
  const logs = [];
  const res = await dispatchAlert('WindowServer CRITICAL: 210,000 Mach ports', {
    config: { discordBotToken: 'tok', discordUserId: '999', macosNotify: false, webhookUrl: null, discordChannelId: null },
    fetchFn: fakeFetch,
    logFn: (l) => logs.push(l),
    osascriptFn: () => {
      osascriptCalls++;
    },
  });
  assert.deepEqual(res, ['discord:200']);
  assert.equal(osascriptCalls, 0);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].body.recipient_id, '999');
  assert.match(calls[1].body.content, /WindowServer CRITICAL/);
  assert.equal(logs.length, 1);
});
