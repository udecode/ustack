import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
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
const runPolicy = (args) => spawnSync('node', [POLICY_SCRIPT, ...args], { encoding: 'utf-8' });

describe('pandora policy and T3 workflow', () => {
  it('resolves pre-launch, post-launch, and yolo-internal presets with policy JSON and CLI overrides', () => {
    assert.deepEqual(resolveDoorPolicy({ preset: 'pre-launch' }), {
      publicApiBreak: 'allow',
      dependencySwap: 'allow',
      dataOrSchemaMigration: 'allow',
      dropFeature: 'ask',
      productTaste: 'ask',
      externalReleaseOrBilling: 'deny',
    });

    const post = resolveDoorPolicy({ preset: 'post-launch' });
    const internal = resolveDoorPolicy({ preset: 'yolo-internal' });
    assert.equal(post.publicApiBreak, 'ask');
    assert.equal(post.dependencySwap, 'ask');
    assert.equal(internal.publicApiBreak, 'deny');
    assert.equal(internal.dropFeature, 'deny');
    assert.equal(internal.dependencySwap, 'allow');

    const dir = mkdtempSync(join(tmpdir(), 'pandora-policy-'));
    try {
      const file = join(dir, 'policy.json');
      writeFileSync(file, JSON.stringify({ doors: { dropFeature: 'allow', externalReleaseOrBilling: 'allow', productTaste: 'deny' } }));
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
    assert.deepEqual(enforceDoorPolicy(preLaunch, ['internalOnly', 'publicApiBreak']), {
      allowed: true,
      blockedByDeny: [],
      crossedExternalDoors: ['publicApiBreak'],
      needsHumanAsk: [],
    });

    for (const action of ['execute', 'escalate_human', 'revert_and_rethink']) {
      const gated = applyDoorGateToVerdict(preLaunch, {
        action, chosenCutTitle: 'Billing op', crossedDoors: ['externalReleaseOrBilling'], founderMessage: 'Do it', reasoning: 'test',
      });
      assert.equal(gated.verdict.action, 'reject_dig_deeper');
      assert.deepEqual(gated.blockedByDeny, ['externalReleaseOrBilling']);
    }

    const alreadyRejected = applyDoorGateToVerdict(preLaunch, {
      action: 'reject_dig_deeper', chosenCutTitle: null, crossedDoors: ['externalReleaseOrBilling'], founderMessage: 'Drop', reasoning: 'test',
    });
    assert.equal(alreadyRejected.verdict.action, 'reject_dig_deeper');
    assert.deepEqual(alreadyRejected.blockedByDeny, []);
    assert.equal(resolveDoorPolicy({ approvedOnce: ['productTaste'], preset: 'yolo-internal' }).productTaste, 'deny');
    assert.equal(resolveDoorPolicy({ approvedOnce: ['productTaste'], preset: 'pre-launch' }).productTaste, 'allow');

    const dir = mkdtempSync(join(tmpdir(), 'pandora-cli-'));
    try {
      const verdictFile = join(dir, 'verdict.json');
      writeFileSync(verdictFile, JSON.stringify({
        verdict: { action: 'execute', chosenCutTitle: 'Drop comments', crossedDoors: ['dropFeature'], founderMessage: 'Drop', humanDecisionSummary: null, reasoning: 'Removes feature' },
      }));
      const res = runPolicy(['enforce', '--preset', 'pre-launch', '--verdict-file', verdictFile]);
      assert.equal(res.status, 2);
      const parsed = JSON.parse(res.stdout);
      assert.equal(parsed.verdict.action, 'escalate_human');
      assert.deepEqual(parsed.needsHumanAsk, ['dropFeature']);

      const inboxFile = join(dir, 'cuts-inbox.md');
      const logRes = runPolicy([
        'log-cut', '--inbox', inboxFile, '--round', '1', '--title', 'Flat identity index',
        '--commit', 'abc1234567890', '--doors', 'publicApiBreak,dataOrSchemaMigration',
        '--summary', 'Replaced radix trie with flat index', '--impact', '#1 best 32->44/88',
        '--level', '2', '--audit', 'clean',
      ]);
      assert.equal(logRes.status, 0);
      const inboxContent = readFileSync(inboxFile, 'utf-8');
      assert.match(inboxContent, /\[2\/5\] Round 1: Flat identity index/);
      assert.match(inboxContent, /`abc1234567`/);

      const scoreFile = join(dir, 'score-r2.log');
      writeFileSync(scoreFile, '=== SCOREBOARD ===\nArtifacts: /tmp/foo\nTotals: #1 best=42/88, #1 plate-ui=31/88, >2x core=12\n');
      const scoreLogRes = runPolicy([
        'log-cut', '--inbox', inboxFile, '--round', '2', '--title', 'Imperative EditableDOMRoot',
        '--commit', '8909e8faf0', '--score-file', scoreFile, '--audit', 'fixed',
      ]);
      assert.equal(scoreLogRes.status, 0);
      const updatedInbox = readFileSync(inboxFile, 'utf-8');
      assert.match(updatedInbox, /\*\*Impact:\*\* Totals: #1 best=42\/88, #1 plate-ui=31\/88, >2x core=12/);
      assert.doesNotMatch(updatedInbox, /\(pending measurement\)/);

      assert.equal(summarizeScoreImpact('{"bound":"gate","checks":1119,"counts":{"myers":160},"seconds":1.6}'), 'bound=gate, checks=1119, seconds=1.6');
      assert.equal(summarizeScoreImpact('{"dbHistoryLoc":195,"totalGlueLoc":286}'), 'dbHistoryLoc=195, totalGlueLoc=286');
      assert.equal(summarizeScoreImpact('(no score command configured)'), '');
      assert.equal(isTerminalThreadStatus('running'), false);
      assert.equal(isTerminalThreadStatus('preparing'), false);
      assert.equal(isTerminalThreadStatus('completed'), true);
      assert.equal(isTerminalThreadStatus('failed'), true);

      const symlinkPath = join(dir, 'policy-link.mjs');
      symlinkSync(POLICY_SCRIPT, symlinkPath);
      const symlinkRes = spawnSync(process.execPath, [symlinkPath, 'resolve', '--preset', 'pre-launch'], { encoding: 'utf-8' });
      assert.equal(symlinkRes.status, 0, symlinkRes.stderr);
      assert.equal(JSON.parse(symlinkRes.stdout).doors.publicApiBreak, 'allow');
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });

  it('keeps the T3 workflow v10 definition valid, async, full-access, and effect-global', () => {
    const workflowsDir = resolve(HERE, '..', 'workflows');
    const helperDir = resolve(workflowsDir, 'pandora');
    const wfFiles = [
      resolve(workflowsDir, 'pandora.ts'),
      ...readdirSync(helperDir).filter((n) => n.endsWith('.ts')).sort().map((n) => resolve(helperDir, n)),
    ];
    assert.ok(wfFiles.length > 1, 'expected modular workflow files under workflows/pandora/');

    const fileSources = wfFiles.map((filePath) => ({ filePath, source: readFileSync(filePath, 'utf-8') }));
    for (const { filePath, source } of fileSources) {
      assert.doesNotMatch(source, /from ['"]effect/, filePath);
      assert.doesNotMatch(source, /auto-accept-edits|approval-required/, filePath);
      assert.doesNotMatch(source, /\b(execFileSync|spawnSync|execSync)\b/, filePath);
      assert.doesNotMatch(source, /~10-20 files max/, filePath);
      assert.doesNotMatch(source, /truncateTail\(args\.visionDigest/, filePath);
      assert.doesNotMatch(source, /\badversarial\b/i, filePath);
      assert.doesNotMatch(source, /plitejs|platejs|pnpm check/, filePath);
      assert.doesNotMatch(source, /ANTI-BLOAT RATCHET ACTIVE|ANTI-BLOAT PRE-LAND REQUIREMENT/, filePath);
    }

    const wfSource = fileSources.map((e) => e.source).join('\n');
    const required = [
      /version:\s*10/, /'one-way-door':\s*'Pandora one-way door'/,
      /'launch-proposal':\s*'Pandora launch proposal'/, /'taste-batch':\s*'Pandora batched taste & scope calls'/,
      /'stall-pivot':\s*'Pandora sustained-plateau pivot'/, /'land-blocked':\s*'Pandora blocked milestone landing'/,
      /findInProgressGitOp/, /waitForPendingLandAndCheck/, /readStopAfterRound/, /stop-after-round/,
      /consecutiveStallRounds >= 5/, /makePandoraBody/, /runMilestoneQualityGate/, /fastScoreCmd/,
      /verifyCmd/, /checkpointLand/, /ANTI-REVERT LAW/, /Macro-architecture audit/,
      /notify-launch-proposal/, /format-launch-proposal/, /buildConvergeScoutPrompt/, /buildBlindChallengerPrompt/,
      /runBlindChallengerStep/, /handleTasteBatchOnConvergeStep/, /'infer-mode'/, /'vision-digest'/,
      /'format-proposal'/, /DEFAULT_CHALLENGER_MODEL/, /FALLBACK_CHALLENGER_MODEL/, /challenger_unavailable/,
      /truncateHead\(args\.visionDigest/, /attachPhase "\$\{attachPhase\}" requires builderThreadId/,
      /'status', '--porcelain'/, /'--approve-door', 'productTaste'/, /productTasteDenied/, /tasteRolloverBumps < 1/,
      /scout-r\$\{round\}/, /3-slot Exploration Portfolio/, /NEVER ban a whole repo/, /External Priors Mined/,
      /PLATEAU PARADIGM-SHIFT RULE/, /🟠 \$\{settledTitle\}/, /Owner refinement \(must follow\)/,
      /closeout-clip-and-notify/, /finalize-title/, /checkLanded/, /merge-base', '--is-ancestor'/,
      /within\(\s*'pandora-score',\s*\{\s*limit:\s*1\s*\}/, /reasoningEffort:\s*"high"/, /resolveDefaultBaseRef/,
      /You do NOT own the risk of suggesting these/, /runtimeMode:\s*'full-access'/, /quiet:\s*'30 minutes'/,
      /'resolve'/, /'enforce'/, /'--verdict-file'/, /'log-cut'/, /'--score-file'/, /no arbitrary file-count cap/,
    ];
    for (const re of required) assert.match(wfSource, re);

    // GA-cutover contract: exact origin/next line must stay verbatim in runtime.ts
    const runtimeSource = readFileSync(resolve(helperDir, 'runtime.ts'), 'utf-8');
    assert.ok(
      runtimeSource.includes(
        "  if (await runGit(projectRoot, ['rev-parse', '--verify', 'origin/next'])) return 'origin/next';\n"
      ),
      'runtime.ts must preserve the exact GA-cutover origin/next line verbatim'
    );
  });

  it('dynamically imports workflows/pandora.ts under Node and registers v10 cleanly', async () => {
    const globalKeys = ['T3', 'Effect', 'Schema', 'Option', 'Duration', 'Schedule'];
    const previous = new Map(globalKeys.map((k) => [k, globalThis[k]]));
    const registered = [];

    try {
      globalThis.T3 = {
        agent: Object.assign(() => ({}), { try: () => ({}) }),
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
      globalThis.Effect = { fn: (f) => f, gen: (f) => f, sync: (f) => f, tryPromise: (f) => f, void: undefined };
      globalThis.Schema = {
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
      globalThis.Option = { isNone: (v) => v == null, isSome: (v) => v != null };
      globalThis.Duration = {};
      globalThis.Schedule = {};

      const wfUrl = `${pathToFileURL(resolve(HERE, '..', 'workflows', 'pandora.ts')).href}?test=${Date.now()}`;
      const mod = await import(wfUrl);

      assert.deepEqual(registered.map((r) => r.version), [10]);
      assert.equal(registered[0].name, 'pandora');
      assert.equal(typeof registered[0].body, 'function');
      assert.equal(mod.default?.version, 10);
      assert.deepEqual(Object.keys(registered[0].opts.asks).sort(), [
        'land-blocked', 'launch-proposal', 'one-way-door', 'stall-pivot', 'taste-batch',
      ]);
    } finally {
      for (const [k, v] of previous.entries()) {
        if (v === undefined) delete globalThis[k];
        else globalThis[k] = v;
      }
    }
  });

  it('auto-picks metric vs converge mode from goal, peers, consumers, and scoreCmd', () => {
    const cases = [
      [{ goal: 'Reach #1 React editor latency across 88 lanes', scoreCmd: 'node measure.mjs' }, 'metric'],
      [{ goal: 'Become the #1 React editor', peers: ['prosemirror', 'lexical'], scoreCmd: 'node measure.mjs' }, 'metric'],
      [{ goal: 'Make Plate the fastest React editor, beating Lexical and Tiptap', peers: ['lexical', 'tiptap'], scoreCmd: 'node measure.mjs' }, 'metric'],
      [{ goal: 'Beat Lexical and Tiptap typing speed', scoreCmd: 'node measure.mjs' }, 'metric'],
      [{ goal: 'Improve performance by 50%', peers: ['lexical'], scoreCmd: 'node measure.mjs' }, 'metric'],
      [{ goal: 'Best-in-class global history matching Notion across Plite, Space, and Paper' }, 'converge'],
      [{ consumers: ['private-apps/space', 'private-apps/paper'], goal: 'Match Notion history parity, track latency as a secondary metric', peers: ['Notion', 'Google Docs'], scoreCmd: 'node measure-glue.mjs' }, 'converge'],
      [{ goal: 'Notion parity across Space and Paper without growing bundle size', peers: ['Notion'], scoreCmd: 'node measure-glue.mjs' }, 'converge'],
      [{ goal: 'GoodNotes parity on ink reflow under 16ms', peers: ['GoodNotes'], scoreCmd: 'node measure-ink.mjs' }, 'converge'],
      [{ goal: 'Achieve Notion parity for tables and keep typing latency under 16ms', peers: ['Notion'], scoreCmd: 'node measure-tables.mjs' }, 'converge'],
      [{ goal: 'Redesign the undo history memory model to match Google Docs', peers: ['Google Docs'], scoreCmd: 'node measure-history.mjs' }, 'converge'],
      [{ goal: 'Cover all Notion global history flows without glue', scoreCmd: 'node measure-glue.mjs' }, 'converge'],
      [{ goal: 'Best-in-class global history', mode: 'metric' }, 'metric'],
      [{ goal: 'Cut bundle gzip size by 50%', mode: 'converge', scoreCmd: 'node bundle.mjs' }, 'converge'],
    ];
    for (const [input, expected] of cases) assert.equal(inferPandoraMode(input).mode, expected, JSON.stringify(input));
  });

  it('tracks production LOC deltas, extracts vision digest, formats v10 proposal, and runs CLI subcommands', () => {
    for (const [p, expected] of [
      ['packages/plitejs/src/history/index.ts', true],
      ['apps/www/src/app/(app)/docs/page.tsx', true],
      ['packages/plitejs/src/history/index.spec.ts', false],
      ['packages/plitejs/test/history.ts', false],
      ['content/docs/history.mdx', false],
      ['docs/vision/plite.md', false],
      ['apps/www/surface-budget-baseline.json', false],
      ['apps/www/src/registry/changelog/2026-12-08.json', false],
      ['bun.lock', false],
      ['package.json', false],
    ]) assert.equal(isProductionCodePath(p), expected, p);

    const dir = mkdtempSync(join(tmpdir(), 'pandora-loc-'));
    try {
      writeFileSync(join(dir, 'packages-a.ts'), 'const x = 1;\n'.repeat(920));
      writeFileSync(join(dir, 'packages-shrunk.ts'), 'const s = 1;\n'.repeat(920));
      writeFileSync(join(dir, 'packages-899.ts'), 'const e = 1;\n'.repeat(899));
      writeFileSync(join(dir, 'packages-b.ts'), 'export const y = 2;\n');

      const zNumstat = [
        '120\t20\tpackages-a.ts', '10\t40\tpackages-shrunk.ts', '5\t0\tpackages-899.ts',
        '10\t40\tpackages-b.ts', '500\t0\tpackages-a.spec.ts', '300\t10\tdocs/guide.md',
        '-\t-\tassets/logo.png', '25\t5\t\0docs/old.md\0packages-b.ts',
      ].join('\0');

      const delta = computeProdLocDelta(zNumstat, { ceiling: 900, cwd: dir });
      assert.equal(delta.added, 170);
      assert.equal(delta.deleted, 100);
      assert.equal(delta.net, 70);
      assert.equal(delta.prodFiles, 4);
      assert.deepEqual(delta.filesNearCeiling, [{ lines: 920, path: 'packages-a.ts' }]);
      assert.equal(checkAntiBloatGate().triggered, false);

      writeFileSync(join(dir, 'VISION.md'), `# Vision\n\n${'Redesign from first principles. '.repeat(200)}\n`);
      const vision = extractVisionDigest(dir);
      assert.match(vision.source ?? '', /VISION\.md$/);
      assert.ok(vision.digest.length <= 2000);
      assert.match(vision.digest, /Redesign from first principles, then KISS/);
      assert.throws(() => extractVisionDigest(dir, 'MISSING_VISION.md'), /Explicit visionFile not found/);

      const proposal = formatLaunchProposal({
        consumers: ['private-apps/space', 'private-apps/paper'],
        goal: 'Best-in-class global history without speculative plitejs bloat',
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
      for (const re of [
        /\*\*Pandora v10 Launch Proposal\*\*/,
        /Auto-picked mode:\*\* `converge`/,
        /Persistent branch/,
        /Peers:\*\* Notion, Google Docs/,
        /Consumers:\*\* private-apps\/space, private-apps\/paper/,
        /Out of scope \/ blocked/,
        /Blind Challenger/,
      ]) assert.match(proposal, re);

      const modeInput = join(dir, 'mode.json');
      writeFileSync(modeInput, JSON.stringify({ consumers: ['Space'], goal: 'Cover all Notion history flows', mode: 'metric', peers: ['Notion'] }));
      assert.equal(JSON.parse(runPolicy(['infer-mode', '--mode', 'auto', '--input-file', modeInput]).stdout).mode, 'converge');

      const numstatFile = join(dir, 'diff.numstat');
      writeFileSync(numstatFile, zNumstat);
      assert.equal(JSON.parse(runPolicy(['loc-delta', '--numstat-file', numstatFile, '--cwd', dir]).stdout).net, 70);
      assert.match(JSON.parse(runPolicy(['vision-digest', '--project', dir]).stdout).digest, /VISION\.md/);

      const proposalInput = join(dir, 'proposal.json');
      writeFileSync(proposalInput, JSON.stringify({ goal: 'Best global history', modeReason: 'no scoreCmd', resolvedMode: 'converge', slug: 'global-history' }));
      assert.match(JSON.parse(runPolicy(['format-proposal', '--input-file', proposalInput]).stdout).proposal, /Pandora v10 Launch Proposal/);
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });

  it('rejects mid-rebase, dirty, and detached-HEAD false landings, avoids stale baseSha patch blowups, and parses stop-after-round', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pandora-git-guard-'));
    try {
      const mod = await import(`${pathToFileURL(resolve(HERE, '..', 'workflows', 'pandora', 'runtime.ts')).href}?test=${Date.now()}`);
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

      const checkOpts = (headSha) => ({
        cwd: repoDir, prevSha: '', headSha, baseRef: 'origin/main', requireRemoteLanding: true, branchName: 'pandora/test-run',
      });

      // 1. Paused rebase: detached HEAD equals origin/main, but rebase-merge is active.
      runGitSync(repoDir, ['checkout', 'pandora/test-run']);
      assert.notEqual(spawnSync('git', ['rebase', 'origin/main'], { cwd: repoDir, encoding: 'utf-8' }).status, 0);
      const midRebaseHead = runGitSync(repoDir, ['rev-parse', 'HEAD']);
      assert.equal(midRebaseHead, mainHead);
      assert.equal(await mod.checkLanded(checkOpts(midRebaseHead)), false);
      const blockers = await mod.describeLandingBlockers(repoDir, 'pandora/test-run');
      assert.equal(blockers.inProgressOp, 'rebase-merge');
      assert.equal(blockers.detachedHead, true);
      assert.ok(blockers.dirtyTrackedCount > 0);

      // Abort rebase, detach HEAD on origin/main while branch tip still has unlanded commits.
      runGitSync(repoDir, ['rebase', '--abort']);
      runGitSync(repoDir, ['checkout', '--detach', 'origin/main']);
      assert.equal(await mod.checkLanded(checkOpts(mainHead)), false);

      // 2. Cleanly rebase branch onto origin/main; verify resolveMilestoneDiffRange picks mergeBase.
      runGitSync(repoDir, ['checkout', 'pandora/test-run']);
      runGitSync(repoDir, ['reset', '--hard', 'origin/main']);
      writeFileSync(join(repoDir, 'feature.txt'), 'clean-feature\n');
      runGitSync(repoDir, ['add', 'feature.txt']);
      runGitSync(repoDir, ['commit', '-m', 'feat: clean branch commit']);
      const rebasedHead = runGitSync(repoDir, ['rev-parse', 'HEAD']);
      assert.equal(await mod.resolveMilestoneDiffRange(repoDir, baseSha, rebasedHead, 'origin/main'), `${mainHead}..${rebasedHead}`);
      assert.notEqual(featureSha, rebasedHead);

      // 3. Push branch commit to origin/main, dirty a tracked file -> reject while dirty, pass once clean.
      runGitSync(repoDir, ['push', 'origin', 'HEAD:refs/heads/main']);
      writeFileSync(join(repoDir, 'feature.txt'), 'uncommitted-repair\n');
      assert.equal(await mod.checkLanded(checkOpts(rebasedHead)), false);
      runGitSync(repoDir, ['checkout', '--', 'feature.txt']);
      const waited = await mod.waitForPendingLandAndCheck({
        cwd: repoDir, baseRef: 'origin/main', branchName: 'pandora/test-run', requireRemoteLanding: true, maxWaitMs: 2000, pollMs: 100,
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
