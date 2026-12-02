/**
 * AI 生成服务出口（task-70）。
 *
 * UI/CLI 只从这里 import；内部文件：
 * - types.ts     公共类型（无浏览器依赖）
 * - prompts.ts   prompt 模板 v1（与 arch 批量 CLI task-73 共用；纯函数）
 * - cost.ts      成本估算/预算（纯函数）
 * - provider.ts  DeepSeek/OpenAI 兼容 provider + 错误分类（key 不入错误）
 * - transport.ts 浏览器代理 / APK 原生桥 / 注入 fetch
 * - generate.ts  批量生成（并发 3、修复重试、429 退避、取消、成本上限）
 * - targets.ts   生成范围与排除（复用 data 层查询）
 * - settings.ts  ai.* 设置读写、key 掩码/导出脱敏
 *
 * 隐私：`ai.apiKey` 仅本机；本模块任何日志/错误/导出上下文都不含 key（用 sanitize/redact）。
 */

export type {
  AiConfig,
  AiError,
  AiErrorCode,
  AiProviderId,
  AiTransport,
  ContentKind,
  CoreSense,
  GenerateRequest,
  GenerateResponse,
  GenerateResult,
  GenerateTarget,
  GenerationKind,
  MeaningMapEntry,
  PackExample,
  PackItemV1,
  PackMnemonic,
  PackPhrase,
  SenseConfidence,
  SingleContentKind,
  TokenUsage,
} from './types'
export { targetKey } from './types'

export {
  AI_DEFAULT_TIMEOUT_MS,
  AI_MAX_RESPONSE_BYTES,
  AI_PROXY_DEFAULT_URL,
  AiNetworkError,
  AiTimeoutError,
  createAiHttpClient,
  createFetchHttpClient,
  createNativeHttpClient,
  createProxyHttpClient,
  isNativeAiAvailable,
  resolveTransport,
} from './transport'
export type { AiApiBridge, AiApiBridgeResult, AiHttpClient, AiHttpRequest, AiHttpResponse } from './transport'

export {
  AiRequestError,
  buildChatUrl,
  classifyHttpStatus,
  createLlmProvider,
  parseChatResponse,
  sanitizeSnippet,
} from './provider'
export type { ChatBody, ChatMessage, ChatResponse, CreateLlmProviderOptions, LlmProvider } from './provider'

export {
  AI_MNEMONIC_TYPE_MAP,
  CONTENT_LIMITS,
  MNEMONIC_TYPES,
  PACK_ITEMS_JSON_SCHEMA,
  PROMPT_VERSION,
  PROMPT_VERSION_V3,
  PROMPT_VERSION_V4,
  SEMANTICS_JSON_SCHEMA,
  buildRepairPrompt,
  buildSemanticsRepairPromptV3,
  buildSemanticsRepairPromptV4,
  buildSystemPrompt,
  buildSystemPromptV3,
  buildSystemPromptV4,
  buildUserPrompt,
  buildUserPromptV3,
  buildUserPromptV4,
  toCoreMnemonicType,
} from './prompts'
export type { BuildUserPromptOptions, RawPackItem, SemanticsPromptTarget } from './prompts'

export {
  DEFAULT_MODEL_PRICE,
  INPUT_TOKENS_BASE,
  INPUT_TOKENS_PER_TARGET,
  MODEL_PRICES,
  OUTPUT_TOKENS_PER_ITEM,
  SEMANTICS_OUTPUT_TOKENS,
  addUsage,
  emptyUsage,
  estimateBatchCost,
  estimateBatchTokens,
  estimateCost,
  estimateTextTokens,
  formatCostYuan,
} from './cost'
export type { ModelPrice } from './cost'

export {
  MAX_CONCURRENCY,
  MAX_REPAIR_RETRIES,
  RATE_LIMIT_BACKOFF_MS,
  SERVER_BACKOFF_MS,
  coreSenseSchema,
  extractJsonObject,
  generateItems,
  makeAiError,
  meaningMapEntrySchema,
  packExampleSchema,
  packItemSchema,
  packItemsResponseSchema,
  packMnemonicSchema,
  packPhraseSchema,
  aggregateSemanticsLabels,
  normalizeCoreSenseLabel,
  selfMeaningSemanticsItem,
  semanticsItemSchema,
  semanticsMeaningEntrySchema,
  semanticsMeaningItemSchema,
  semanticsMeaningsResponseSchema,
  semanticsResponseSchema,
  stripCodeFence,
  validateGeneratedItems,
  validateSemanticsItems,
  validateSemanticsV4Items,
} from './generate'
export type {
  GenerateDeps,
  PackItemsResponse,
  SemanticsAggregateResult,
  SemanticsMeaningEntry,
  SemanticsMeaningItem,
  SemanticsValidateTarget,
  SleepFn,
} from './generate'

export {
  addRejectedTargetKeys,
  buildGenerateTargets,
  clearRejectedTargetKeys,
  getRejectedTargetKeys,
  selectGenerateTargets,
} from './targets'
export type { BuildTargetsOptions, GenerateScope, TargetSourceWord } from './targets'

export {
  AI_SETTING_KEYS,
  DEFAULT_AI_CONFIG,
  clearAiApiKey,
  getSessionApiKey,
  loadAiConfig,
  loadAiSettings,
  maskApiKey,
  redactAiConfig,
  saveAiConfig,
  saveAiSettings,
  setSessionApiKey,
} from './settings'
export type { AiSettingsState, SaveAiConfigOptions, SaveAiSettingsOptions } from './settings'

export {
  generateDerivationMap,
  validateDerivationMapDraft,
  type DerivationMapDraft,
  type DerivationMapResult,
  type GenerateDerivationMapOptions,
} from './derivation-map'
export type { DerivationMapSource } from './prompts'

export {
  DERIVATION_BATCH_MAX_ITEMS,
  generateDerivationMapsBatch,
  listDerivationBatchCandidates,
  type DerivationBatchCandidate,
  type DerivationBatchFailure,
  type DerivationBatchItem,
  type DerivationBatchOptions,
  type DerivationBatchProgress,
  type DerivationBatchResult,
  type DerivationBatchSkipped,
  type ListDerivationCandidatesOptions,
  type ListDerivationCandidatesResult,
} from './derivation-batch'

export { generateRootMnemonic, validateRootMnemonicDraft } from './root-mnemonic'
export type { RootMnemonicGenerateResult, GenerateRootMnemonicOptions } from './root-mnemonic'
export { generateRareMeanings, generateRareMeaningsBatch, validateRareMeaningsDraft } from './rare-meanings'
export {
  generateMultiObject,
  parseMultiObjectResponse,
  buildMultiObjectSystemPrompt,
  buildMultiObjectUserPrompt,
  clampMultiObjectSize,
  chunkMultiObjectSources,
  MULTI_OBJECT_DEFAULT_SIZE,
  MULTI_OBJECT_MAX_SIZE,
} from './multi-object'
export type {
  MultiObjectKind,
  MultiObjectSource,
  MultiObjectItem,
  MultiObjectGenerateResult,
  MultiObjectItemValidator,
  GenerateMultiObjectOptions,
} from './multi-object'
export {
  generateRootEtymology,
  generateRootEtymologyBatch,
  buildRootEtymologySystemPrompt,
  buildRootEtymologyUserPrompt,
  toRootEtymologyPromptSource,
  ROOT_ETYMOLOGY_PROMPT_VERSION,
} from './root-etymology'
export type {
  RareMeaningsGenerateResult,
  RareMeaningsBatchItemResult,
  GenerateRareMeaningsOptions,
  GenerateRareMeaningsBatchOptions,
} from './rare-meanings'

export { generateSenseMnemonic, generateSenseMnemonicBatch, validateSenseMnemonicDraft } from './sense-mnemonic'
export type {
  SenseMnemonicGenerateResult,
  SenseMnemonicBatchItemResult,
  SenseMnemonicBatchProgress,
  SenseMnemonicBatchResult,
  GenerateSenseMnemonicOptions,
  GenerateSenseMnemonicBatchOptions,
  SenseMnemonicPromptSource,
} from './sense-mnemonic'

export { generateCoreSenseExamples, generateCoreSensePhrases } from './core-sense-content'
export type {
  CoreSenseExamplesResult,
  CoreSensePhrasesResult,
  CoreSenseExamplesPromptSource,
  CoreSensePhrasesPromptSource,
} from './core-sense-content'

export { generateCoreSenseOverview, validateCoreSenseOverviewDraft } from './core-sense-overview'
export type {
  CoreSenseOverviewResult,
  GenerateCoreSenseOverviewOptions,
  CoreSenseOverviewPromptSource,
} from './core-sense-overview'

/* ---------- 0.20.0：词根缀树 AI 含义整理（简化/去重/统一措辞） ---------- */
export {
  ROOT_AFFIX_TREE_PROMPT_VERSION,
  ROOT_AFFIX_MAX_MEANINGS,
  ROOT_AFFIX_MAX_MEANING_CHARS,
  buildRootAffixTreeSystemPrompt,
  buildRootAffixTreeUserPrompt,
  validateRootAffixMeaningsDraft,
  generateRootAffixMeanings,
  simplifyRootAffixTreeBatch,
} from './root-affix-tree'
export type {
  RootAffixMeaningSimplifyInput,
  GenerateRootAffixMeaningsOptions,
  RootAffixMeaningsGenerateResult,
  RootAffixMeaningsBatchItemResult,
  SimplifyRootAffixTreeBatchOptions,
  SimplifyRootAffixTreeBatchResult,
} from './root-affix-tree'

/* ---------- 0.20.0：词根缀树 AI 整理编排（树 → AI → 写 override） ---------- */
export { simplifyRootAffixTree } from './root-affix-tree-runner'
export type {
  SimplifyRootAffixTreeOptions,
  SimplifyRootAffixTreeResult,
} from './root-affix-tree-runner'

/* ---------- 0.20.0：词根缀树「AI 生成词源」编排（缺词源的词批量生成） ---------- */
export { generateRootAffixTreeEtymology } from './root-affix-tree-generate-runner'
export type {
  RootAffixTreeGenerateWordInput,
  GenerateRootAffixTreeEtymologyOptions,
  GenerateRootAffixTreeEtymologyResult,
} from './root-affix-tree-generate-runner'

/* ---------- 0.23.0：一键标 nc（依据生成元 + 例句语境能否推断出具体含义） ---------- */
export { generateNcMark, validateNcDraft, validateNcItems } from './nc'
export type { NcMarkResult, NcMarkJudgement, GenerateNcOptions, NcPromptSource } from './nc'
export { PROMPT_VERSION_NC, buildNcSystemPrompt, buildNcUserPrompt } from './prompts'
