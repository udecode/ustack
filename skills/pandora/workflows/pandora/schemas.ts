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

const OptStr = Schema.optional(Schema.String);
const OptNum = Schema.optional(Schema.Number);
const OptBool = Schema.optional(Schema.Boolean);
const OptStrArr = Schema.optional(Schema.Array(Schema.String));
const OptModel = Schema.optional(ModelSchema);

export const PayloadSchema = Schema.Struct({
  goal: Schema.String,
  project: Schema.String,
  slug: OptStr,
  mode: Schema.optional(PandoraModeSchema),
  peers: OptStrArr,
  consumers: OptStrArr,
  outOfScope: OptStrArr,
  visionFile: OptStr,
  maxNetProdLoc: OptNum,
  preApproved: OptBool,
  preset: Schema.optional(Schema.Literals(['pre-launch', 'post-launch', 'yolo-internal'])),
  allow: OptStrArr,
  ask: OptStrArr,
  deny: OptStrArr,
  policyFile: OptStr,
  baseRef: OptStr,
  branch: OptStr,
  worktreePath: OptStr,
  skipInitialScout: OptBool,
  builderThreadId: OptStr,
  workerThreadId: OptStr,
  contextFile: OptStr,
  runDir: OptStr,
  inboxFile: OptStr,
  scoreCmd: OptStr,
  fastScoreCmd: OptStr,
  verifyCmd: OptStr,
  localCheckCmd: OptStr,
  checkpointEvery: OptNum,
  measureCmd: OptStr,
  goalCheckCmd: OptStr,
  landHint: OptStr,
  maxRounds: OptNum,
  maxRejections: OptNum,
  startRound: OptNum,
  attachPhase: Schema.optional(Schema.Literals(['fresh', 'wait_confess', 'wait_exec'])),
  initialPrevHeadSha: OptStr,
  initialScoreFile: OptStr,
  initialMeasureFile: OptStr,
  review: OptBool,
  audit: OptBool,
  scout: OptBool,
  scouts: OptNum,
  researchHints: OptStr,
  builderModel: OptModel,
  workerModel: OptModel,
  founderModel: OptModel,
  scoutModel: OptModel,
  reviewerModel: OptModel,
  auditorModel: OptModel,
  challengerModel: OptModel,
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
  checkpointLand: OptBool,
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
  modeReason: OptStr,
  visionSource: Schema.optional(Schema.NullOr(Schema.String)),
  visionDigest: OptStr,
  peers: OptStrArr,
  consumers: OptStrArr,
  outOfScope: OptStrArr,
  maxNetProdLoc: OptNum,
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

export const RoundStartSchema = Schema.Struct({ startedAtMs: Schema.Number });

export const RoundSummarySchema = Schema.Struct({
  fullDiffStat: Schema.String,
  elapsedMinutes: Schema.Number,
});

export const DoorNotifySchema = Schema.Struct({
  threadId: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
});

export const LandCheckSchema = Schema.Struct({
  headSha: Schema.String,
  landed: Schema.Boolean,
  commitMsg: Schema.String,
});

export const LandingBlockersSchema = Schema.Struct({
  inProgressOp: Schema.NullOr(Schema.String),
  dirtyTrackedCount: Schema.Number,
  detachedHead: Schema.Boolean,
  branchTipSha: Schema.String,
});

const GapLayerSchema = Schema.Literals(['substrate', 'framework', 'consumer', 'deletion']);
const GapSeveritySchema = Schema.Literals(['P0', 'P1']);

export const ScoutGapSchema = Schema.Struct({
  id: Schema.String,
  severity: GapSeveritySchema,
  layer: GapLayerSchema,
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
  p2OrBlocked: OptStrArr,
  readyForConvergenceCheck: OptBool,
});

export const ChallengerGapSchema = Schema.Struct({
  severity: GapSeveritySchema,
  layer: GapLayerSchema,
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

export type Payload = typeof PayloadSchema.Type;
export type InitData = typeof InitSchema.Type;
export type ModelSpec = typeof ModelSchema.Type;
export type Verdict = typeof VerdictSchema.Type;
export type ScoutResult = typeof ScoutSchema.Type;
export type ScoutTasteItem = typeof ScoutTasteItemSchema.Type;
export type ChallengerGap = typeof ChallengerGapSchema.Type;
export type ChallengerResult = typeof ChallengerSchema.Type;
