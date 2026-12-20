import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  applyDoorGateToVerdict,
  checkAntiBloatGate,
  computeProdLocDelta,
  enforceDoorPolicy,
  extractVisionDigest,
  formatLaunchProposal,
  inferPandoraMode,
  isProductionCodePath,
  isTerminalThreadStatus,
  resolveDoorPolicy,
  summarizeScoreImpact,
} from './policy.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const POLICY_SCRIPT = resolve(HERE, 'policy.mjs');

describe('pandora policy and T3 workflow', () => {
  it('allows publicApiBreak, dependencySwap, and dataOrSchemaMigration by default in pre-launch preset', () => {
    const doors = resolveDoorPolicy({ preset: 'pre-launch' });

    assert.equal(doors.publicApiBreak, 'allow');
    assert.equal(doors.dependencySwap, 'allow');
    assert.equal(doors.dataOrSchemaMigration, 'allow');
    assert.equal(doors.dropFeature, 'ask');
    assert.equal(doors.productTaste, 'ask');
    assert.equal(doors.externalReleaseOrBilling, 'deny');
  });

  it('locks down external doors in post-launch and yolo-internal presets', () => {
    const post = resolveDoorPolicy({ preset: 'post-launch' });
    const internal = resolveDoorPolicy({ preset: 'yolo-internal' });

    assert.equal(post.publicApiBreak, 'ask');
    assert.equal(post.dependencySwap, 'ask');
    assert.equal(internal.publicApiBreak, 'deny');
    assert.equal(internal.dropFeature, 'deny');
    assert.equal(internal.dependencySwap, 'allow');
  });

  it('applies policy JSON file and CLI allow/ask/deny overrides while keeping billing/releases denied', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pandora-policy-'));
    const file = join(dir, 'policy.json');

    try {
      writeFileSync(
        file,
        JSON.stringify({
          doors: {
            dropFeature: 'allow',
            externalReleaseOrBilling: 'allow',
            productTaste: 'deny',
          },
        })
      );

      const doors = resolveDoorPolicy({
        allow: ['productTaste,externalReleaseOrBilling'],
        ask: ['dependencySwap'],
        policyFile: file,
        preset: 'post-launch',
      });

      assert.equal(doors.dropFeature, 'allow');
      assert.equal(doors.productTaste, 'allow');
      assert.equal(doors.dependencySwap, 'ask');
      assert.equal(doors.externalReleaseOrBilling, 'deny');
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });

  it('enforces door boundaries and logs score-backed Cut Inbox cards via policy.mjs CLI', () => {
    const preLaunch = resolveDoorPolicy({ preset: 'pre-launch' });

    assert.deepEqual(
      enforceDoorPolicy(preLaunch, ['internalOnly', 'publicApiBreak']),
      {
        allowed: true,
        blockedByDeny: [],
        crossedExternalDoors: ['publicApiBreak'],
        needsHumanAsk: [],
      }
    );

    const gatedDeny = applyDoorGateToVerdict(preLaunch, {
      action: 'execute',
      chosenCutTitle: 'Flip Stripe',
      crossedDoors: ['externalReleaseOrBilling'],
      founderMessage: 'Do it',
      reasoning: 'test',
    });
    assert.equal(gatedDeny.verdict.action, 'reject_dig_deeper');
    assert.deepEqual(gatedDeny.blockedByDeny, ['externalReleaseOrBilling']);

    const gatedEscalatedDeny = applyDoorGateToVerdict(preLaunch, {
      action: 'escalate_human',
      chosenCutTitle: 'Publish npm release',
      crossedDoors: ['externalReleaseOrBilling'],
      founderMessage: 'Publish',
      reasoning: 'test',
    });
    assert.equal(gatedEscalatedDeny.verdict.action, 'reject_dig_deeper');
    assert.deepEqual(gatedEscalatedDeny.blockedByDeny, ['externalReleaseOrBilling']);

    const gatedRevertDeny = applyDoorGateToVerdict(preLaunch, {
      action: 'revert_and_rethink',
      chosenCutTitle: 'Revert billing',
      crossedDoors: ['externalReleaseOrBilling'],
      founderMessage: 'Revert',
      reasoning: 'test',
    });
    assert.equal(gatedRevertDeny.verdict.action, 'reject_dig_deeper');
    assert.deepEqual(gatedRevertDeny.blockedByDeny, ['externalReleaseOrBilling']);

    // A Founder that already rejected a denied cut must not abort the run.
    const alreadyRejectedDeny = applyDoorGateToVerdict(preLaunch, {
      action: 'reject_dig_deeper',
      chosenCutTitle: null,
      crossedDoors: ['externalReleaseOrBilling'],
      founderMessage: 'Drop billing cut',
      reasoning: 'test',
    });
    assert.equal(alreadyRejectedDeny.verdict.action, 'reject_dig_deeper');
    assert.deepEqual(alreadyRejectedDeny.blockedByDeny, []);

    // One-shot --approve-door lifts `ask` but never overrides explicit `deny`.
    const yoloWithApprove = resolveDoorPolicy({
      approvedOnce: ['productTaste'],
      preset: 'yolo-internal',
    });
    assert.equal(yoloWithApprove.productTaste, 'deny');
    const preLaunchWithApprove = resolveDoorPolicy({
      approvedOnce: ['productTaste'],
      preset: 'pre-launch',
    });
    assert.equal(preLaunchWithApprove.productTaste, 'allow');

    const dir = mkdtempSync(join(tmpdir(), 'pandora-cli-'));
    const verdictFile = join(dir, 'verdict.json');
    try {
      writeFileSync(
        verdictFile,
        JSON.stringify({
          verdict: {
            action: 'execute',
            chosenCutTitle: 'Drop comments',
            crossedDoors: ['dropFeature'],
            founderMessage: 'Drop comments',
            humanDecisionSummary: null,
            reasoning: 'Removes feature',
          },
        })
      );
      const res = spawnSync(
        'node',
        [
          POLICY_SCRIPT,
          'enforce',
          '--preset',
          'pre-launch',
          '--verdict-file',
          verdictFile,
        ],
        { encoding: 'utf-8' }
      );
      assert.equal(res.status, 2);
      const parsed = JSON.parse(res.stdout);
      assert.equal(parsed.verdict.action, 'escalate_human');
      assert.deepEqual(parsed.needsHumanAsk, ['dropFeature']);

      const inboxFile = join(dir, 'cuts-inbox.md');
      const logRes = spawnSync(
        'node',
        [
          POLICY_SCRIPT,
          'log-cut',
          '--inbox',
          inboxFile,
          '--round',
          '1',
          '--title',
          'Flat identity index',
          '--commit',
          'abc1234567890',
          '--doors',
          'publicApiBreak,dataOrSchemaMigration',
          '--summary',
          'Replaced radix trie with flat index',
          '--impact',
          '#1 best 32->44/88',
          '--level',
          '2',
          '--audit',
          'clean',
        ],
        { encoding: 'utf-8' }
      );
      assert.equal(logRes.status, 0);
      const inboxContent = readFileSync(inboxFile, 'utf-8');
      assert.match(inboxContent, /\[2\/5\] Round 1: Flat identity index/);
      assert.match(inboxContent, /`abc1234567`/);
      assert.doesNotMatch(inboxContent, /diffshub\.com/);
      assert.doesNotMatch(inboxContent, /git revert/);

      const scoreFile = join(dir, 'score-r2.log');
      writeFileSync(
        scoreFile,
        '=== SCOREBOARD ===\nArtifacts: /tmp/foo\nTotals: #1 best=42/88, #1 plate-ui=31/88, >2x core=12\n'
      );
      const scoreLogRes = spawnSync(
        'node',
        [
          POLICY_SCRIPT,
          'log-cut',
          '--inbox',
          inboxFile,
          '--round',
          '2',
          '--title',
          'Imperative EditableDOMRoot',
          '--commit',
          '8909e8faf0',
          '--score-file',
          scoreFile,
          '--audit',
          'fixed',
        ],
        { encoding: 'utf-8' }
      );
      assert.equal(scoreLogRes.status, 0);
      const updatedInbox = readFileSync(inboxFile, 'utf-8');
      assert.match(
        updatedInbox,
        /\*\*Impact:\*\* Totals: #1 best=42\/88, #1 plate-ui=31\/88, >2x core=12/
      );
      assert.doesNotMatch(updatedInbox, /\(pending measurement\)/);

      assert.equal(
        summarizeScoreImpact(
          '{"bound":"gate","checks":1119,"counts":{"myers":160},"seconds":1.6}'
        ),
        'bound=gate, checks=1119, seconds=1.6'
      );
      assert.equal(
        summarizeScoreImpact('{"dbHistoryLoc":195,"totalGlueLoc":286}'),
        'dbHistoryLoc=195, totalGlueLoc=286'
      );
      assert.equal(summarizeScoreImpact('(no score command configured)'), '');
      assert.equal(isTerminalThreadStatus('running'), false);
      assert.equal(isTerminalThreadStatus('preparing'), false);
      assert.equal(isTerminalThreadStatus('completed'), true);
      assert.equal(isTerminalThreadStatus('failed'), true);

      // Invoking policy.mjs through a symlink (e.g. ~/.agents/skills/pandora/scripts/policy.mjs) must still execute CLI.
      const symlinkPath = join(dir, 'policy-link.mjs');
      symlinkSync(POLICY_SCRIPT, symlinkPath);
      const symlinkRes = spawnSync(
        process.execPath,
        [symlinkPath, 'resolve', '--preset', 'pre-launch'],
        { encoding: 'utf-8' }
      );
      assert.equal(symlinkRes.status, 0, symlinkRes.stderr);
      assert.equal(JSON.parse(symlinkRes.stdout).doors.publicApiBreak, 'allow');
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });

  it('keeps the T3 workflow definition valid, async, full-access, and effect-global', () => {
    const workflowsDir = resolve(HERE, '..', 'workflows');
    const helperDir = resolve(workflowsDir, 'pandora');
    const wfFiles = [
      resolve(workflowsDir, 'pandora.ts'),
      ...readdirSync(helperDir)
        .filter((name) => name.endsWith('.ts'))
        .sort()
        .map((name) => resolve(helperDir, name)),
    ];
    assert.ok(wfFiles.length > 1, 'expected modular workflow files under workflows/pandora/');

    const fileSources = wfFiles.map((filePath) => ({
      filePath,
      source: readFileSync(filePath, 'utf-8'),
    }));

    for (const { filePath, source } of fileSources) {
      assert.doesNotMatch(source, /from ['"]effect/, filePath);
      assert.doesNotMatch(source, /auto-accept-edits|approval-required/, filePath);
      assert.doesNotMatch(source, /\b(execFileSync|spawnSync|execSync)\b/, filePath);
      assert.doesNotMatch(source, /~10-20 files max/, filePath);
      assert.doesNotMatch(source, /truncateTail\(args\.visionDigest/, filePath);
      assert.doesNotMatch(source, /\badversarial\b/i, filePath);
      assert.doesNotMatch(source, /plitejs|platejs|pnpm check/, filePath);
    }

    const wfSource = fileSources.map((entry) => entry.source).join('\n');
    assert.match(wfSource, /version:\s*1/);
    assert.match(wfSource, /version:\s*2/);
    assert.match(wfSource, /version:\s*3/);
    assert.match(wfSource, /version:\s*4/);
    assert.match(wfSource, /version:\s*5/);
    assert.match(wfSource, /version:\s*6/);
    assert.match(wfSource, /version:\s*7/);
    assert.match(wfSource, /version:\s*8/);
    assert.match(wfSource, /version:\s*9/);
    assert.match(wfSource, /version:\s*10/);
    assert.match(wfSource, /'land-blocked':\s*'Pandora blocked milestone landing'/);
    assert.match(wfSource, /findInProgressGitOp/);
    assert.match(wfSource, /waitForPendingLandAndCheck/);
    assert.match(wfSource, /readStopAfterRound/);
    assert.match(wfSource, /stop-after-round/);
    assert.match(wfSource, /v10SustainedPlateau/);
    assert.match(wfSource, /makePandoraV7Body/);
    assert.match(wfSource, /runMilestoneQualityGate/);
    assert.match(wfSource, /fastScoreCmd/);
    assert.match(wfSource, /checkpointLand/);
    assert.match(wfSource, /'stall-pivot':\s*'Pandora sustained-plateau pivot'/);
    assert.match(wfSource, /ANTI-REVERT LAW/);
    assert.match(wfSource, /Macro-architecture audit/);
    assert.match(wfSource, /'launch-proposal':\s*'Pandora launch proposal'/);
    assert.match(wfSource, /'taste-batch':\s*'Pandora batched taste & scope calls'/);
    assert.match(wfSource, /notify-launch-proposal/);
    assert.match(wfSource, /format-launch-proposal/);
    assert.match(wfSource, /buildConvergeScoutPrompt/);
    assert.match(wfSource, /buildBlindChallengerPrompt/);
    assert.match(wfSource, /runBlindChallenger/);
    assert.match(wfSource, /handleTasteBatchOnConverge/);
    assert.match(wfSource, /ANTI-BLOAT RATCHET ACTIVE/);
    assert.match(wfSource, /'infer-mode'/);
    assert.match(wfSource, /'loc-delta'/);
    assert.match(wfSource, /'vision-digest'/);
    assert.match(wfSource, /'format-proposal'/);
    assert.match(wfSource, /diminishing_returns/);
    assert.match(wfSource, /DEFAULT_CHALLENGER_MODEL/);
    assert.match(wfSource, /FALLBACK_CHALLENGER_MODEL/);
    assert.match(wfSource, /challenger_unavailable/);
    assert.match(wfSource, /truncateHead\(args\.visionDigest/);
    assert.match(wfSource, /attachPhase "\$\{attachPhase\}" requires builderThreadId/);
    assert.match(wfSource, /'status', '--porcelain'/);
    assert.match(wfSource, /'worktree', 'remove', target\.worktreePath/);
    assert.match(wfSource, /'branch', '-d', target\.branch/);
    assert.match(wfSource, /'show', '--numstat', '-z', '--format=', sha/);
    assert.match(wfSource, /'--approve-door', 'productTaste'/);
    assert.match(wfSource, /\(\?:\$\{key\}\)/);
    assert.match(wfSource, /productTasteDenied/);
    assert.match(wfSource, /tasteRolloverBumps < 1/);
    assert.match(wfSource, /isV6 \? `worker-meta-r\$\{round\}` : 'worker-meta'/);
    assert.match(wfSource, /ANTI-BLOAT PRE-LAND REQUIREMENT/);
    assert.match(wfSource, /scoutModel = payload\.scoutModel \?\? DEFAULT_XHIGH_MODEL/);
    assert.match(wfSource, /scout-r\$\{round\}/);
    assert.match(wfSource, /3-slot Exploration Portfolio/);
    assert.match(wfSource, /NEVER ban a whole repo/);
    assert.match(wfSource, /External Priors Mined/);
    assert.match(wfSource, /PLATEAU PARADIGM-SHIFT RULE/);
    assert.match(wfSource, /notify-door-r/);
    assert.match(wfSource, /🟠 \$\{settledTitle\}/);
    assert.match(wfSource, /Owner refinement \(must follow\)/);
    assert.match(wfSource, /closeout-clip-and-notify/);
    assert.match(wfSource, /finalize-title/);
    assert.match(wfSource, /checkLanded/);
    assert.match(wfSource, /merge-base', '--is-ancestor'/);
    assert.match(wfSource, /within\(\s*'pandora-score',\s*\{\s*limit:\s*1\s*\}/);
    assert.match(wfSource, /builderThreadId/);
    assert.match(wfSource, /scoreCmd/);
    assert.match(wfSource, /reasoningEffort:\s*"high"/);
    assert.doesNotMatch(wfSource, /reasoningEffort:\s*['"]xhigh['"]/);
    assert.match(wfSource, /resolveDefaultBaseRef/);
    assert.match(wfSource, /roundAuditVerdict = 'fixed'/);
    assert.match(wfSource, /round-summary-r/);
    assert.match(wfSource, /You do NOT own the risk of suggesting these/);
    assert.match(wfSource, /runtimeMode:\s*'full-access'/);
    assert.match(wfSource, /quiet:\s*'30 minutes'/);
    assert.match(wfSource, /'resolve'/);
    assert.match(wfSource, /'enforce'/);
    assert.match(wfSource, /'--verdict-file'/);
    assert.match(wfSource, /'log-cut'/);
    assert.match(wfSource, /'--score-file'/);
    assert.match(wfSource, /const execCommitMsg = diff\.commitMsg/);
    assert.match(wfSource, /no arbitrary file-count cap/);
  });

  it('dynamically imports workflows/pandora.ts under Node and registers versions 1..10 cleanly', async () => {
    const globalKeys = ['T3', 'Effect', 'Schema', 'Option', 'Duration', 'Schedule'];
    const previous = new Map(globalKeys.map((k) => [k, globalThis[k]]));
    const registered = [];

    const stubSchema = {
      Array: (item) => ({ kind: 'Array', item }),
      Boolean: { kind: 'Boolean' },
      Literals: (values) => ({ kind: 'Literals', values }),
      NullOr: (item) => ({ kind: 'NullOr', item }),
      Number: { kind: 'Number' },
      optional: (item) => ({ kind: 'optional', item }),
      String: { kind: 'String' },
      Struct: (fields) => ({ kind: 'Struct', fields }),
      Union: (items) => ({ kind: 'Union', items }),
      Void: { kind: 'Void' },
    };
    const stubAgent = Object.assign(() => ({}), { try: () => ({}) });
    const stubT3 = {
      agent: stubAgent,
      ask: () => ({}),
      step: () => ({}),
      stop: () => ({}),
      tags: () => ({}),
      title: () => ({}),
      within: () => ({}),
      workflow: (name, opts, body) => {
        const entry = { body, name, opts, version: opts.version };
        registered.push(entry);
        return entry;
      },
    };
    const stubEffect = {
      fn: (genFn) => genFn,
      gen: (genFn) => genFn,
      sync: (fn) => fn,
      tryPromise: (fn) => fn,
      void: undefined,
    };
    const stubOption = {
      isNone: (v) => v == null,
      isSome: (v) => v != null,
    };

    try {
      globalThis.T3 = stubT3;
      globalThis.Effect = stubEffect;
      globalThis.Schema = stubSchema;
      globalThis.Option = stubOption;
      globalThis.Duration = {};
      globalThis.Schedule = {};

      const wfUrl = `${pathToFileURL(resolve(HERE, '..', 'workflows', 'pandora.ts')).href}?test=${Date.now()}`;
      const mod = await import(wfUrl);

      assert.deepEqual(
        registered.map((r) => r.version),
        [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
      );
      for (const entry of registered) {
        assert.equal(entry.name, 'pandora');
        assert.equal(typeof entry.body, 'function');
      }
      assert.equal(mod.default?.version, 10);
    } finally {
      for (const [k, v] of previous.entries()) {
        if (v === undefined) delete globalThis[k];
        else globalThis[k] = v;
      }
    }
  });

  it('auto-picks metric vs converge mode from goal, peers, consumers, and scoreCmd', () => {
    assert.equal(
      inferPandoraMode({
        goal: 'Reach #1 React editor latency across 88 lanes',
        scoreCmd: 'node measure.mjs',
      }).mode,
      'metric'
    );
    assert.equal(
      inferPandoraMode({
        goal: 'Become the #1 React editor',
        peers: ['prosemirror', 'lexical'],
        scoreCmd: 'node measure.mjs',
      }).mode,
      'metric'
    );
    assert.equal(
      inferPandoraMode({
        goal: 'Make Plate the fastest React editor, beating Lexical and Tiptap',
        peers: ['lexical', 'tiptap'],
        scoreCmd: 'node measure.mjs',
      }).mode,
      'metric'
    );
    assert.equal(
      inferPandoraMode({
        goal: 'Beat Lexical and Tiptap typing speed',
        scoreCmd: 'node measure.mjs',
      }).mode,
      'metric'
    );
    assert.equal(
      inferPandoraMode({
        goal: 'Improve performance by 50%',
        peers: ['lexical'],
        scoreCmd: 'node measure.mjs',
      }).mode,
      'metric'
    );
    assert.equal(
      inferPandoraMode({
        goal: 'Best-in-class global history matching Notion across Plite, Space, and Paper',
      }).mode,
      'converge'
    );
    assert.equal(
      inferPandoraMode({
        consumers: ['private-apps/space', 'private-apps/paper'],
        goal: 'Match Notion history parity, track latency as a secondary metric',
        peers: ['Notion', 'Google Docs'],
        scoreCmd: 'node measure-glue.mjs',
      }).mode,
      'converge'
    );
    assert.equal(
      inferPandoraMode({
        goal: 'Notion parity across Space and Paper without growing bundle size',
        peers: ['Notion'],
        scoreCmd: 'node measure-glue.mjs',
      }).mode,
      'converge'
    );
    assert.equal(
      inferPandoraMode({
        goal: 'GoodNotes parity on ink reflow under 16ms',
        peers: ['GoodNotes'],
        scoreCmd: 'node measure-ink.mjs',
      }).mode,
      'converge'
    );
    assert.equal(
      inferPandoraMode({
        goal: 'Achieve Notion parity for tables and keep typing latency under 16ms',
        peers: ['Notion'],
        scoreCmd: 'node measure-tables.mjs',
      }).mode,
      'converge'
    );
    assert.equal(
      inferPandoraMode({
        goal: 'Redesign the undo history memory model to match Google Docs',
        peers: ['Google Docs'],
        scoreCmd: 'node measure-history.mjs',
      }).mode,
      'converge'
    );
    assert.equal(
      inferPandoraMode({
        goal: 'Cover all Notion global history flows without glue',
        scoreCmd: 'node measure-glue.mjs',
      }).mode,
      'converge'
    );
    assert.equal(
      inferPandoraMode({
        goal: 'Best-in-class global history',
        mode: 'metric',
      }).mode,
      'metric'
    );
    assert.equal(
      inferPandoraMode({
        goal: 'Cut bundle gzip size by 50%',
        mode: 'converge',
        scoreCmd: 'node bundle.mjs',
      }).mode,
      'converge'
    );
  });

  it('tracks production LOC deltas, filters tests/docs, handles -z renames, and triggers anti-bloat gate only on grown files', () => {
    assert.equal(isProductionCodePath('packages/plitejs/src/history/index.ts'), true);
    assert.equal(isProductionCodePath('apps/www/src/app/(app)/docs/page.tsx'), true);
    assert.equal(isProductionCodePath('packages/plitejs/src/history/index.spec.ts'), false);
    assert.equal(isProductionCodePath('packages/plitejs/test/history.ts'), false);
    assert.equal(isProductionCodePath('content/docs/history.mdx'), false);
    assert.equal(isProductionCodePath('docs/vision/plite.md'), false);
    assert.equal(isProductionCodePath('apps/www/surface-budget-baseline.json'), false);
    assert.equal(isProductionCodePath('apps/www/src/registry/changelog/2026-12-08.json'), false);
    assert.equal(isProductionCodePath('bun.lock'), false);
    assert.equal(isProductionCodePath('package.json'), false);

    const dir = mkdtempSync(join(tmpdir(), 'pandora-loc-'));
    try {
      const grownBig = join(dir, 'packages-a.ts');
      writeFileSync(grownBig, `${'const x = 1;\n'.repeat(920)}`);
      const shrunkBig = join(dir, 'packages-shrunk.ts');
      writeFileSync(shrunkBig, `${'const s = 1;\n'.repeat(920)}`);
      const exact899 = join(dir, 'packages-899.ts');
      writeFileSync(exact899, `${'const e = 1;\n'.repeat(899)}`);
      const smallFile = join(dir, 'packages-b.ts');
      writeFileSync(smallFile, 'export const y = 2;\n');

      const zNumstat = [
        '120\t20\tpackages-a.ts',
        '10\t40\tpackages-shrunk.ts',
        '5\t0\tpackages-899.ts',
        '10\t40\tpackages-b.ts',
        '500\t0\tpackages-a.spec.ts',
        '300\t10\tdocs/guide.md',
        '-\t-\tassets/logo.png',
        '25\t5\t\0docs/old.md\0packages-b.ts',
      ].join('\0');

      const delta = computeProdLocDelta(zNumstat, { ceiling: 900, cwd: dir });
      assert.equal(delta.added, 120 + 10 + 5 + 10 + 25);
      assert.equal(delta.deleted, 20 + 40 + 0 + 40);
      assert.equal(delta.net, 70);
      assert.equal(delta.prodFiles, 4);
      // Only packages-a.ts grew and sits >= 900 lines; shrunkBig shrank (-30), exact899 has 899 lines!
      assert.deepEqual(delta.filesNearCeiling, [{ lines: 920, path: 'packages-a.ts' }]);

      assert.equal(
        checkAntiBloatGate({ cumulativeNetProdLoc: 1400, maxNetProdLoc: 1500 }).triggered,
        false
      );
      assert.equal(
        checkAntiBloatGate({ cumulativeNetProdLoc: 1600, maxNetProdLoc: 1500 }).triggered,
        false
      );
      assert.equal(
        checkAntiBloatGate({
          cumulativeNetProdLoc: 100,
          filesNearCeiling: [
            { lines: 950, path: 'a.ts' },
            { lines: 960, path: 'b.ts' },
            { lines: 990, path: 'c.ts' },
          ],
          maxNetProdLoc: 1500,
        }).triggered,
        false
      );

      writeFileSync(
        join(dir, 'VISION.md'),
        `# Vision\n\n${'Redesign from first principles. '.repeat(200)}\n`
      );
      const vision = extractVisionDigest(dir);
      assert.match(vision.source ?? '', /VISION\.md$/);
      assert.ok(vision.digest.length <= 2000, `digest too long: ${vision.digest.length}`);
      assert.match(vision.digest, /Redesign from first principles, then KISS/);
      assert.match(vision.digest, /Zero speculative core\/substrate bloat/);
      assert.throws(
        () => extractVisionDigest(dir, 'MISSING_VISION.md'),
        /Explicit visionFile not found/
      );

      const proposal = formatLaunchProposal({
        consumers: ['private-apps/space', 'private-apps/paper'],
        goal: 'Best-in-class global history without speculative plitejs bloat',
        maxNetProdLoc: 1500,
        maxRounds: 4,
        modeReason: 'peers/consumers configured',
        outOfScope: ['Reload persistence'],
        peers: ['Notion', 'Google Docs'],
        policyTable: '- publicApiBreak: allow\n- productTaste: ask',
        preset: 'pre-launch',
        resolvedMode: 'converge',
        slug: 'global-history',
        visionSource: join(dir, 'VISION.md'),
      });
      assert.match(proposal, /\*\*Pandora v7 Launch Proposal\*\*/);
      assert.match(proposal, /Auto-picked mode:\*\* `converge`/);
      assert.match(proposal, /Persistent branch/);
      assert.match(proposal, /Peers:\*\* Notion, Google Docs/);
      assert.match(proposal, /Consumers:\*\* private-apps\/space, private-apps\/paper/);
      assert.match(proposal, /Out of scope \/ blocked/);
      assert.match(proposal, /Blind Challenger/);

      // Exercise v6 CLI subcommands end-to-end, including explicit --mode auto overriding input file.
      const modeInput = join(dir, 'mode.json');
      writeFileSync(
        modeInput,
        JSON.stringify({
          consumers: ['Space'],
          goal: 'Cover all Notion history flows',
          mode: 'metric',
          peers: ['Notion'],
        })
      );
      const inferRes = spawnSync(
        'node',
        [POLICY_SCRIPT, 'infer-mode', '--mode', 'auto', '--input-file', modeInput],
        { encoding: 'utf-8' }
      );
      assert.equal(inferRes.status, 0);
      assert.equal(JSON.parse(inferRes.stdout).mode, 'converge');

      const numstatFile = join(dir, 'diff.numstat');
      writeFileSync(numstatFile, zNumstat);
      const locRes = spawnSync(
        'node',
        [POLICY_SCRIPT, 'loc-delta', '--numstat-file', numstatFile, '--cwd', dir],
        { encoding: 'utf-8' }
      );
      assert.equal(locRes.status, 0);
      assert.equal(JSON.parse(locRes.stdout).net, 70);

      const visionRes = spawnSync(
        'node',
        [POLICY_SCRIPT, 'vision-digest', '--project', dir],
        { encoding: 'utf-8' }
      );
      assert.equal(visionRes.status, 0);
      assert.match(JSON.parse(visionRes.stdout).digest, /VISION\.md/);

      const proposalInput = join(dir, 'proposal.json');
      writeFileSync(
        proposalInput,
        JSON.stringify({
          goal: 'Best global history',
          modeReason: 'no scoreCmd',
          resolvedMode: 'converge',
          slug: 'global-history',
        })
      );
      const propRes = spawnSync(
        'node',
        [POLICY_SCRIPT, 'format-proposal', '--input-file', proposalInput],
        { encoding: 'utf-8' }
      );
      assert.equal(propRes.status, 0);
      assert.match(JSON.parse(propRes.stdout).proposal, /Pandora v7 Launch Proposal/);
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });

  it('rejects mid-rebase, dirty, and detached-HEAD false landings, avoids stale baseSha patch blowups, and parses stop-after-round', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pandora-git-guard-'));
    try {
      const runtimeUrl = `${pathToFileURL(resolve(HERE, '..', 'workflows', 'pandora', 'runtime.ts')).href}?test=${Date.now()}`;
      const mod = await import(runtimeUrl);

      const runGitSync = (cwd, args) => {
        const r = spawnSync('git', args, { cwd, encoding: 'utf-8' });
        assert.equal(r.status, 0, `git ${args.join(' ')} failed: ${r.stderr}`);
        return r.stdout.trim();
      };

      const bareDir = join(dir, 'origin.git');
      const repoDir = join(dir, 'work');
      runGitSync(dir, ['init', '--bare', bareDir]);
      runGitSync(dir, ['clone', bareDir, repoDir]);
      runGitSync(repoDir, ['config', 'user.email', 'test@example.com']);
      runGitSync(repoDir, ['config', 'user.name', 'Test']);
      runGitSync(repoDir, ['checkout', '-b', 'main']);

      writeFileSync(join(repoDir, 'file.txt'), 'line1\n');
      runGitSync(repoDir, ['add', 'file.txt']);
      runGitSync(repoDir, ['commit', '-m', 'init']);
      const baseSha = runGitSync(repoDir, ['rev-parse', 'HEAD']);
      runGitSync(repoDir, ['push', '-u', 'origin', 'main']);

      runGitSync(repoDir, ['checkout', '-b', 'pandora/test-run']);
      writeFileSync(join(repoDir, 'file.txt'), 'feature-change\n');
      runGitSync(repoDir, ['add', 'file.txt']);
      runGitSync(repoDir, ['commit', '-m', 'feat: branch cut']);
      const featureSha = runGitSync(repoDir, ['rev-parse', 'HEAD']);

      runGitSync(repoDir, ['checkout', 'main']);
      writeFileSync(join(repoDir, 'file.txt'), 'main-conflict\n');
      runGitSync(repoDir, ['add', 'file.txt']);
      runGitSync(repoDir, ['commit', '-m', 'feat: unrelated main commit']);
      const mainHead = runGitSync(repoDir, ['rev-parse', 'HEAD']);
      runGitSync(repoDir, ['push', 'origin', 'main']);

      // 1. Paused rebase: detached HEAD equals origin/main, but rebase-merge is active.
      runGitSync(repoDir, ['checkout', 'pandora/test-run']);
      const rebaseConflict = spawnSync('git', ['rebase', 'origin/main'], {
        cwd: repoDir,
        encoding: 'utf-8',
      });
      assert.notEqual(rebaseConflict.status, 0);
      const midRebaseHead = runGitSync(repoDir, ['rev-parse', 'HEAD']);
      assert.equal(midRebaseHead, mainHead);
      assert.equal(
        await mod.checkLanded({
          cwd: repoDir,
          prevSha: '',
          headSha: midRebaseHead,
          baseRef: 'origin/main',
          requireRemoteLanding: true,
          branchName: 'pandora/test-run',
        }),
        false
      );
      const blockers = await mod.describeLandingBlockers(repoDir, 'pandora/test-run');
      assert.equal(blockers.inProgressOp, 'rebase-merge');
      assert.equal(blockers.detachedHead, true);
      assert.ok(blockers.dirtyTrackedCount > 0);

      // Abort rebase, detach HEAD on origin/main cleanly while branch tip still has unlanded commits.
      runGitSync(repoDir, ['rebase', '--abort']);
      runGitSync(repoDir, ['checkout', '--detach', 'origin/main']);
      assert.equal(
        await mod.checkLanded({
          cwd: repoDir,
          prevSha: '',
          headSha: mainHead,
          baseRef: 'origin/main',
          requireRemoteLanding: true,
          branchName: 'pandora/test-run',
        }),
        false
      );

      // 2. Cleanly rebase branch onto origin/main; verify resolveMilestoneDiffRange picks mergeBase
      //    instead of stale baseSha (preventing 16 MB unrelated-history patches).
      runGitSync(repoDir, ['checkout', 'pandora/test-run']);
      runGitSync(repoDir, ['reset', '--hard', 'origin/main']);
      writeFileSync(join(repoDir, 'feature.txt'), 'clean-feature\n');
      runGitSync(repoDir, ['add', 'feature.txt']);
      runGitSync(repoDir, ['commit', '-m', 'feat: clean branch commit']);
      const rebasedHead = runGitSync(repoDir, ['rev-parse', 'HEAD']);
      const range = await mod.resolveMilestoneDiffRange(
        repoDir,
        baseSha,
        rebasedHead,
        'origin/main'
      );
      assert.equal(range, `${mainHead}..${rebasedHead}`);
      assert.notEqual(featureSha, rebasedHead);

      // 3. Push branch commit to origin/main, then dirty a tracked file -> must reject while dirty,
      //    and pass once clean.
      runGitSync(repoDir, ['push', 'origin', 'HEAD:refs/heads/main']);
      writeFileSync(join(repoDir, 'feature.txt'), 'uncommitted-repair\n');
      assert.equal(
        await mod.checkLanded({
          cwd: repoDir,
          prevSha: '',
          headSha: rebasedHead,
          baseRef: 'origin/main',
          requireRemoteLanding: true,
          branchName: 'pandora/test-run',
        }),
        false
      );
      runGitSync(repoDir, ['checkout', '--', 'feature.txt']);
      const waited = await mod.waitForPendingLandAndCheck({
        cwd: repoDir,
        baseRef: 'origin/main',
        branchName: 'pandora/test-run',
        requireRemoteLanding: true,
        maxWaitMs: 2000,
        pollMs: 100,
      });
      assert.equal(waited.landed, true);
      assert.equal(waited.headSha, rebasedHead);

      // 4. stop-after-round parsing
      assert.deepEqual(mod.readStopAfterRound(dir), { stop: false, targetRound: null });
      writeFileSync(join(dir, 'stop-after-round'), '29\n');
      assert.deepEqual(mod.readStopAfterRound(dir), { stop: true, targetRound: 29 });
      writeFileSync(join(dir, 'stop-after-round'), 'now\n');
      assert.deepEqual(mod.readStopAfterRound(dir), { stop: true, targetRound: null });
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });
});
