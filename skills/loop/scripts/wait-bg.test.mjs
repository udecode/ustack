import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

// Stub T3 workflow runtime globals so workflows/loop.ts can be imported directly under node --test.
globalThis.T3 = {
  agent: Object.assign(() => {}, { try: () => {} }),
  step: () => {},
  tags: () => {},
  title: () => {},
  workflow: (_name, _cfg, fn) => fn,
};
globalThis.Schema = {
  Array: () => ({}),
  Boolean: {},
  Number: {},
  String: {},
  Struct: () => ({}),
  Union: () => ({}),
  Void: {},
  optional: () => ({}),
};
globalThis.Effect = {
  fn: (fn) => fn,
  sync: (fn) => fn,
  tryPromise: (fn) => fn,
};

const {
  extractGoalCmdTokens,
  isActiveWorktreeJob,
  parseLsofCwds,
  parsePsRows,
  selectActiveWorktreeJobPids,
  waitForActiveWorktreeJobs,
} = await import('../workflows/loop.ts');

describe('loop wait-bg worktree job detection', () => {
  it('parses lsof -Fpn and ps rows cleanly', () => {
    const cwds = parseLsofCwds('p101\nfcwd\nn/tmp/wt-a\np202\nfcwd\nn/tmp/wt-a/apps/www\n');
    assert.equal(cwds.get(101), '/tmp/wt-a');
    assert.equal(cwds.get(202), '/tmp/wt-a/apps/www');

    const procs = parsePsRows(
      '  101     1 S    node tooling/scripts/verify-milestone.mjs --milestone=W1\n' +
        '  202   101 S+   node /tmp/wt-a/node_modules/.bin/next build\n'
    );
    assert.deepEqual(procs, [
      {
        command: 'node tooling/scripts/verify-milestone.mjs --milestone=W1',
        pid: 101,
        ppid: 1,
        stat: 'S',
      },
      {
        command: 'node /tmp/wt-a/node_modules/.bin/next build',
        pid: 202,
        ppid: 101,
        stat: 'S+',
      },
    ]);
  });

  it('extracts script and command tokens from goalCmd', () => {
    assert.deepEqual(
      extractGoalCmdTokens('node tooling/scripts/verify-milestone.mjs --milestone=SOTA-WAVE-W1'),
      ['tooling/scripts/verify-milestone.mjs', 'verify-milestone.mjs']
    );
    assert.deepEqual(extractGoalCmdTokens('bun run verify:w1 && ./scripts/run-gate --strict'), [
      'bun run verify:w1',
      'verify:w1',
      './scripts/run-gate',
      'run-gate',
    ]);
  });

  it('matches verify-milestone, next build, pnpm/bun checks, and custom goalCmd while ignoring harnesses, MCPs, and daemons', () => {
    const goalTokens = extractGoalCmdTokens('node scripts/custom-gate.mjs --fast');

    const shouldMatch = [
      'node tooling/scripts/verify-milestone.mjs --milestone=SOTA-WAVE-W1',
      'node /wt/apps/www/node_modules/.bin/next build',
      'bun run build',
      'node /fnm/bin/pnpm --dir apps/www exec playwright test tests/browser/mcp-sandbox.spec.ts',
      'node /fnm/bin/pnpm --filter plite exec playwright test tests/plite-browser/donor/examples/inlines.test.ts',
      'node .agents/pstack/land.mjs --check pnpm check --affected',
      'node scripts/custom-gate.mjs --fast',
      'bun test packages/platejs',
      'node --test skills/loop/scripts/wait-bg.test.mjs',
      'turbo run build',
      'vitest run tests/claude',
      'pnpm test -g codex',
    ];
    for (const command of shouldMatch) {
      assert.equal(
        isActiveWorktreeJob({ command, pid: 100, ppid: 1, stat: 'S' }, goalTokens),
        true,
        `expected active match for: ${command}`
      );
    }

    const shouldIgnore = [
      '/bin/sh /Users/zbeyens/.local/bin/agy acp --gemini-dir /tmp',
      'claude --output-format stream-json --add-dir=/wt',
      '/Users/zbeyens/.local/bin/browse mcp',
      '/Users/zbeyens/.local/bin/browse serve',
      'node /Users/zbeyens/.npm/_npx/123/node_modules/.bin/playwright-mcp --browser chrome',
      'npm exec @playwright/mcp@latest --browser chrome --sandbox',
      '/wt/node_modules/.pnpm/turbo/bin/turbo --skip-infer daemon',
      'node /wt/node_modules/next/dist/telemetry/detached-flush.js',
      'node /wt/node_modules/.bin/esbuild --service=0.25.0',
      'node scripts/serve.mjs',
      'node /wt/node_modules/.bin/next dev --port 3519',
      'node /fnm/lib/node_modules/agent-device/dist/src/daemon.js',
    ];
    for (const command of shouldIgnore) {
      assert.equal(
        isActiveWorktreeJob({ command, pid: 100, ppid: 1, stat: 'S' }, goalTokens),
        false,
        `expected ignore for: ${command}`
      );
    }

    assert.equal(
      isActiveWorktreeJob(
        { command: 'node tooling/scripts/verify-milestone.mjs', pid: 100, ppid: 1, stat: 'Z' },
        goalTokens
      ),
      false
    );
  });

  it('selects only active jobs in the target worktree and skips self and other worktrees', () => {
    const wt = '/tmp/plate-wt-a';
    const other = '/tmp/plate-wt-b';
    const cwds = new Map([
      [10, wt],
      [11, wt],
      [20, wt],
      [21, `${wt}/apps/www`],
      [30, other],
      [40, '/tmp'],
    ]);
    const procs = [
      { command: 'node loop-runner.mjs', pid: 10, ppid: 1, stat: 'S' },
      { command: 'node tooling/scripts/verify-milestone.mjs', pid: 11, ppid: 10, stat: 'S' },
      { command: 'node tooling/scripts/verify-milestone.mjs', pid: 20, ppid: 1, stat: 'S' },
      { command: 'node /tmp/plate-wt-a/node_modules/.bin/next build', pid: 21, ppid: 20, stat: 'S+' },
      { command: 'node tooling/scripts/verify-milestone.mjs', pid: 30, ppid: 1, stat: 'S' },
      { command: `node ${wt}/tooling/scripts/custom-runner.mjs`, pid: 40, ppid: 1, stat: 'S' },
    ];

    assert.deepEqual(
      selectActiveWorktreeJobPids(wt, cwds, procs, {
        goalCmd: 'node tooling/scripts/custom-runner.mjs',
        selfPid: 10,
      }),
      [20, 21, 40]
    );
  });

  it('waits across step handoff gaps via quiet confirmation before returning', async () => {
    const wt = '/tmp/plate-wt-handoff';
    let calls = 0;
    const snapshots = [
      // Poll 1: verify-milestone.mjs running
      {
        cwds: new Map([[501, wt]]),
        procs: [{ command: 'node tooling/scripts/verify-milestone.mjs', pid: 501, ppid: 1, stat: 'S' }],
      },
      // Poll 2: brief handoff gap where nothing matches
      { cwds: new Map(), procs: [] },
      // Quiet confirm 1: next build started during handoff -> must keep waiting!
      {
        cwds: new Map([[502, `${wt}/apps/www`]]),
        procs: [{ command: 'node /tmp/plate-wt-handoff/node_modules/.bin/next build', pid: 502, ppid: 1, stat: 'S' }],
      },
      // Poll 3: next build still running
      {
        cwds: new Map([[502, `${wt}/apps/www`]]),
        procs: [{ command: 'node /tmp/plate-wt-handoff/node_modules/.bin/next build', pid: 502, ppid: 1, stat: 'S' }],
      },
      // Poll 4: finished
      { cwds: new Map(), procs: [] },
      // Quiet confirm 2: still quiet -> returns
      { cwds: new Map(), procs: [] },
    ];

    await waitForActiveWorktreeJobs(wt, {
      goalCmd: 'node tooling/scripts/verify-milestone.mjs',
      maxWaitMs: 5_000,
      pollMs: 10,
      probe: async () => snapshots[Math.min(calls++, snapshots.length - 1)],
      quietConfirmMs: 10,
      selfPid: 999999,
    });

    assert.equal(calls, 6);
  });

  it('waits for a real background verify-milestone.mjs process in a temp worktree until it exits', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'loop-wait-bg-'));
    const script = join(dir, 'verify-milestone.mjs');
    writeFileSync(script, 'setTimeout(() => process.exit(0), 1200);\n');

    const child = spawn(process.execPath, [script], {
      cwd: dir,
      stdio: 'ignore',
    });

    let childExited = false;
    child.on('exit', () => {
      childExited = true;
    });

    try {
      const started = Date.now();
      await waitForActiveWorktreeJobs(dir, {
        goalCmd: 'node verify-milestone.mjs',
        maxWaitMs: 15_000,
        pollMs: 200,
        quietConfirmMs: 100,
        // Use a dummy selfPid because the test spawned `child` as its own child process.
        selfPid: 999999,
      });
      const elapsed = Date.now() - started;

      assert.equal(childExited, true, 'waitForActiveWorktreeJobs returned while verify-milestone.mjs was still running');
      assert.ok(elapsed >= 1000, `expected wait >= 1000ms, got ${elapsed}ms`);
    } finally {
      if (!childExited) {
        try {
          child.kill('SIGTERM');
        } catch {}
      }
      rmSync(dir, { force: true, recursive: true });
    }
  });
});
