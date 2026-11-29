/**
 * 0.20.0：词根缀树「AI 生成词源」数据侧编排（无 React）。
 *
 * 需求 8 的 AI 部分分两块：
 * - 「AI 简化/去重/覆盖含义」→ `simplifyRootAffixTree`（已存在，走 override 存储）；
 * - 「AI 生成」→ 本模块：对**缺 rootEtymology 的词**批量生成词源分解并保存，
 *   之后调用方重新 `buildRootAffixTree` 即可让新词源进入树。
 *
 * 复用既有基础设施（不重复实现 AI 协议）：
 * - `generateRootEtymologyBatch`：并发池 + 单条失败隔离 + usage/costYuan；
 * - `applyRootEtymologyResults`：保留 manual、成功词 stamp checkedAt/version、空 parts 只记 checkedAt。
 *
 * 安全/纪律：
 * - 未配置 API Key 时**不发任何请求**，返回 ok:false + 明确 error（UI 引导去设置）；
 * - manual 词源永远跳过（即使 overwriteUnchecked=true），不覆盖用户手改；
 * - 单条失败不影响其它词（逐项隔离），失败数在 failed 里体现；
 * - 成本上限超出时返回明确 error，但**已生成并保存的保留**（不因超预算回滚）；
 * - 只读调用方传入的词集（不自己查 DB 选词），不写日志/不外发 key。
 */
import { loadAiConfig } from './settings'
import { estimateCost, emptyUsage } from './cost'
import { generateRootEtymologyBatch, type RootEtymologyPromptSource } from './root-etymology'
import { applyRootEtymologyResults } from '../root-etymology'
import { getDb } from '../db'
import type { LlmProvider } from './provider'
import type { AiConfig, TokenUsage } from './types'

/**
 * 参与生成的词（调用方传入，通常来自词库筛选 / 当日单词 / 全部词）。
 *
 * `meanings` 故意用宽松结构（`{cn, pos?}`）：既接受完整 `Meaning[]`，也接受只有释义的轻量对象；
 * `rootEtymology` / `rootEtymologyCheckedAt` 用于过滤（已有词源或已检查过的不重复花钱）。
 */
export interface RootAffixTreeGenerateWordInput {
  id: string
  headword: string
  meanings: Array<{ cn: string; pos?: string }>
  coreSenses?: Array<{ index: number; label: string; note?: string }>
  /** 已有词源（manual 永远跳过；ai/其它默认跳过，可用 overwriteUnchecked 重生成） */
  rootEtymology?: { source?: string; parts?: unknown[] } | null
  /** 之前已检查过但结果为空（无法确认）的词：默认跳过，避免重复花钱 */
  rootEtymologyCheckedAt?: number | null
}

export interface GenerateRootAffixTreeEtymologyOptions {
  /** provider 配置；缺省从 settings 读取（`loadAiConfig`） */
  config?: AiConfig
  /** 测试注入 */
  provider?: LlmProvider
  signal?: AbortSignal
  /** 本次最多生成多少个词（默认 50；0 视为不限制，但建议显式传值） */
  maxWords?: number
  /** 并发 1..3，默认 2 */
  concurrency?: number
  /** 本次运行成本上限（元；0=不限）；超出后返回明确 error，已保存的保留 */
  maxCost?: number
  /**
   * 是否重生成「已有非 manual 词源」/「已检查但结果为空」的词。
   * 默认 false（skippedExisting 计数）；manual 永远跳过。
   */
  overwriteUnchecked?: boolean
  /** 进度回调（done/total/wordId/ok），由批量生成器逐条回报 */
  onProgress?: (progress: { done: number; total: number; wordId: string; ok: boolean }) => void
}

export interface GenerateRootAffixTreeEtymologyResult {
  ok: boolean
  error?: string
  /** 实际送去 AI 的词数（过滤 + maxWords 截断后） */
  requested: number
  /** 拿到非空词源分解（parts 非空）的词数 */
  generated: number
  /** AI 明确「无法确认」的词数（空 parts，只 stamp checkedAt，不写空结构） */
  empty: number
  /** 失败词数（生成失败 + 保存失败） */
  failed: number
  /** 实际写入非空词源的词数（≤ generated；保存失败会体现在 failed） */
  saved: number
  /** 已有词源（非 manual）/ 已检查过而跳过的词数 */
  skippedExisting: number
  /** manual 词源、被保护而跳过的词数 */
  skippedManual: number
  usage: TokenUsage
  /** 按配置模型估算的成本（元） */
  costYuan: number
}

const DEFAULT_MAX_WORDS = 50
const DEFAULT_CONCURRENCY = 2

function zeroResult(overrides: Partial<GenerateRootAffixTreeEtymologyResult> = {}): GenerateRootAffixTreeEtymologyResult {
  return {
    ok: false,
    requested: 0,
    generated: 0,
    empty: 0,
    failed: 0,
    saved: 0,
    skippedExisting: 0,
    skippedManual: 0,
    usage: emptyUsage(),
    costYuan: 0,
    ...overrides,
  }
}

function toPromptSource(word: RootAffixTreeGenerateWordInput): RootEtymologyPromptSource {
  // 不复用 toRootEtymologyPromptSource：它要求完整 `Meaning[]`（带 id），
  // 而本模块入参是更宽松的 `{cn, pos?}`；这里按同一口径手工构造，避免无谓的 id 伪造。
  const coreSenses = word.coreSenses?.filter((sense) => sense && Number.isFinite(sense.index) && sense.label) ?? []
  return {
    wordId: word.id,
    headword: word.headword,
    meanings: word.meanings
      .filter((meaning) => meaning && String(meaning.cn ?? '').trim())
      .map((meaning) => ({ cn: meaning.cn, ...(meaning.pos ? { pos: meaning.pos } : {}) })),
    ...(coreSenses.length > 0 ? { coreSenses } : {}),
  }
}

/**
 * 对缺词源的词批量 AI 生成词源分解并保存。
 *
 * 流程：过滤（manual/已有/已检查）→ 截断 maxWords → 批量生成 → 映射为 apply 项 → 批量保存 → 汇总。
 * 空结果（AI 明确无法确认）只 stamp checkedAt，不写空 parts 结构。
 */
export async function generateRootAffixTreeEtymology(
  words: RootAffixTreeGenerateWordInput[],
  options: GenerateRootAffixTreeEtymologyOptions = {},
): Promise<GenerateRootAffixTreeEtymologyResult> {
  const list = Array.isArray(words) ? words : []
  const overwriteUnchecked = options.overwriteUnchecked === true

  // 1) 过滤：manual 永远跳过；已有非 manual 词源 / 已检查过（空结果）默认跳过。
  //    过滤以 **DB 当前状态** 为准（调用方可能传入生成前的旧列表；以 DB 为准可避免重复花钱）。
  const db = getDb()
  const targets: RootAffixTreeGenerateWordInput[] = []
  let skippedExisting = 0
  let skippedManual = 0
  for (const word of list) {
    if (!word || typeof word !== 'object') continue
    const wordId = String(word.id ?? '').trim()
    if (!wordId) continue
    const row = await db.words.get(wordId)
    if (!row) continue
    const etymology = row.rootEtymology
    if (etymology?.source === 'manual') {
      skippedManual += 1
      continue
    }
    const hasEtymology = Boolean(etymology)
    const checkedBefore = Number.isFinite(Number(row.rootEtymologyCheckedAt)) && Number(row.rootEtymologyCheckedAt) > 0
    if ((hasEtymology || checkedBefore) && !overwriteUnchecked) {
      skippedExisting += 1
      continue
    }
    targets.push({ ...word, headword: row.headword || word.headword, meanings: row.meanings?.map((m) => ({ cn: m.cn, ...(m.pos ? { pos: m.pos } : {}) })) ?? word.meanings })
  }

  // 2) maxWords 截断（默认 50；0 表示不限制）
  const rawMax = Number(options.maxWords ?? DEFAULT_MAX_WORDS)
  const maxWords = Number.isFinite(rawMax) ? Math.max(0, Math.floor(rawMax)) : DEFAULT_MAX_WORDS
  const selected = maxWords > 0 ? targets.slice(0, maxWords) : targets

  // 3) 配置 / Key 校验：没有 Key 不发请求
  let config: AiConfig
  try {
    config = options.config ?? (await loadAiConfig())
  } catch (error) {
    return zeroResult({
      error: `读取 AI 配置失败：${error instanceof Error ? error.message : String(error)}`,
      skippedExisting,
      skippedManual,
    })
  }
  if (!config.apiKey || !config.apiKey.trim()) {
    return zeroResult({
      error: '未配置 AI API Key，请先到 我的 → 设置 → AI 填写',
      skippedExisting,
      skippedManual,
    })
  }

  if (selected.length === 0) {
    // 没有可生成的词：不是错误（全部被过滤掉），也不发请求
    return zeroResult({ ok: true, skippedExisting, skippedManual })
  }

  const sources = selected.map(toPromptSource)
  const concurrency = Math.max(1, Math.min(3, Math.floor(options.concurrency ?? DEFAULT_CONCURRENCY)))

  // 4) 批量生成（并发池 + 单条失败隔离 + usage 记账）
  const batch = await generateRootEtymologyBatch(sources, config, {
    concurrency,
    ...(options.provider ? { provider: options.provider } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.onProgress ? { onProgress: options.onProgress } : {}),
  })

  // 5) 映射为 apply 项：error 透传；空 parts 只 stamp checkedAt（不写空结构）
  let generated = 0
  let empty = 0
  const applyItems = batch.results.map((item) => {
    if (item.error) return { wordId: item.source.wordId, error: item.error }
    const draft = item.draft
    if (!draft || draft.parts.length === 0) {
      empty += 1
      // 只传空 parts：saveRootEtymology 会走「只记录 checkedAt」分支，不写空词源结构
      return { wordId: item.source.wordId, parts: [] as unknown[] }
    }
    generated += 1
    return {
      wordId: item.source.wordId,
      parts: draft.parts,
      ...(draft.etymology ? { etymology: draft.etymology } : {}),
      ...(draft.composition ? { composition: draft.composition } : {}),
    }
  })

  // 6) 批量保存（apply 内部保留 manual；成功词 stamp checkedAt/version/model）
  const applied = await applyRootEtymologyResults(applyItems, { model: config.model })
  // 注意：applyItems 里已包含 batch 的 error 项（透传），apply 会把它们计入 failed；
  // 不要再用 batch.failed 相加，否则失败数翻倍。
  const failed = applied.failed.length
  const usage = batch.usage
  const costYuan = estimateCost(usage, config.model)

  // 7) 成本上限：超限返回明确 error，但已保存的保留（不回滚）
  const rawMaxCost = Number(options.maxCost ?? 0)
  const maxCost = Number.isFinite(rawMaxCost) ? Math.max(0, rawMaxCost) : 0
  const budgetExceeded = maxCost > 0 && costYuan > maxCost

  const base = {
    requested: selected.length,
    generated,
    empty,
    failed,
    saved: applied.saved,
    skippedExisting: skippedExisting + applied.skippedManual,
    skippedManual,
    usage,
    costYuan,
  }
  if (budgetExceeded) {
    return {
      ok: false,
      error: `本次 AI 成本 ¥${costYuan.toFixed(3)} 超过上限 ¥${maxCost.toFixed(2)}（已生成的词源已保存，可继续或调高上限）`,
      ...base,
    }
  }
  if (failed > 0) {
    return { ok: false, error: `${failed} 个词生成/保存失败（其余已保存，可重试失败项）`, ...base }
  }
  return { ok: true, ...base }
}
