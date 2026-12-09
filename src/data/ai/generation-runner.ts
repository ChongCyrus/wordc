/** 0.6.2：多类型统一 runner——按 job.targets 的 kind 顺序处理全部目标，不在第一类型后提前完成 */
import type { AiConfig } from './types'
import type { LlmProvider } from './provider'
import type { MultiObjectSource, MultiObjectItem } from './multi-object'
import { generateMultiObject, chunkMultiObjectSources } from './multi-object'
import { MULTI_OBJECT_ADAPTERS, type MultiObjectAdapterKind } from './multi-object-adapters'
import { estimateCost } from './cost'
import { getDb } from '../db'
import { getEffectiveContent } from '../packs.repo'
import {
  appendGenerationJobFailed,
  appendGenerationJobBatch,
  getGenerationJob,
  getGenerationJobStatus,
  updateGenerationJob,
  type GenerationJob,
  type GenerationJobTarget,
} from '../generation-jobs'

export interface RunGenerationJobOptions {
  jobId: string
  config: AiConfig
  batchSize?: number
  concurrency?: number
  deps?: { provider?: LlmProvider; fetchImpl?: typeof fetch; signal?: AbortSignal }
  /**
   * 2026-12-08：是否生成即写库。
   * 默认 false（两阶段：先生成，用户在任务详情页筛选后应用）。
   * true 时保持旧行为，仅建议给「不想逐条核对」的场景。
   */
  autoApply?: boolean
  /**
   * 2026-12-08 用户要求：失败项**在原任务内重试**，不新建任务。
   * 传入失败目标的 targetKey 列表时，本次只跑这些目标（忽略 cursor 推进）；
   * 不传 = 正常按 cursor 续跑。
   */
  retryTargetKeys?: readonly string[]
}

export interface RunGenerationJobResult {
  items: Array<MultiObjectItem<unknown> & { kind: MultiObjectAdapterKind; targetKey: string }>
  usage: { input: number; output: number; total: number }
  costYuan: number
  fallbackCount: number
  processed: number
  total: number
  status: GenerationJob['status']
}

function targetKeyOf(kind: string, target: GenerationJobTarget): string {
  const context = target.context ?? {}
  if (target.targetKey) return target.targetKey
  const meaningIndex = typeof target.meaningIndex === 'number' ? target.meaningIndex : typeof context.meaningIndex === 'number' ? context.meaningIndex : undefined
  const coreSenseIndex =
    typeof target.coreSenseIndex === 'number' ? target.coreSenseIndex : typeof context.coreSenseIndex === 'number' ? context.coreSenseIndex : undefined
  const suffix = meaningIndex != null ? `#m${meaningIndex}` : coreSenseIndex != null ? `#c${coreSenseIndex}` : ''
  return `${kind}:${target.wordId}${suffix}`
}

async function buildSource(
  target: GenerationJobTarget,
  targetKey: string,
  jobKind?: string,
): Promise<MultiObjectSource> {
  const kind = target.kind ?? jobKind

  const context: Record<string, unknown> = { ...(target.context ?? {}) }
  if (!Array.isArray(context.meanings) || !Array.isArray(context.coreSenses)) {
    try {
      const word = await getDb().words.get(target.wordId)
      if (word) {
        if (!Array.isArray(context.meanings)) {
          // 0.22.0/0.23.0：引申图 AI / 一键标 nc 默认排除「不常考」含义（设置关闭时全量）
          if (kind === 'derivation' || kind === 'nc') {
            let excludeRare = true
            try {
              const { getSettings } = await import('../settings.repo')
              excludeRare = (await getSettings())['derivation.excludeRareMeanings'] !== false
            } catch {
              excludeRare = true
            }
            const { derivationMeaningsOf } = await import('../derivation-map')
            context.meanings = derivationMeaningsOf(word, { excludeRare }).meanings.map((meaning) => ({
              // index 保留原始序号（1 起），供 AI lines.meaningIndexes 对回原词含义
              index: meaning.index,
              id: word.meanings[meaning.index - 1]?.id ?? '',
              cn: meaning.cn,
              pos: meaning.pos,
            }))
          } else {
            context.meanings = word.meanings.map((meaning) => ({ id: meaning.id, cn: meaning.cn, pos: meaning.pos }))
          }
        }
        if (!Array.isArray(context.coreSenses)) {
          const effective = await getEffectiveContent(target.wordId).catch(() => null)
          context.coreSenses = effective?.coreSenses ?? []
        }
      }
    } catch {
      /* 缺上下文时由适配器兜底 */
    }
  }
  // 0.23.0：nc 需要「生成元/引申图文字」；缺 context 时从 DB 补（无引申图的词由适配器报错）
  if (kind === 'nc' && !(typeof context.rootLabel === 'string' && context.rootLabel.trim())) {
    try {
      const word = await getDb().words.get(target.wordId)
      const { ncRootSourceOf } = await import('../nc')
      // 0.23.2：默认只发「生成元」那一段；是否连推导段落一起发由设置控制
      let includeDetail = false
      try {
        const { getSettings } = await import('../settings.repo')
        includeDetail = (await getSettings())['derivation.ncSendDerivationDetail'] === true
      } catch {
        includeDetail = false
      }
      const root = ncRootSourceOf(word?.derivationMap, { includeDerivationDetail: includeDetail })
      if (root) {
        context.rootLabel = root.rootLabel
        if (root.firstParagraph) context.rootFirstParagraph = root.firstParagraph
        if (root.text) context.rootText = root.text
      }
    } catch {
      /* 缺生成元 → 适配器抛错，记为该条失败 */
    }
  }
  return { wordId: target.wordId, headword: target.headword ?? target.wordId, targetKey, context }
}

/**
 * 统一多类型 runner：
 * - 按 job.kinds / config.kinds / target.kind 顺序分组，处理全部 remaining targets；
 * - cursor 只在全部目标处理完后设为 targets.length；中途不 completed；
 * - results 按 targetKey（kind:wordId#meaning/core）去重，允许同词多类型；
 * - 预算超限 paused、取消 canceled、逐条失败 failed 记录。
 */
export async function runGenerationJob(opts: RunGenerationJobOptions): Promise<RunGenerationJobResult> {
  const job = await getGenerationJob(opts.jobId)
  if (!job) throw new Error(`生成任务不存在：${opts.jobId}`)
  const targets = job.targets ?? []
  const initialCursor = Math.max(0, Math.min(job.cursor, targets.length))
  /*
   * 2026-12-08：失败重试走「原任务内重跑子集」，
   * 不再复制新任务（用户明确要求：不想多出一个任务）。
   */
  const retryOnly = opts.retryTargetKeys && opts.retryTargetKeys.length > 0
    ? new Set(opts.retryTargetKeys)
    : null
  const remaining = retryOnly
    ? targets.filter((t) => retryOnly.has(targetKeyOf(t.kind ?? job.kind, t)))
    : targets.slice(initialCursor)
  const configKinds = Array.isArray(job.config?.kinds) ? (job.config.kinds as string[]) : []
  const order: string[] = [...new Set([...configKinds, ...remaining.map((target) => target.kind ?? job.kind)])]
  const batchSize = Math.max(1, Math.min(50, Math.floor(opts.batchSize ?? job.batchSize ?? job.config?.batchSize as number ?? 5)))
  const concurrency = Math.max(1, Math.min(8, Math.floor(opts.concurrency ?? job.concurrency ?? 2)))
  await updateGenerationJob(job.id, { status: 'running', batchSize, concurrency, cursor: initialCursor })
  /*
   * 2026-12-09 性能诊断埋点（用户反馈「并发 8 和 1 一样慢」）：
   * 记录每次请求的耗时、是否回退、当时在飞数，任务结束后写回 job.perfDiag。
   */
  const perfDiag: NonNullable<GenerationJob['perfDiag']> = {
    peakInFlight: 0,
    mainCalls: 0,
    fallbackCalls: 0,
    samples: [] as Array<{ ms: number; fallback: boolean; inFlight: number; items: number }>,
    note: '',
  }
  const writePerfDiag = async () => {
    try {
      perfDiag.samples = perfDiag.samples.slice(0, 200)
      await updateGenerationJob(job.id, { perfDiag } as never)
    } catch {
      /* 诊断写入失败不影响任务 */
    }
  }
  const items: RunGenerationJobResult['items'] = []
  let usage = { input: 0, output: 0, total: 0 }
  let costYuan = 0
  let fallbackCount = 0
  let processed = 0
  let paused = false
  let canceled = false
  const seen = new Set(
    (job.results ?? []).map((result) => result.targetKey ?? result.wordId ?? '').filter(Boolean),
  )
  const runKind = async (kind: string) => {
    const kindTargets = remaining.filter((target) => (target.kind ?? job.kind) === kind)
    if (kindTargets.length === 0) return
    const adapter = MULTI_OBJECT_ADAPTERS[kind as MultiObjectAdapterKind]
    if (!adapter) {
      for (const target of kindTargets) {
        await appendGenerationJobFailed(job.id, { wordId: target.wordId, message: `未知生成类型：${kind}` })
        processed += 1
      }
      return
    }
    /*
     * 2026-12-09 性能修复（用户第三次反馈「并发没起效、极其慢」）：
     *
     * 这里原来**串行** `for (const target) await buildSource(...)`——
     * 每个词都要查一次 DB（部分还要读设置），254 个词就是 254 次串行原生桥往返，
     * 在 AI 请求开始前就先卡住一两分钟。这才是「并发 8 也没用」的真正主因：
     * 瓶颈不在请求侧，而在准备阶段。
     *
     * 现在按有限并发（与请求并发同量级，上限 8）并行构建 sources，
     * 结果**按原顺序**落位，保证 targetByKey / chunks 顺序不变。
     */
    const buildStartedAt = Date.now()
    const targetByKey = new Map<string, GenerationJobTarget>()
    const sources: MultiObjectSource[] = new Array(kindTargets.length)
    const BUILD_CONCURRENCY = Math.max(1, Math.min(8, concurrency))
    let buildCursor = 0
    const buildWorker = async () => {
      while (true) {
        const index = buildCursor
        buildCursor += 1
        if (index >= kindTargets.length) return
        const target = kindTargets[index]!
        const key = targetKeyOf(kind, target)
        targetByKey.set(key, target)
        sources[index] = await buildSource(target, key, job.kind)
      }
    }
    await Promise.all(
      Array.from({ length: Math.min(BUILD_CONCURRENCY, kindTargets.length) }, () => buildWorker()),
    )
    perfDiag.buildMs = (perfDiag.buildMs ?? 0) + (Date.now() - buildStartedAt)
    const chunks = chunkMultiObjectSources(sources, batchSize)
    let cursor = 0
    /*
     * 2026-12-09 修复（用户报障：暂停后进度仍在增长）：
     *
     * 上一版为省 DB 读把暂停检查改成「每 2 块查一次」，而且 pollTick 是
     * **所有 worker 共享的公共变量**（不是每个 worker 自己的计数器）——
     * 8 个 worker 互相抢推进 pollTick，导致检查时机完全不可控，
     * 暂停后仍会继续跑很多块。
     *
     * 现在：**每轮都用轻量查询检查**（getGenerationJobStatus 只取 status 字段，
     * 不再读出全部任务的 results/payload），既及时又便宜。
     */
    let inFlight = 0
    const worker = async () => {
      while (true) {
        if (opts.deps?.signal?.aborted) {
          canceled = true
          return
        }
        const current = await getGenerationJobStatus(job.id)
        if (current === 'paused') {
          paused = true
          return
        }
        if (current === 'canceled') {
          canceled = true
          return
        }
        const index = cursor
        cursor += 1
        if (index >= chunks.length) return
        const chunk = chunks[index]!
        // 2026-12-09 诊断：统计在飞请求与单次耗时
        inFlight += 1
        if (inFlight > perfDiag.peakInFlight) perfDiag.peakInFlight = inFlight
        const requestStartedAt = Date.now()
        const chunkResult = await generateMultiObject(kind as MultiObjectAdapterKind, chunk, opts.config, {
          ...(opts.deps?.provider ? { provider: opts.deps.provider } : {}),
          ...(opts.deps?.fetchImpl ? { fetchImpl: opts.deps.fetchImpl } : {}),
          ...(opts.deps?.signal ? { signal: opts.deps.signal } : {}),
          batchSize,
          validateItem: adapter.validateItem,
          fallbackSingle: (source, signal) =>
            adapter.fallbackSingle(source, signal, {
              ...(opts.deps ?? {}),
              config: opts.config,
            }),
        })
        inFlight -= 1
        perfDiag.mainCalls += 1
        perfDiag.fallbackCalls += chunkResult.fallbackCount
        perfDiag.samples.push({
          ms: Date.now() - requestStartedAt,
          fallback: chunkResult.fallbackCount > 0,
          inFlight,
          items: chunkResult.items.length,
        })
        fallbackCount += chunkResult.fallbackCount
        usage = {
          input: usage.input + chunkResult.usage.input,
          output: usage.output + chunkResult.usage.output,
          total: usage.total + chunkResult.usage.total,
        }
        costYuan = estimateCost(usage, opts.config.model)
        /*
         * 2026-12-09 性能修复（用户反馈「并发 8 与并发 1 无差别」）：
         * 原实现对**每个词**分别 appendGenerationJobResult / Failed，
         * 每次都是「读整条 job → 追加 → 写回」，SQLite 下走原生桥往返，
         * 且 results 越长写回越慢 → 8 个 worker 互相排队，并发收益被抵消。
         * 现改为**收集本块结果后一次读写**（appendGenerationJobBatch）。
         */
        const batchResults: GenerationJob['results'] = []
        const batchFailed: { wordId?: string; headword?: string; message: string; code?: string }[] = []
        for (const item of chunkResult.items) {
          const targetKey = item.targetKey ?? `${kind}:${item.wordId}`
          const target = targetByKey.get(targetKey)
          items.push({ ...item, kind: kind as MultiObjectAdapterKind, targetKey })
          processed += 1
          if (item.error) {
            batchFailed.push({ wordId: item.wordId, message: item.error, code: kind })
          } else if (!seen.has(targetKey)) {
            seen.add(targetKey)
            /*
             * 两阶段：生成只产结果，应用由用户在任务详情页触发（rare-meanings）；
             * nc 自 0.23.0 起仍是「生成即写回」，由适配器 autoApplyByDefault 声明。
             */
            let appliedInfo: { applied?: boolean; appliedAt?: number; appliedAdded?: number } = {}
            const shouldAutoApply =
              opts.autoApply !== undefined ? opts.autoApply : adapter.autoApplyByDefault === true
            if (shouldAutoApply && adapter.applyItem) {
              try {
                await adapter.applyItem(sources.find((entry) => entry.targetKey === targetKey) ?? {
                  wordId: item.wordId,
                  headword: target?.headword ?? item.wordId,
                  targetKey,
                }, item.payload)
                appliedInfo = { applied: true, appliedAt: Date.now() }
              } catch (error) {
                batchFailed.push({
                  wordId: item.wordId,
                  message: error instanceof Error ? error.message : '写回失败',
                  code: kind,
                })
              }
            }
            batchResults.push({
              wordId: item.wordId,
              headword: target?.headword,
              kind,
              at: Date.now(),
              targetKey,
              // 保存生成内容本体：任务详情页要展示，应用时要按它写库
              payload: item.payload,
              ...appliedInfo,
            })
          }
        }
        await appendGenerationJobBatch(job.id, {
          results: batchResults,
          failed: batchFailed,
          cursor: Math.min(targets.length, initialCursor + processed),
        })
        if (opts.config.maxCostPerRun > 0 && costYuan > opts.config.maxCostPerRun) {
          throw new Error(`AI_COST_LIMIT：本任务已用 ¥${costYuan.toFixed(3)}，超过上限 ¥${opts.config.maxCostPerRun.toFixed(3)}`)
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(concurrency, chunks.length) }, () => worker()))
  }
  try {
    for (const kind of order) {
      if (paused || canceled) break
      await runKind(kind)
    }
    const failedCount = items.filter((item) => item.error).length
    const allDone = initialCursor + processed >= targets.length
    const status: GenerationJob['status'] = canceled
      ? 'canceled'
      : paused
        ? 'paused'
        : allDone
          ? failedCount === items.length && items.length > 0
            ? 'failed'
            : 'completed'
          : 'failed'
    await updateGenerationJob(job.id, {
      status,
      cursor: status === 'completed' || status === 'failed' ? targets.length : Math.min(targets.length, initialCursor + processed),
      batchSize,
      concurrency,
      budget: { ...(opts.config.maxCostPerRun > 0 ? { maxCostPerRun: opts.config.maxCostPerRun } : {}), spentYuan: costYuan },
    })
    // 2026-12-09：诊断数据（用于定位「并发不生效/极慢」）
    const slowest = [...perfDiag.samples].sort((a, b) => b.ms - a.ms)[0]
    perfDiag.note = slowest
      ? `最慢单请求 ${slowest.ms}ms（${slowest.items} 项，${slowest.fallback ? '含回退' : '无回退'}）；` +
        `平均 ${Math.round(perfDiag.samples.reduce((n, s) => n + s.ms, 0) / perfDiag.samples.length)}ms`
      : '无请求'
    await writePerfDiag()
    return {
      items,
      usage,
      costYuan,
      fallbackCount,
      processed: status === 'completed' ? targets.length : initialCursor + processed,
      total: targets.length,
      status,
    }
  } catch (error) {
    // 2026-12-09：异常也写诊断，便于排查「为什么慢/为什么失败」
    perfDiag.note = `异常中止：${error instanceof Error ? error.message : String(error)}`
    await writePerfDiag()
    const latest = await getGenerationJob(job.id)
    const pausedNow = latest?.status === 'paused'
    await updateGenerationJob(job.id, {
      status: pausedNow ? 'paused' : opts.deps?.signal?.aborted ? 'canceled' : 'failed',
      error: error instanceof Error ? error.message : String(error),
      cursor: Math.min(targets.length, initialCursor + processed),
      batchSize,
      concurrency,
      budget: { ...(opts.config.maxCostPerRun > 0 ? { maxCostPerRun: opts.config.maxCostPerRun } : {}), spentYuan: costYuan },
    })
    throw error
  }
}
