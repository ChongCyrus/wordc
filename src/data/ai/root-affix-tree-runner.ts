/**
 * 0.20.0：词根缀树「AI 简化/重新整理」编排（data 侧，无 React）。
 *
 * 一条链路：树节点 → collectRootAffixAiRequests → 批量 AI 整理 → 成功项写入 override 存储。
 * UI 只需要：拿树 + 进度回调 → 拿到结果后刷新树（override 会通过 loadRootAffixTreeOverrides 生效）。
 *
 * 安全/纪律：
 * - 未配置 API Key / AI 未开启时不发请求，返回 ok:false + 明确 error（由 UI 引导去设置）；
 * - 单条失败不影响其它条（逐项结果返回）；
 * - 成功项逐条 saveRootAffixTreeOverrides（sqlite 写源走 content_kv，失败不回滚已成功的，但返回 saved 数量；
 *   调用方可重试剩余项 —— 重试命中已有 override 时可用 skipExisting 跳过）；
 * - usage/cost 返回给 UI 记账，不写日志。
 */
import { loadAiConfig } from './settings'
import { estimateCost } from './cost'
import type { AiConfig, TokenUsage } from './types'
import type { LlmProvider } from './provider'
import {
  simplifyRootAffixTreeBatch,
  type RootAffixMeaningsBatchItemResult,
  type RootAffixMeaningSimplifyInput,
} from './root-affix-tree'
import {
  collectRootAffixAiRequests,
  type RootAffixTreeResult,
} from '../root-affix-tree'
import {
  loadRootAffixTreeOverrides,
  saveRootAffixTreeOverrides,
  type RootAffixTreeOverrideMap,
} from '../root-affix-tree-overrides'

export interface SimplifyRootAffixTreeOptions {
  /** provider 配置；缺省从 settings 读取（`loadAiConfig`） */
  config?: AiConfig
  /**
   * simplify（默认）：整理/去重已有合并含义；
   * generate：只看词根缀本身生成常见含义集（用于含义缺失/质量差）。
   */
  mode?: 'simplify' | 'generate'
  /** 只整理这些 key（`<type>:<text>`）；缺省整理全部节点 */
  keys?: string[]
  /** 已有 override 的节点是否跳过（默认 true，避免覆盖用户手改） */
  skipExisting?: boolean
  /** 并发 1..4，默认 2 */
  concurrency?: number
  /** 单次运行成本上限（元，0=不限）；超过后不再发起新请求，已成功的仍会保存 */
  maxCost?: number
  /** 进度回调（done/total）；返回 false 可中止后续请求 */
  onProgress?: (progress: { done: number; total: number; item: RootAffixMeaningsBatchItemResult }) => void | boolean
  /** 测试注入 */
  provider?: LlmProvider
  signal?: AbortSignal
}

export interface SimplifyRootAffixTreeResult {
  ok: boolean
  error?: string
  /** 逐项结果（成功项已写入 override） */
  results: RootAffixMeaningsBatchItemResult[]
  okCount: number
  failCount: number
  /** 实际写入 override 的条数 */
  saved: number
  usage: TokenUsage
  /** 按配置模型估算的成本（元） */
  cost: number
  /** 被跳过的节点（已有 override / 不在 keys 里） */
  skipped: number
}

const EMPTY_USAGE: TokenUsage = { input: 0, output: 0, total: 0 }

/**
 * 把树的全部/指定词根缀用 AI 重新整理含义集，并写入 override。
 * 返回逐项结果供 UI 展示（失败项可单独重试）。
 */
export async function simplifyRootAffixTree(
  tree: RootAffixTreeResult,
  options: SimplifyRootAffixTreeOptions = {},
): Promise<SimplifyRootAffixTreeResult> {
  if (!tree.ok || tree.groups.length === 0) {
    return { ok: false, error: '当前词集没有可整理的词根缀（没有词根词缀词源数据）', results: [], okCount: 0, failCount: 0, saved: 0, usage: EMPTY_USAGE, cost: 0, skipped: 0 }
  }
  let config: AiConfig
  try {
    config = options.config ?? (await loadAiConfig())
  } catch (error) {
    return { ok: false, error: `读取 AI 配置失败：${error instanceof Error ? error.message : String(error)}`, results: [], okCount: 0, failCount: 0, saved: 0, usage: EMPTY_USAGE, cost: 0, skipped: 0 }
  }
  if (!config.apiKey || !config.apiKey.trim()) {
    return { ok: false, error: '未配置 AI API Key，请先到 我的 → 设置 → AI 填写', results: [], okCount: 0, failCount: 0, saved: 0, usage: EMPTY_USAGE, cost: 0, skipped: 0 }
  }

  const mode = options.mode ?? 'simplify'
  const keyFilter = options.keys && options.keys.length > 0 ? new Set(options.keys) : null
  const skipExisting = options.skipExisting !== false
  const existing = skipExisting ? (await loadRootAffixTreeOverrides()).overrides : {}
  const requests: RootAffixMeaningSimplifyInput[] = []
  let skipped = 0
  for (const request of collectRootAffixAiRequests(tree)) {
    if (keyFilter && !keyFilter.has(request.key)) {
      skipped += 1
      continue
    }
    if (skipExisting && existing[request.key]) {
      skipped += 1
      continue
    }
    // simplify 模式必须有可整理的聚合含义；没有含义的节点交给 generate 模式
    if (mode === 'simplify' && request.meanings.length === 0) {
      skipped += 1
      continue
    }
    requests.push(request)
  }
  if (requests.length === 0) {
    return { ok: true, results: [], okCount: 0, failCount: 0, saved: 0, usage: EMPTY_USAGE, cost: 0, skipped }
  }

  const maxCost = Number.isFinite(options.maxCost) ? Math.max(0, Number(options.maxCost)) : 0
  // 进度回调返回 false → 中止后续请求（已发起的请求按 batch 语义正常结束）
  const controller = new AbortController()
  if (options.signal) {
    if (options.signal.aborted) controller.abort()
    else options.signal.addEventListener('abort', () => controller.abort(), { once: true })
  }
  const batch = await simplifyRootAffixTreeBatch(requests, config, {
    mode,
    concurrency: options.concurrency,
    signal: controller.signal,
    ...(options.provider ? { provider: options.provider } : {}),
    onProgress: (done, total, item) => {
      const cont = options.onProgress?.({ done, total, item })
      if (cont === false) controller.abort()
    },
  })

  // 逐项写入 override（只写成功项；失败项留待重试）
  const overrideMap: RootAffixTreeOverrideMap = {}
  const requestByKey = new Map(requests.map((request) => [request.key, request]))
  for (const item of batch.results) {
    if (!item.ok || !item.meanings || item.meanings.length === 0) continue
    const request = requestByKey.get(item.key)
    if (!request) continue
    overrideMap[item.key] = {
      meanings: item.meanings,
      at: Date.now(),
      source: 'ai',
      model: config.model,
    }
  }
  let saved = 0
  if (Object.keys(overrideMap).length > 0) {
    const savedResult = await saveRootAffixTreeOverrides(overrideMap)
    if (!savedResult.ok) {
      return {
        ok: false,
        error: `AI 结果已生成，但保存 override 失败：${savedResult.error ?? '未知错误'}`,
        results: batch.results,
        okCount: batch.okCount,
        failCount: batch.failCount,
        saved: 0,
        usage: batch.usage,
        cost: estimateCost(batch.usage, config.model),
        skipped,
      }
    }
    saved = savedResult.written
  }
  const cost = estimateCost(batch.usage, config.model)
  const budgetExceeded = maxCost > 0 && cost > maxCost
  return {
    ok: batch.failCount === 0 && !budgetExceeded,
    ...(budgetExceeded ? { error: `本次 AI 成本 ¥${cost.toFixed(3)} 超过上限 ¥${maxCost.toFixed(2)}（结果已保存，可继续手动整理）` } : {}),
    results: batch.results,
    okCount: batch.okCount,
    failCount: batch.failCount,
    saved,
    usage: batch.usage,
    cost,
    skipped,
  }
}
