/**
 * 0.23.0：一键标 nc。
 *
 * 判定口径（用户给定，务必与 prompt 一致）：
 * 把引申图文字里的「本义/核心义」（生成元）代入真实阅读理解例句（尤其考研）后，
 * **不能**据例句环境推断出具体含义/指代的含义 c = nc；
 * 能由语境（搭配、作用/修饰对象）推断出来的 = 非 nc，不标。
 *
 * 前提：该词必须已有引申图（`Word.derivationMap` 至少有 rootLabel 或「本义/核心义」行）。
 * 结果只回 UI 预览，不自动保存；保存由调用方（注释面/批量）决定。
 *
 * v1.1（0.23.1）：prompt 改为「逐条构造例句 → 判定 + 理由」，并返回逐条明细，
 * 便于预览里给用户看「为什么标/不标」，也修正 v1.0 几乎不标的问题。
 */
import { PROMPT_VERSION_NC, buildNcSystemPrompt, buildNcUserPrompt, type NcPromptSource } from './prompts'
import { createLlmProvider, AiRequestError, type LlmProvider } from './provider'
import { extractJsonObject } from './generate'
import type { AiConfig, TokenUsage } from './types'

export type { NcPromptSource } from './prompts'

/** 单条判定明细（逐条给 UI 展示理由） */
export interface NcMarkJudgement {
  /** 候选含义序号（1 起，原始序号） */
  index: number
  nc: boolean
  /** 判定理由（nc=卡点；非 nc=收窄线索）；旧格式可能缺省 */
  reason?: string
  /** 模型构造的例句（可选） */
  exampleSentence?: string
}

export interface NcMarkResult {
  /** 属于 nc 的候选含义序号（1 起，来自输入；升序去重） */
  ncMeaningIndexes: number[]
  /** 逐条判定明细（只含本次候选；用于 UI 展示理由） */
  judgements: NcMarkJudgement[]
  usage: TokenUsage
  promptVersion: string
}

export interface GenerateNcOptions {
  provider?: LlmProvider
  signal?: AbortSignal
  fetchImpl?: typeof fetch
}

/**
 * 解析 v1.1 的 `items` 明细（校验 index 必须是候选、nc 为布尔、reason 可空）；
 * 没有任何 items 时返回空数组（由调用方决定是否回退旧字段）。
 */
export function validateNcItems(raw: unknown, allowedIndexes: readonly number[]): NcMarkJudgement[] {
  const obj = raw as { items?: unknown } | null | undefined
  const list = obj?.items
  if (!Array.isArray(list)) return []
  const allowed = new Set(allowedIndexes)
  const seen = new Set<number>()
  const out: NcMarkJudgement[] = []
  for (const entry of list) {
    const item = entry as { index?: unknown; nc?: unknown; reason?: unknown; exampleSentence?: unknown } | null
    const index = Number(item?.index)
    if (!Number.isInteger(index) || !allowed.has(index) || seen.has(index)) continue
    if (typeof item?.nc !== 'boolean') continue
    seen.add(index)
    const reason = typeof item.reason === 'string' ? item.reason.trim() : ''
    const exampleSentence = typeof item.exampleSentence === 'string' ? item.exampleSentence.trim() : ''
    out.push({
      index,
      nc: item.nc,
      ...(reason ? { reason } : {}),
      ...(exampleSentence ? { exampleSentence } : {}),
    } as NcMarkJudgement)
  }
  return out.sort((a, b) => a.index - b.index)
}

/** 兼容 v1.0 的 `ncMeaningIndexes`（旧输出/回退路径） */
export function validateNcDraft(raw: unknown, meaningCount: number): number[] {
  const obj = raw as { ncMeaningIndexes?: unknown } | null | undefined
  const list = obj?.ncMeaningIndexes
  if (!Array.isArray(list)) throw new AiRequestError('AI_FORMAT', 'AI 返回缺少 ncMeaningIndexes 数组')
  const count = Math.max(0, Math.floor(meaningCount))
  const indexes = list.map((value) => {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > count) {
      throw new AiRequestError('AI_FORMAT', `ncMeaningIndexes 必须是 1..${count} 的整数`)
    }
    return value
  })
  return [...new Set(indexes)].sort((a, b) => a - b)
}

/** 生成 nc 标记（不写库） */
export async function generateNcMark(
  source: NcPromptSource,
  config: AiConfig,
  opts: GenerateNcOptions = {},
): Promise<NcMarkResult> {
  // 没有候选含义就不发请求（省额度，也避免模型乱编）
  if (source.meanings.length === 0) {
    return {
      ncMeaningIndexes: [],
      judgements: [],
      usage: { input: 0, output: 0, total: 0 },
      promptVersion: PROMPT_VERSION_NC,
    }
  }
  const provider = opts.provider ?? createLlmProvider({ fetchImpl: opts.fetchImpl })
  const signal = opts.signal ?? new AbortController().signal
  const res = await provider.chat(
    {
      messages: [
        { role: 'system', content: buildNcSystemPrompt() },
        { role: 'user', content: buildNcUserPrompt(source) },
      ],
      // v1.1：判定类任务要稳，温度降到 0
      temperature: 0,
      jsonMode: true,
    },
    config,
    signal,
  )
  const extracted = extractJsonObject(res.text)
  if (!extracted.json) {
    throw new AiRequestError('AI_FORMAT', extracted.error ?? 'AI 返回不是合法 JSON')
  }
  const allowed = source.meanings.map((meaning) => meaning.index)
  const judgements = validateNcItems(extracted.json, allowed)
  const maxIndex = allowed.reduce((max, index) => Math.max(max, index), 0)

  if (judgements.length === 0) {
    // 没有 items 明细：兼容旧格式（ncMeaningIndexes），否则报格式错
    const ncMeaningIndexes = validateNcDraft(extracted.json, maxIndex).filter((index) => allowed.includes(index))
    return {
      ncMeaningIndexes,
      judgements: ncMeaningIndexes.map((index) => ({ index, nc: true })),
      usage: res.usage,
      promptVersion: PROMPT_VERSION_NC,
    }
  }

  // 逐条明细为准；模型漏判的条目按「非 nc」补齐（避免只标一部分就停）
  const byIndex = new Map(judgements.map((judgement) => [judgement.index, judgement]))
  const full: NcMarkJudgement[] = allowed
    .slice()
    .sort((a, b) => a - b)
    .map((index) => byIndex.get(index) ?? { index, nc: false } as NcMarkJudgement)
  const ncMeaningIndexes = full.filter((judgement) => judgement.nc).map((judgement) => judgement.index)
  return { ncMeaningIndexes, judgements: full, usage: res.usage, promptVersion: PROMPT_VERSION_NC }
}
