import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  buildAuditorPrompt,
  buildConfessionPrompt,
  buildFounderPrompt,
} from './pandora-loop.mjs';
import {
  applyDoorGateToVerdict,
  enforceDoorPolicy,
  extractPlainReply,
  extractStructuredJson,
  isTerminalThreadStatus,
  loadInlineSchema,
  mergeAuditReports,
  resolveDoorPolicy,
  summarizeScoreImpact,
} from './policy.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const LOOP_SCRIPT = resolve(HERE, 'pandora-loop.mjs');
const POLICY_SCRIPT = resolve(HERE, 'policy.mjs');

describe('pandora v2 policy, prompts, and schemas', () => {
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

  it('enforces door boundaries in code and via policy.mjs CLI regardless of Founder LLM verdict', () => {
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

      const merged = mergeAuditReports([
        {
          audit: {
            findings: [],
            hackFlags: [],
            repairMessage: '',
            summary: 'Lead clean',
            verdict: 'clean',
          },
          seat: 'lead',
        },
        {
          audit: {
            findings: [
              {
                file: 'a.ts',
                fix: 'Restore focus',
                issue: 'Focus dropped',
                severity: 'high',
              },
            ],
            hackFlags: ['gc_or_memory_leak'],
            repairMessage: 'Fix focus drop in a.ts.',
            summary: 'Fable found focus bug',
            verdict: 'fix_required',
          },
          seat: 'panel',
        },
      ]);
      assert.equal(merged.verdict, 'fix_required');
      assert.deepEqual(merged.hackFlags, ['gc_or_memory_leak']);
      assert.equal(merged.findings.length, 1);
      assert.match(merged.repairMessage, /Fix focus drop/);
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });

  it('extracts structured output and plain-text worker replies cleanly', () => {
    const direct = extractStructuredJson(
      JSON.stringify({
        output: { action: 'execute', chosenCutTitle: 'Flat identity' },
        threadId: 't-1',
      })
    );
    assert.equal(direct.output.action, 'execute');

    const fenced = extractStructuredJson(
      JSON.stringify({
        reply: '```json\n{"verdict":"clean","findings":[]}\n```',
        threadId: 't-2',
      })
    );
    assert.equal(fenced.output.verdict, 'clean');

    assert.equal(
      extractPlainReply(JSON.stringify({ reply: '  Cut 1: delete trie  ' })),
      'Cut 1: delete trie'
    );
  });

  it('keeps worker confession prompts free of harness/schema leakage and feeds roadmap to Founder', () => {
    const workerPrompt = buildConfessionPrompt({
      contextNotes: 'Tables already render imperatively.',
      goal: 'Hit #1 React',
      measureSummary: '32/88 #1',
      round: 1,
    });
    assert.doesNotMatch(workerPrompt, /JSON|schema|Pandora|crossedDoors/i);
    assert.match(workerPrompt, /Tables already render imperatively/);
    assert.match(workerPrompt, /single-subsystem/i);

    const founderPrompt = buildFounderPrompt({
      doors: resolveDoorPolicy({ preset: 'pre-launch' }),
      goal: 'Hit #1 React',
      rejectionCount: 0,
      roadmap: '# Pandora Roadmap\n- Bet 1: Flat identity',
      round: 2,
      workerReply: '1. Delete radix trie',
    });
    assert.match(founderPrompt, /NEVER "productTaste"/);
    assert.match(founderPrompt, /NEVER revert a real winning architectural rewrite/);
    assert.match(founderPrompt, /Bet 1: Flat identity/);

    const auditorPrompt = buildAuditorPrompt({
      commitSha: '5420887096',
      doors: resolveDoorPolicy({ preset: 'pre-launch' }),
      goal: 'Hit #1 React',
      patchPath: '/tmp/round-1/commit.patch',
      roadmap: '# Pandora Roadmap',
    });
    assert.match(auditorPrompt, /gpt-6\.2-sol/);
    assert.match(auditorPrompt, /reasoningEffort:\s*"xhigh"/);
    assert.match(auditorPrompt, /claude-fable-5-2/);
    assert.match(auditorPrompt, /delegate_task/);
    assert.match(auditorPrompt, /Open Review Debt/);
    assert.doesNotMatch(auditorPrompt, /\badversarial\b/i);
    assert.match(auditorPrompt, /\/tmp\/round-1\/commit\.patch/);
  });

  it('prints resolved config cleanly on --dry-run with --context-file', () => {
    const stdout = execFileSync(
      'node',
      [
        LOOP_SCRIPT,
        '--dry-run',
        '--goal',
        'Reach #1 React on all cross-editor lanes',
        '--preset',
        'pre-launch',
        '--context-file',
        '/tmp/context.md',
        '--allow',
        'dropFeature',
        '--ask',
        'dependencySwap',
        '--max-rounds',
        '4',
      ],
      { encoding: 'utf-8' }
    );
    const parsed = JSON.parse(stdout);

    assert.equal(parsed.goal, 'Reach #1 React on all cross-editor lanes');
    assert.equal(parsed.contextFile, '/tmp/context.md');
    assert.equal(parsed.founder.provider, 'BA');
    assert.equal(parsed.founder.model, 'gemini-4-neon');
    assert.deepEqual(parsed.founder.options, ['thought_level=xhigh']);
    assert.equal(parsed.auditor.provider, 'BA');
    assert.equal(parsed.auditor.model, 'gemini-4-neon');
    assert.deepEqual(parsed.auditor.options, ['thought_level=xhigh']);
    assert.deepEqual(parsed.auditor.delegatedSeats, [
      'codex/gpt-6.2-sol',
      'claudeAgent/claude-fable-5-2',
    ]);
    assert.equal(parsed.doors.publicApiBreak, 'allow');
    assert.equal(parsed.doors.dropFeature, 'allow');
    assert.equal(parsed.doors.dependencySwap, 'ask');
    assert.equal(parsed.doors.externalReleaseOrBilling, 'deny');
    assert.equal(parsed.maxRounds, 4);
  });

  it('keeps all JSON schemas compatible with strict structured-output providers', () => {
    const checkStrictObject = (node, label) => {
      if (!node || typeof node !== 'object') return;
      if (node.type === 'object' && node.properties) {
        assert.equal(
          node.additionalProperties,
          false,
          `${label}: additionalProperties must be false`
        );
        const req = new Set(node.required ?? []);
        for (const prop of Object.keys(node.properties)) {
          assert.ok(
            req.has(prop),
            `${label}: property "${prop}" must be listed in required`
          );
          checkStrictObject(node.properties[prop], `${label}.${prop}`);
        }
      }
      if (node.type === 'array') {
        assert.equal(
          node.minItems,
          undefined,
          `${label}: avoid minItems for strict-schema compatibility`
        );
        assert.equal(
          node.maxItems,
          undefined,
          `${label}: avoid maxItems for strict-schema compatibility`
        );
        checkStrictObject(node.items, `${label}[]`);
      }
    };

    for (const file of ['verdict.schema.json', 'audit.schema.json']) {
      const schema = JSON.parse(
        readFileSync(resolve(HERE, 'schemas', file), 'utf-8')
      );
      checkStrictObject(schema, file);
    }

    assert.equal(loadInlineSchema('audit').$schema, undefined);
    assert.equal(loadInlineSchema('verdict').$schema, undefined);
    assert.equal(isTerminalThreadStatus('running'), false);
    assert.equal(isTerminalThreadStatus('preparing'), false);
    assert.equal(isTerminalThreadStatus('completed'), true);
    assert.equal(isTerminalThreadStatus('failed'), true);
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
    assert.match(wfSource, /notify-door-r/);
    assert.match(wfSource, /🟠 \$\{settledTitle\}/);
    assert.match(wfSource, /Owner refinement \(must follow\)/);
    assert.match(wfSource, /finalize-title/);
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
