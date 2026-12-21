import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

const recordedAgentCalls = [];

function eff(payload) {
  return {
    ...payload,
    *[Symbol.iterator]() {
      return yield this;
    },
  };
}

// Stub T3 workflow runtime globals so workflows/loop.ts can be imported directly under node --test.
globalThis.T3 = {
  agent: Object.assign(
    (name, opts) => eff({ __kind: 'agent', name, opts }),
    { try: (name, opts) => eff({ __kind: 'agent.try', name, opts }) }
  ),
  step: (name, _cfg, effect) => eff({ __kind: 'step', name, effect }),
  tags: () => eff({ __kind: 'noop' }),
  title: () => eff({ __kind: 'noop' }),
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
  sync: (fn) => eff({ __kind: 'sync', fn }),
  tryPromise: (fn) => eff({ __kind: 'tryPromise', fn }),
};

const loopModule = await import('../workflows/loop.ts');
const {
  default: loopWorkflow,
  findWorkflowStepThread,
  isWorkflowStepCompleted,
  recoverLoopWorker,
  resolveActiveAntigravityInstanceId,
  resolveModel,
  resolveWorktreeByBranch,
} = loopModule;

const sqliteBin = existsSync('/usr/bin/sqlite3') ? '/usr/bin/sqlite3' : 'sqlite3';

function writeJson(filePath, data) {
  mkdirSync(join(filePath, '..'), { recursive: true });
  writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`);
}

function makeTempEnv() {
  const root = mkdtempSync(join(tmpdir(), 'loop-recovery-'));
  const homeDir = join(root, 'home');
  const t3Home = join(homeDir, '.t3');
  mkdirSync(join(t3Home, 'userdata'), { recursive: true });
  mkdirSync(join(homeDir, 'Library', 'Caches', 'zstack'), { recursive: true });
  return { root, homeDir, t3Home };
}

function createStateDb(t3Home, sql) {
  const dbPath = join(t3Home, 'userdata', 'statev2.sqlite');
  const schema = `
CREATE TABLE workflow_steps (
  run_id TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  status TEXT NOT NULL,
  attempts INTEGER NOT NULL,
  detail TEXT,
  thread_id TEXT,
  started_at TEXT,
  ended_at TEXT,
  environment_id TEXT,
  result_json TEXT,
  said TEXT,
  turn_id TEXT
);
CREATE TABLE orchestration_v2_projection_threads (
  thread_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  title TEXT NOT NULL,
  default_provider TEXT NOT NULL,
  runtime_mode TEXT NOT NULL,
  interaction_mode TEXT NOT NULL,
  active_provider_thread_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  archived_at TEXT,
  deleted_at TEXT,
  payload_json TEXT NOT NULL,
  provider_instance_id TEXT,
  fork_run_ids_json TEXT
);
`;
  execFileSync(sqliteBin, [dbPath], { input: `${schema}\n${sql}\n` });
  return dbPath;
}

async function runWorkflowGenerator(gen, handlers) {
  let next = gen.next();
  while (!next.done) {
    const yielded = next.value;
    if (yielded?.__kind === 'noop') {
      next = gen.next(undefined);
    } else if (yielded?.__kind === 'sync') {
      next = gen.next(yielded.fn());
    } else if (yielded?.__kind === 'tryPromise') {
      next = gen.next(await yielded.fn());
    } else if (yielded?.__kind === 'step') {
      const eff = yielded.effect;
      const val = eff?.__kind === 'tryPromise' ? await eff.fn() : eff?.__kind === 'sync' ? eff.fn() : undefined;
      next = gen.next(val);
    } else if (yielded?.__kind === 'agent') {
      recordedAgentCalls.push({ name: yielded.name, opts: yielded.opts });
      next = gen.next(await handlers.onAgent(yielded.name, yielded.opts));
    } else if (yielded?.__kind === 'agent.try') {
      next = gen.next(handlers.onAgentTry ? await handlers.onAgentTry(yielded.name, yielded.opts) : { outcome: 'done', value: { done: true, summary: 'ok', findings: [] } });
    } else {
      next = gen.next(undefined);
    }
  }
  return next.value;
}

describe('loop Antigravity cooldown resolution (aswap-cooldowns.json)', () => {
  it('reads aswap-cooldowns.json and aswap-config.json manualOnly, skipping cooling and held instances', () => {
    const { root, homeDir, t3Home } = makeTempEnv();
    const nowMs = 1_800_000_000_000;
    try {
      writeJson(join(t3Home, 'userdata', 'settings.json'), {
        defaultModelSelection: { instanceId: 'LE' },
        providerInstances: {
          antigravity: { displayName: 'ZU', driver: 'antigravity', enabled: true },
          LE: { displayName: 'LE', driver: 'antigravity', enabled: true },
          EL: { displayName: 'EL', driver: 'antigravity', enabled: true },
          disabledAg: { displayName: 'OFF', driver: 'antigravity', enabled: false },
        },
      });
      writeJson(join(homeDir, 'Library', 'Caches', 'zstack', 'aswap-config.json'), {
        manualOnly: ['ZU'],
      });
      writeJson(join(homeDir, 'Library', 'Caches', 'zstack', 'aswap-cooldowns.json'), {
        activeInstanceId: 'LE',
        cooldowns: {
          LE: { untilMs: nowMs + 60_000 },
        },
      });

      assert.equal(
        resolveActiveAntigravityInstanceId('antigravity', { homeDir, t3Home, nowMs }),
        'EL'
      );

      // Explicit cooling Antigravity instance is redirected to healthy EL.
      assert.deepEqual(
        resolveModel(
          { instanceId: 'LE', model: 'gemini-4-neon', options: [{ id: 'thought_level', value: 'high' }] },
          'high',
          { homeDir, t3Home, nowMs }
        ),
        { instanceId: 'EL', model: 'gemini-4-neon', options: [{ id: 'thought_level', value: 'high' }] }
      );

      // Explicit healthy Antigravity instance (even manualOnly) is respected.
      assert.deepEqual(
        resolveModel(
          { instanceId: 'antigravity', model: 'gemini-4-neon' },
          'high',
          { homeDir, t3Home, nowMs }
        ),
        { instanceId: 'antigravity', model: 'gemini-4-neon' }
      );

      // When all auto instances are cooling, falls back to ready manualOnly instance.
      writeJson(join(homeDir, 'Library', 'Caches', 'zstack', 'aswap-cooldowns.json'), {
        activeInstanceId: 'EL',
        cooldowns: {
          LE: { untilMs: nowMs + 60_000 },
          EL: { untilMs: nowMs + 60_000 },
        },
      });
      assert.equal(
        resolveActiveAntigravityInstanceId('antigravity', { homeDir, t3Home, nowMs }),
        'antigravity'
      );

      // Codex reasoningEffort over high remains capped at high.
      assert.deepEqual(
        resolveModel(
          { instanceId: 'codex', model: 'gpt-6.3-astra', options: [{ id: 'reasoningEffort', value: 'xhigh' }] },
          'xhigh',
          { homeDir, t3Home, nowMs }
        ),
        { instanceId: 'codex', model: 'gpt-6.3-astra', options: [{ id: 'reasoningEffort', value: 'high' }] }
      );
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });
});

describe('loop worker-1 retry recovery and worktree reuse', () => {
  it('finds the original root workflow thread while ignoring subagents and failed branch_already_exists threads', async () => {
    const { root, t3Home } = makeTempEnv();
    const wtDir = join(root, 'wt-wave-w2');
    mkdirSync(wtDir, { recursive: true });
    const runId = '80ef840cab7b3b6ef3fe3f89a70b3d0d';

    try {
      const rootPayload = JSON.stringify({
        branch: 'loop/zb-sota-wave-w2',
        worktreePath: wtDir,
        modelSelection: {
          instanceId: 'LE',
          model: 'gemini-4-neon',
          options: [{ id: 'thought_level', value: 'high' }],
        },
        workflowRun: { runId, workflow: 'loop', step: 'worker-1' },
        lineage: {
          parentThreadId: null,
          relationshipToParent: null,
          rootThreadId: 'workflow:root-worker-1',
          workflowStep: true,
        },
      }).replace(/'/g, "''");

      const subagentPayload = JSON.stringify({
        branch: 'loop/zb-sota-wave-w2',
        worktreePath: wtDir,
        workflowRun: { runId, workflow: 'loop', step: 'worker-1' },
        lineage: {
          parentThreadId: 'workflow:root-worker-1',
          relationshipToParent: 'subagent',
          rootThreadId: 'workflow:root-worker-1',
          workflowStep: false,
        },
      }).replace(/'/g, "''");

      const failedRetryPayload = JSON.stringify({
        branch: 'loop/zb-sota-wave-w2',
        worktreePath: null,
        workflowRun: { runId, workflow: 'loop', step: 'worker-1' },
        lineage: {
          parentThreadId: null,
          relationshipToParent: null,
          rootThreadId: 'workflow:failed-retry-2',
          workflowStep: true,
        },
      }).replace(/'/g, "''");

      createStateDb(
        t3Home,
        `
INSERT INTO workflow_steps (run_id, name, kind, status, attempts, thread_id)
VALUES ('${runId}', 'worker-1', 'agent', 'failed', 1, 'workflow:root-worker-1');

INSERT INTO orchestration_v2_projection_threads
  (thread_id, project_id, title, default_provider, runtime_mode, interaction_mode, created_at, updated_at, payload_json, provider_instance_id)
VALUES
  ('workflow:root-worker-1', 'proj-1', '🔁 zb-sota-wave-w2', 'antigravity', 'full-access', 'default', '2026-12-21T00:44:48.920Z', '2026-12-21T01:42:13.915Z', '${rootPayload}', 'LE'),
  ('thread:subagent:abc', 'proj-1', 'Subagent', 'antigravity', 'full-access', 'default', '2026-12-21T00:50:00.000Z', '2026-12-21T01:40:00.000Z', '${subagentPayload}', 'LE'),
  ('workflow:failed-retry-2', 'proj-1', '🔁 zb-sota-wave-w2', 'antigravity', 'full-access', 'default', '2026-12-21T01:42:14.032Z', '2026-12-21T01:42:15.077Z', '${failedRetryPayload}', 'LE');
`
      );

      assert.equal(await isWorkflowStepCompleted({ runId, stepName: 'worker-1', t3Home }), false);

      const found = await findWorkflowStepThread({ runId, stepName: 'worker-1', t3Home });
      assert.ok(found);
      assert.equal(found.threadId, 'workflow:root-worker-1');
      assert.equal(found.worktreePath, wtDir);
      assert.equal(found.providerInstanceId, 'LE');
      assert.equal(found.modelSelection?.model, 'gemini-4-neon');
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  it('resolves an existing git worktree by branch name in a real git repo', async () => {
    const root = mkdtempSync(join(tmpdir(), 'loop-git-wt-'));
    const repo = join(root, 'repo');
    const wt = join(root, 'wt-branch');
    mkdirSync(repo, { recursive: true });
    try {
      execFileSync('git', ['init', '-b', 'main'], { cwd: repo, stdio: 'ignore' });
      execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo, stdio: 'ignore' });
      execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repo, stdio: 'ignore' });
      writeFileSync(join(repo, 'README.md'), 'hi\n');
      execFileSync('git', ['add', 'README.md'], { cwd: repo, stdio: 'ignore' });
      execFileSync('git', ['commit', '-m', 'init'], { cwd: repo, stdio: 'ignore' });
      execFileSync('git', ['worktree', 'add', '-b', 'loop/demo-slug', wt, 'main'], { cwd: repo, stdio: 'ignore' });

      const resolved = await resolveWorktreeByBranch(repo, 'loop/demo-slug');
      assert.equal(resolved ? realpathSync(resolved) : null, realpathSync(wt));
      assert.equal(await resolveWorktreeByBranch(repo, 'loop/nonexistent'), null);
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  it('reuses threadId and reconfigures a cooling Antigravity provider on retry', async () => {
    const { root, homeDir, t3Home } = makeTempEnv();
    const wtDir = join(root, 'wt-quota');
    mkdirSync(wtDir, { recursive: true });
    const runId = 'run-quota-retry';
    const nowMs = 1_800_000_000_000;

    try {
      writeJson(join(t3Home, 'userdata', 'settings.json'), {
        defaultModelSelection: { instanceId: 'EL' },
        providerInstances: {
          LE: { displayName: 'LE', driver: 'antigravity', enabled: true },
          EL: { displayName: 'EL', driver: 'antigravity', enabled: true },
        },
      });
      writeJson(join(homeDir, 'Library', 'Caches', 'zstack', 'aswap-cooldowns.json'), {
        activeInstanceId: 'EL',
        cooldowns: {
          LE: { untilMs: nowMs + 120_000 },
        },
      });

      const rootPayload = JSON.stringify({
        branch: 'loop/quota-slug',
        worktreePath: wtDir,
        modelSelection: {
          instanceId: 'LE',
          model: 'gemini-4-neon',
          options: [{ id: 'thought_level', value: 'high' }],
        },
        workflowRun: { runId, workflow: 'loop', step: 'worker-1' },
        lineage: {
          parentThreadId: null,
          relationshipToParent: null,
          rootThreadId: 'workflow:quota-worker',
          workflowStep: true,
        },
      }).replace(/'/g, "''");

      createStateDb(
        t3Home,
        `
INSERT INTO workflow_steps (run_id, name, kind, status, attempts, thread_id)
VALUES ('${runId}', 'worker-1', 'agent', 'failed', 1, 'workflow:quota-worker');
INSERT INTO orchestration_v2_projection_threads
  (thread_id, project_id, title, default_provider, runtime_mode, interaction_mode, created_at, updated_at, payload_json, provider_instance_id)
VALUES
  ('workflow:quota-worker', 'proj-1', '🔁 quota-slug', 'antigravity', 'full-access', 'default', '2026-12-21T00:00:00Z', '2026-12-21T00:30:00Z', '${rootPayload}', 'LE');
`
      );

      const configureCalls = [];
      const execFn = async (cmd, args) => {
        if (cmd === 't3' && args[0] === 'thread' && args[1] === 'configure') {
          configureCalls.push(args);
          return { exitCode: 0, stdout: '{}', stderr: '' };
        }
        const out = execFileSync(cmd, args, { encoding: 'utf8' });
        return { exitCode: 0, stdout: out, stderr: '' };
      };

      const recovered = await recoverLoopWorker({
        branch: 'loop/quota-slug',
        execFn,
        homeDir,
        nowMs,
        projectRoot: root,
        runId,
        stepName: 'worker-1',
        t3Home,
      });

      assert.deepEqual(recovered, {
        reconfiguredTo: 'EL',
        threadId: 'workflow:quota-worker',
        worktreePath: wtDir,
      });
      assert.equal(configureCalls.length, 1);
      assert.deepEqual(configureCalls[0], [
        'thread',
        'configure',
        '--provider',
        'EL',
        '--model',
        'gemini-4-neon',
        '--option',
        'thought_level=high',
        '--json',
        'workflow:quota-worker',
      ]);
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  it('replays worker-1 retry via thread reuse instead of workspace.type=worktree', async () => {
    const { root, t3Home } = makeTempEnv();
    const repo = join(root, 'repo');
    const wt = join(root, 'wt-w2');
    const runDir = join(root, 'run-dir');
    mkdirSync(repo, { recursive: true });
    const prevT3Home = process.env.T3CODE_HOME;
    process.env.T3CODE_HOME = t3Home;

    try {
      execFileSync('git', ['init', '-b', 'main'], { cwd: repo, stdio: 'ignore' });
      execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo, stdio: 'ignore' });
      execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repo, stdio: 'ignore' });
      writeFileSync(join(repo, 'README.md'), 'init\n');
      execFileSync('git', ['add', 'README.md'], { cwd: repo, stdio: 'ignore' });
      execFileSync('git', ['commit', '-m', 'init'], { cwd: repo, stdio: 'ignore' });

      const runId = 'run-end-to-end-retry';
      const payload = {
        baseRef: 'main',
        branch: 'loop/e2e-retry',
        goal: 'Finish Wave W2',
        maxChallenges: 0,
        maxIterations: 1,
        project: repo,
        runDir,
        slug: 'e2e-retry',
      };

      // Attempt 1: branch/worktree does not exist yet -> creates worktree, then fails mid-turn.
      recordedAgentCalls.length = 0;
      await assert.rejects(
        () =>
          runWorkflowGenerator(loopWorkflow(payload, { id: runId }), {
            onAgent: async (_name, opts) => {
              assert.equal(opts.workspace?.type, 'worktree');
              assert.equal(opts.workspace?.branch, 'loop/e2e-retry');
              // Simulate T3 creating the branch/worktree and recording the root thread before quota failure.
              execFileSync('git', ['worktree', 'add', '-b', 'loop/e2e-retry', wt, 'main'], {
                cwd: repo,
                stdio: 'ignore',
              });
              const threadPayload = JSON.stringify({
                branch: 'loop/e2e-retry',
                worktreePath: wt,
                workflowRun: { runId, workflow: 'loop', step: 'worker-1' },
                lineage: {
                  parentThreadId: null,
                  relationshipToParent: null,
                  rootThreadId: 'workflow:created-attempt-1',
                  workflowStep: true,
                },
              }).replace(/'/g, "''");
              createStateDb(
                t3Home,
                `
INSERT INTO workflow_steps (run_id, name, kind, status, attempts, thread_id)
VALUES ('${runId}', 'worker-1', 'agent', 'failed', 1, 'workflow:created-attempt-1');
INSERT INTO orchestration_v2_projection_threads
  (thread_id, project_id, title, default_provider, runtime_mode, interaction_mode, created_at, updated_at, payload_json, provider_instance_id)
VALUES
  ('workflow:created-attempt-1', 'proj-1', '🔁 e2e-retry', 'antigravity', 'full-access', 'default', '2026-12-21T00:00:00Z', '2026-12-21T00:30:00Z', '${threadPayload}', 'EL');
`
              );
              throw new Error('Individual quota reached');
            },
          }),
        /Individual quota reached/
      );

      // Attempt 2: automatic retry reuses the created workerThreadId instead of workspace.type=worktree.
      recordedAgentCalls.length = 0;
      const retryResult = await runWorkflowGenerator(loopWorkflow(payload, { id: runId }), {
        onAgent: async (_name, opts) => {
          assert.deepEqual(opts.thread, { threadId: 'workflow:created-attempt-1' });
          assert.equal(opts.workspace, undefined);
          assert.match(opts.brief, /Continue from where your previous turn stopped/);
          return { thread: { threadId: 'workflow:created-attempt-1' }, value: 'done' };
        },
      });
      assert.equal(retryResult.status, 'goal_met');
      assert.equal(realpathSync(retryResult.worktreePath), realpathSync(wt));

      // Fresh second run targeting a branch whose worktree already exists reuses existing_worktree.
      recordedAgentCalls.length = 0;
      const freshRunResult = await runWorkflowGenerator(loopWorkflow(payload, { id: 'run-different-id' }), {
        onAgent: async (_name, opts) => {
          assert.equal(opts.thread, undefined);
          assert.equal(opts.workspace?.type, 'existing_worktree');
          assert.equal(realpathSync(opts.workspace?.worktreePath), realpathSync(wt));
          return { thread: { threadId: 'workflow:fresh-thread-2' }, value: 'done' };
        },
      });
      assert.equal(freshRunResult.status, 'goal_met');
    } finally {
      if (prevT3Home === undefined) delete process.env.T3CODE_HOME;
      else process.env.T3CODE_HOME = prevT3Home;
      rmSync(root, { force: true, recursive: true });
    }
  });
});

describe('loop planEachRound (xhigh plan -> high execute)', () => {
  it('plans each round with xhigh, executes with high, and stops when planner returns done=true', async () => {
    const { root, t3Home } = makeTempEnv();
    const repo = join(root, 'repo');
    const wt = join(root, 'wt-plan');
    const runDir = join(root, 'run-dir');
    mkdirSync(repo, { recursive: true });
    mkdirSync(wt, { recursive: true });
    const prevT3Home = process.env.T3CODE_HOME;
    process.env.T3CODE_HOME = t3Home;

    try {
      const events = [];
      const result = await runWorkflowGenerator(
        loopWorkflow(
          {
            baseRef: 'origin/next',
            branch: 'loop/plan-test',
            goal: 'Saturate CI speedups',
            maxChallenges: 1,
            maxIterations: 5,
            planEachRound: true,
            project: repo,
            runDir,
            slug: 'plan-test',
            worktreePath: wt,
          },
          { id: 'run-plan-each-round' }
        ),
        {
          onAgentTry: async (name, opts) => {
            events.push({
              effort: opts.model?.options?.find((o) => o.id === 'thought_level')?.value,
              kind: 'try',
              name,
            });
            if (name === 'plan-1') {
              return {
                outcome: 'done',
                value: {
                  done: false,
                  plan: 'Fix check.mjs read/write locks and land via land.mjs.',
                  summary: 'Slice 1: read/write dist locks',
                },
              };
            }
            if (name === 'plan-2') {
              return {
                outcome: 'done',
                value: {
                  done: true,
                  plan: '',
                  summary: 'All remaining checks plateaued.',
                },
              };
            }
            return {
              outcome: 'done',
              value: { done: true, findings: [], summary: 'Verified saturated.' },
            };
          },
          onAgent: async (name, opts) => {
            events.push({
              brief: opts.brief,
              effort: opts.model?.options?.find((o) => o.id === 'thought_level')?.value,
              kind: 'agent',
              name,
            });
            return { thread: { threadId: 'workflow:high-worker' }, value: 'landed' };
          },
        }
      );

      assert.equal(result.status, 'goal_met');
      assert.equal(result.iterations, 2);
      assert.equal(result.challenges, 1);
      assert.deepEqual(
        events.map((e) => `${e.name}:${e.effort}`),
        ['plan-1:xhigh', 'worker-1:high', 'plan-2:xhigh', 'challenge-1:xhigh']
      );
      assert.match(events[1].brief, /Fix check\.mjs read\/write locks/);
      assert.equal(existsSync(join(runDir, 'plan-1.json')), true);
      assert.equal(existsSync(join(runDir, 'plan-2.json')), true);
    } finally {
      if (prevT3Home === undefined) delete process.env.T3CODE_HOME;
      else process.env.T3CODE_HOME = prevT3Home;
      rmSync(root, { force: true, recursive: true });
    }
  });

  it('resumes the high worker when a turn exits with uncommitted worktree edits instead of calling plan-2 early', async () => {
    const { root, t3Home } = makeTempEnv();
    const repo = join(root, 'repo');
    const runDir = join(root, 'run-dir');
    mkdirSync(repo, { recursive: true });
    const prevT3Home = process.env.T3CODE_HOME;
    process.env.T3CODE_HOME = t3Home;

    try {
      execFileSync('git', ['init', '-b', 'main'], { cwd: repo, stdio: 'ignore' });
      execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo, stdio: 'ignore' });
      execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repo, stdio: 'ignore' });
      writeFileSync(join(repo, 'README.md'), 'init\n');
      execFileSync('git', ['add', 'README.md'], { cwd: repo, stdio: 'ignore' });
      execFileSync('git', ['commit', '-m', 'init'], { cwd: repo, stdio: 'ignore' });

      const calls = [];
      const result = await runWorkflowGenerator(
        loopWorkflow(
          {
            baseRef: 'main',
            branch: 'loop/dirty-resume',
            goal: 'Land clean slices',
            maxChallenges: 0,
            maxIterations: 4,
            planEachRound: true,
            project: repo,
            runDir,
            slug: 'dirty-resume',
            worktreePath: repo,
          },
          { id: 'run-dirty-resume' }
        ),
        {
          onAgentTry: async (name) => {
            calls.push(name);
            if (name === 'plan-1') {
              return { outcome: 'done', value: { done: false, plan: 'Edit README', summary: 'Slice 1' } };
            }
            return { outcome: 'done', value: { done: true, plan: '', summary: 'Done' } };
          },
          onAgent: async (name) => {
            calls.push(name);
            if (name === 'worker-1') {
              // Simulate early exit while waiting on a background test (tree still dirty).
              writeFileSync(join(repo, 'README.md'), 'edited\n');
            } else if (name === 'worker-1-resume-1') {
              // Worker finishes verifying and commits cleanly.
              execFileSync('git', ['add', 'README.md'], { cwd: repo, stdio: 'ignore' });
              execFileSync('git', ['commit', '-m', 'slice 1'], { cwd: repo, stdio: 'ignore' });
            }
            return { thread: { threadId: 'workflow:dirty-worker' }, value: 'ok' };
          },
        }
      );

      assert.equal(result.status, 'goal_met');
      assert.deepEqual(calls, ['plan-1', 'worker-1', 'worker-1-resume-1', 'plan-2']);
    } finally {
      if (prevT3Home === undefined) delete process.env.T3CODE_HOME;
      else process.env.T3CODE_HOME = prevT3Home;
      rmSync(root, { force: true, recursive: true });
    }
  });
});
