export const DoorSchema = Schema.Literals([
  'internalOnly',
  'publicApiBreak',
  'dropFeature',
  'productTaste',
  'dependencySwap',
  'dataOrSchemaMigration',
  'externalReleaseOrBilling',
]);

export const ModelOptionSchema = Schema.Struct({
  id: Schema.String,
  value: Schema.Union([Schema.String, Schema.Boolean]),
});

export const ModelSchema = Schema.Struct({
  instanceId: Schema.String,
  model: Schema.String,
  options: Schema.optional(Schema.Array(ModelOptionSchema)),
});

export const PandoraModeSchema = Schema.Literals(['auto', 'metric', 'converge']);

export const ResolvedModeSchema = Schema.Literals(['metric', 'converge']);

export const PayloadSchema = Schema.Struct({
  goal: Schema.String,
  project: Schema.String,
  slug: Schema.optional(Schema.String),
  mode: Schema.optional(PandoraModeSchema),
  peers: Schema.optional(Schema.Array(Schema.String)),
  consumers: Schema.optional(Schema.Array(Schema.String)),
  outOfScope: Schema.optional(Schema.Array(Schema.String)),
  visionFile: Schema.optional(Schema.String),
  maxNetProdLoc: Schema.optional(Schema.Number),
  preApproved: Schema.optional(Schema.Boolean),
  preset: Schema.optional(
    Schema.Literals(['pre-launch', 'post-launch', 'yolo-internal'])
  ),
  allow: Schema.optional(Schema.Array(Schema.String)),
  ask: Schema.optional(Schema.Array(Schema.String)),
  deny: Schema.optional(Schema.Array(Schema.String)),
  policyFile: Schema.optional(Schema.String),
  baseRef: Schema.optional(Schema.String),
  branch: Schema.optional(Schema.String),
  worktreePath: Schema.optional(Schema.String),
  skipInitialScout: Schema.optional(Schema.Boolean),
  builderThreadId: Schema.optional(Schema.String),
  workerThreadId: Schema.optional(Schema.String),
  contextFile: Schema.optional(Schema.String),
  runDir: Schema.optional(Schema.String),
  inboxFile: Schema.optional(Schema.String),
  scoreCmd: Schema.optional(Schema.String),
  fastScoreCmd: Schema.optional(Schema.String),
  verifyCmd: Schema.optional(Schema.String),
  localCheckCmd: Schema.optional(Schema.String),
  checkpointEvery: Schema.optional(Schema.Number),
  measureCmd: Schema.optional(Schema.String),
  goalCheckCmd: Schema.optional(Schema.String),
  landHint: Schema.optional(Schema.String),
  maxRounds: Schema.optional(Schema.Number),
  maxRejections: Schema.optional(Schema.Number),
  startRound: Schema.optional(Schema.Number),
  attachPhase: Schema.optional(
    Schema.Literals(['fresh', 'wait_confess', 'wait_exec'])
  ),
  initialPrevHeadSha: Schema.optional(Schema.String),
  initialScoreFile: Schema.optional(Schema.String),
  initialMeasureFile: Schema.optional(Schema.String),
  review: Schema.optional(Schema.Boolean),
  audit: Schema.optional(Schema.Boolean),
  scout: Schema.optional(Schema.Boolean),
  researchHints: Schema.optional(Schema.String),
  builderModel: Schema.optional(ModelSchema),
  workerModel: Schema.optional(ModelSchema),
  founderModel: Schema.optional(ModelSchema),
  scoutModel: Schema.optional(ModelSchema),
  reviewerModel: Schema.optional(ModelSchema),
  auditorModel: Schema.optional(ModelSchema),
  challengerModel: Schema.optional(ModelSchema),
});

export const VerdictSchema = Schema.Struct({
  action: Schema.Literals([
    'execute',
    'reject_dig_deeper',
    'revert_and_rethink',
    'reset_worker',
    'escalate_human',
    'goal_met',
  ]),
  chosenCutTitle: Schema.NullOr(Schema.String),
  rejectedCuts: Schema.Array(Schema.String),
  crossedDoors: Schema.Array(DoorSchema),
  reasoning: Schema.String,
  founderMessage: Schema.String,
  roadmapMarkdown: Schema.String,
  humanDecisionSummary: Schema.NullOr(Schema.String),
  checkpointLand: Schema.optional(Schema.Boolean),
});

export const AuditFindingSchema = Schema.Struct({
  severity: Schema.Literals(['critical', 'high', 'medium', 'low']),
  file: Schema.String,
  issue: Schema.String,
  fix: Schema.String,
});

export const AuditSchema = Schema.Struct({
  verdict: Schema.Literals(['clean', 'fix_required', 'revert_required']),
  summary: Schema.String,
  hackFlags: Schema.Array(
    Schema.Literals([
      'private_runtime_internals',
      'weakened_benchmark_or_test',
      'workaround_stacking_bloat',
      'gc_or_memory_leak',
      'security_or_sanitization_bypass',
      'unapproved_door_crossed',
    ])
  ),
  findings: Schema.Array(AuditFindingSchema),
  repairMessage: Schema.String,
});

export const InitSchema = Schema.Struct({
  projectRoot: Schema.String,
  slug: Schema.String,
  baseRef: Schema.String,
  branch: Schema.String,
  runDir: Schema.String,
  inboxFile: Schema.String,
  policyScript: Schema.String,
  policyTable: Schema.String,
  contextNotes: Schema.String,
  baselineMeasure: Schema.String,
  resolvedMode: Schema.optional(ResolvedModeSchema),
  modeReason: Schema.optional(Schema.String),
  visionSource: Schema.optional(Schema.NullOr(Schema.String)),
  visionDigest: Schema.optional(Schema.String),
  peers: Schema.optional(Schema.Array(Schema.String)),
  consumers: Schema.optional(Schema.Array(Schema.String)),
  outOfScope: Schema.optional(Schema.Array(Schema.String)),
  maxNetProdLoc: Schema.optional(Schema.Number),
});

export const WorkerMetaSchema = Schema.Struct({
  worktreePath: Schema.String,
  branch: Schema.String,
  headSha: Schema.String,
});

export const EnforceResultSchema = Schema.Struct({
  action: Schema.String,
  askDoors: Schema.Array(Schema.String),
  denyDoors: Schema.Array(Schema.String),
  reason: Schema.NullOr(Schema.String),
});

export const DiffSchema = Schema.Struct({
  headSha: Schema.String,
  commitMsg: Schema.String,
  diffStat: Schema.String,
  patchPath: Schema.String,
  landed: Schema.Boolean,
});

export const MeasureSchema = Schema.Struct({
  exitCode: Schema.Number,
  output: Schema.String,
});

export const RoundStartSchema = Schema.Struct({
  startedAtMs: Schema.Number,
});

export const RoundSummarySchema = Schema.Struct({
  fullDiffStat: Schema.String,
  elapsedMinutes: Schema.Number,
});

export const DoorNotifySchema = Schema.Struct({
  threadId: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
});

export const ScoutGapSchema = Schema.Struct({
  id: Schema.String,
  severity: Schema.Literals(['P0', 'P1']),
  layer: Schema.Literals(['substrate', 'framework', 'consumer', 'deletion']),
  summary: Schema.String,
  evidence: Schema.String,
});

export const ScoutTasteItemSchema = Schema.Struct({
  title: Schema.String,
  reason: Schema.String,
  recommendation: Schema.String,
  alt: Schema.String,
});

export const ScoutSchema = Schema.Struct({
  smokingGun: Schema.String,
  plateauAlert: Schema.Boolean,
  plateauReason: Schema.String,
  targetsMined: Schema.Array(Schema.String),
  stolenMechanisms: Schema.Array(Schema.String),
  confessionDirective: Schema.String,
  p0p1Gaps: Schema.optional(Schema.Array(ScoutGapSchema)),
  askTasteItems: Schema.optional(Schema.Array(ScoutTasteItemSchema)),
  p2OrBlocked: Schema.optional(Schema.Array(Schema.String)),
  readyForConvergenceCheck: Schema.optional(Schema.Boolean),
});

export const ChallengerGapSchema = Schema.Struct({
  severity: Schema.Literals(['P0', 'P1']),
  layer: Schema.Literals(['substrate', 'framework', 'consumer', 'deletion']),
  summary: Schema.String,
  evidence: Schema.String,
  fixDirection: Schema.String,
});

export const ChallengerSchema = Schema.Struct({
  verdict: Schema.Literals(['converged', 'gaps_remain']),
  summary: Schema.String,
  majorGaps: Schema.Array(ChallengerGapSchema),
  remainingP2AndBlocked: Schema.Array(Schema.String),
});

export const CeilingFileSchema = Schema.Struct({
  path: Schema.String,
  lines: Schema.Number,
});

export const FileDeltaSchema = Schema.Struct({
  path: Schema.String,
  added: Schema.Number,
  deleted: Schema.Number,
  net: Schema.Number,
  lines: Schema.Number,
  exists: Schema.Boolean,
});

export const LocDeltaSchema = Schema.Struct({
  added: Schema.Number,
  deleted: Schema.Number,
  net: Schema.Number,
  prodFiles: Schema.Number,
  filesNearCeiling: Schema.Array(CeilingFileSchema),
  fileDeltas: Schema.optional(Schema.Array(FileDeltaSchema)),
});

export type Payload = typeof PayloadSchema.Type;
export type InitData = typeof InitSchema.Type;
export type ModelSpec = typeof ModelSchema.Type;
export type Verdict = typeof VerdictSchema.Type;
export type ScoutResult = typeof ScoutSchema.Type;
export type ScoutTasteItem = typeof ScoutTasteItemSchema.Type;
export type ChallengerGap = typeof ChallengerGapSchema.Type;
export type ChallengerResult = typeof ChallengerSchema.Type;
export type LocDelta = typeof LocDeltaSchema.Type;
