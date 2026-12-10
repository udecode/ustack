import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  applyDoorGateToVerdict,
  enforceDoorPolicy,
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
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });

  it('keeps the T3 workflow definition valid, async, full-access, and effect-global', () => {
    const wfSource = readFileSync(
      resolve(HERE, '..', 'workflows', 'pandora.ts'),
      'utf-8'
    );
    assert.doesNotMatch(wfSource, /from ['"]effect/);
    assert.doesNotMatch(wfSource, /auto-accept-edits|approval-required/);
    assert.doesNotMatch(wfSource, /\b(execFileSync|spawnSync|execSync)\b/);
    assert.match(wfSource, /version:\s*1/);
    assert.match(wfSource, /version:\s*2/);
    assert.match(wfSource, /version:\s*3/);
    assert.match(wfSource, /version:\s*4/);
    assert.match(wfSource, /scoutModel = payload\.scoutModel \?\? DEFAULT_XHIGH_MODEL/);
    assert.match(wfSource, /scout-r\$\{round\}/);
    assert.match(wfSource, /3-slot Exploration Portfolio/);
    assert.match(wfSource, /NEVER ban a whole repo/);
    assert.match(wfSource, /External Priors Mined/);
    assert.match(wfSource, /PLATEAU PARADIGM-SHIFT RULE/);
    assert.match(wfSource, /notify-door-r/);
    assert.match(wfSource, /🟠 \$\{settledTitle\}/);
    assert.match(wfSource, /Owner refinement \(must follow\)/);
    assert.match(wfSource, /finalize-title/);
    assert.match(wfSource, /checkLanded/);
    assert.match(wfSource, /merge-base', '--is-ancestor'/);
    assert.match(wfSource, /within\(\s*'pandora-score',\s*\{\s*limit:\s*1\s*\}/);
    assert.match(wfSource, /builderThreadId/);
    assert.match(wfSource, /scoreCmd/);
    assert.match(wfSource, /reasoningEffort:\s*"xhigh"/);
    assert.doesNotMatch(wfSource, /\badversarial\b/i);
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
    assert.match(wfSource, /~10-20 files max/);
  });
});
