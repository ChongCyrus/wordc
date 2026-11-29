/**
 * core 层出口（SPEC §9.2）：纯 TS 领域逻辑。
 *
 * 约束（架构测试强制）：
 * - 不得 import react / react-dom / react-router-dom / dexie / zustand / DOM API / IndexedDB。
 * - UI / data 只从 `src/core` 这个出口 import（不要深挖子文件）。
 *
 * 约定：所有函数都是纯函数（不读时钟、不写库），`now` 显式传入；
 * 参数可注入 `Partial<AlgoParams>` 便于单测与 A/B。
 */

// —— 类型（§1.2，全部 export type）——
export type {
  Deck,
  DeckSource,
  Word,
  Meaning,
  Example,
  Mnemonic,
  Phrase,
  Phonetic,
  Rating,
  Phase,
  WordState,
  MeaningStat,
  CoreSenseExampleEntry,
  CoreSensePhraseEntry,
  DerivationMap,
  UserNote,
  UserMnemonic,
  CoreSenseOverview,
  SenseMnemonic,
  ReviewLog,
  SessionSnapshot,
  SettingsMap,
  SettingKey,
  SettingRecord,
  MetaRecord,
  DeckFile,
  MigrationFile,
  ImportIssue,
  ImportReport,
} from './types'
export type {
  PlanWordSource,
  PlanRating,
  DailyPlan,
  HomeStudyState,
} from './types'

// —— 参数 ——
export { DEFAULT_PARAMS, resolveParams, clamp, clamp01 } from './params'
export type { AlgoParams } from './params'

// —— id ——
export {
  normalizeHeadword,
  wordIdOf,
  meaningIdOf,
  newDeckId,
  fnv1a32,
  isWordIdOfDeck,
  headwordOfWordId,
  wordIdOfMeaning,
} from './ids'

// —— 时间 ——
// 0.20.0（task-346）：`localDateKey` / `startOfLocalDay` / `dayDiff` / `isSameLocalDay`
// 都是「学习日」语义（本地 04:00 日切）；自然日（导出文件名/日志）用 `localCalendarDateKey`。
export {
  localDateKey,
  localCalendarDateKey,
  startOfLocalDay,
  addDays,
  dayDiff,
  daysBetween,
  isSameLocalDay,
  DAY_START_HOUR,
  DAY_MS,
  HOUR_MS,
  MINUTE_MS,
} from './time'

// —— DHP ——
export {
  retrievability,
  initialStability,
  stabilityAfterRecall,
  stabilityAfterForget,
} from './dhp'

// —— 调度 ——
export {
  intervalFromRetention,
  scheduleNext,
  previewNext,
  predictAll,
  isFirstShow,
  firstFamiliarDays,
  firstFamiliarHalfLife,
  firstVagueDays,
  firstVagueHalfLife,
  firstForgetDays,
  createWordState,
  requeueKindOf,
  isDue,
  isNew,
  memoryDurabilityDays,
  retrievabilityNow,
} from './schedule'
export type { ScheduleResult, ScheduleOptions, NextPreview, Predict, WordPredicts } from './schedule'

// —— 队列 ——
export { pickQueue, shuffleWith, insertRequeue, requeueGapOf, RequeueQueue } from './queue'
export type { QueueOptions, DailyQueue, RequeueKind } from './queue'

// —— 不熟悉度 ——
export {
  familiarity,
  emptyMeaningStat,
  normalizeMeaningStat,
  applyMeaningClick,
  applyMeaningEncounter,
  applyMeaningEncounters,
  familiarityOfMeaning,
} from './familiarity'

// —— 会话状态机 ——
export {
  createSession,
  sessionMeaningIdOf,
  tapBoard,
  openMemory,
  tapMemory,
  advanceMemory,
  exitMemory,
  markMeaning,
  isMemoryComplete,
  remainingMemoryTaps,
  sessionSnapshot,
  countsFromSnapshot,
  shouldRecordEncounters,
  shouldRecordPartEncounters,
  markPartEncountersRecorded,
  shouldRecordCoreSenseEncounters,
  markCoreSenseEncountersRecorded,
  normalizeSessionSettings,
  normalizeSessionWord,
  memoryTotalForMeaning,
  subTapAfterTap,
  memoryViewPhase,
  memoryShowMeaning,
  memorySummaryEntries,
  advanceWeighted,
  DEFAULT_SESSION_SETTINGS,
  TOTAL_REPEATS_MIN,
  TOTAL_REPEATS_MAX,
} from './session'
export type {
  SessionWord,
  SessionWordInput,
  SessionWordInputMeaning,
  SessionWordMeaning,
  SessionSettings,
  SessionState,
  MemorySubTap,
  FinalRecall,
  MemoryViewPhase,
  MemorySummaryEntry,
} from './session'

// —— 今日计划 / 首页状态（SPEC-v2 §3.4/§6.2）——
export { deriveHomeState, getCurrentWordId } from './plan'
export type { HomeStateInput } from './plan'

// —— 加权记忆（F2，0.3.35）——
export {
  DEFAULT_WEIGHTED_MEMORY_SETTINGS,
  MEMORY_TOTAL_MIN,
  MEMORY_TOTAL_MAX,
  WEIGHTED_MIN_MIN,
  WEIGHTED_MIN_MAX,
  WEIGHTED_MAX_MIN,
  WEIGHTED_MAX_MAX,
  WEIGHTED_K_MIN,
  WEIGHTED_K_MAX,
  normalizeWeightedMemorySettings,
  weightedTotal,
  selectWeightedMemory,
  weightedMemoryTotals,
  weightedSettingsFromSettings,
  isWeightedSameAsBase,
} from './weighted-memory'
export type { WeightedMemorySettings, WeightedMemorySettingsSource } from './weighted-memory'

// —— 本义不熟悉度 / 只记本义加权记忆（task-211，0.3.70）——
export {
  CORE_SENSE_MEANING_PREFIX,
  coreSenseStatKey,
  resolveCoreSenseStatKey,
  coreSenseFamiliarity,
  buildCoreSenseWeightedUnits,
  toCoreSenseSessionWord,
} from './core-sense-memory'
export type {
  CoreSenseInput,
  CoreSenseWeightedUnit,
  BuildCoreSenseWeightedUnitsInput,
  BuildCoreSenseWeightedUnitsResult,
} from './core-sense-memory'

// —— 学习效率 / 剩余时间（F3，0.3.35）——
export {
  activeStudyMs,
  accumulateActiveStudyMs,
  averageSecondsPerWord,
  estimateRemainingStudySeconds,
  computeLearningEfficiency,
  secondsToMinutes,
} from './learning-efficiency'
export type { LearningEfficiency, LearningEfficiencyInput } from './learning-efficiency'

// —— 统计 ——
export {
  computeStudyStreak,
  computeDailyStats,
  computeFeedbackDistribution,
  computeForgettingCurve,
  computeUnfamiliarTop,
  computeReviewPressure,
  computeStatsOverview,
  currentRetrievability,
} from './stats'
export type {
  StatsOverview,
  DailyStatPoint,
  FeedbackDistribution,
  ForgettingCurveBucket,
  UnfamiliarTopItem,
  ReviewPressurePoint,
} from './stats'
