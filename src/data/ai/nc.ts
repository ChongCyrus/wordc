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
 */
import { PROMPT_VERSION_NC, buildNcSystemPrompt, buildNcUserPrompt, type NcPromptSource } from './prompts'
import { createLlmProvider, AiRequestError, type LlmProvider } from './provider'
import { extractJsonObject } from './generate'
import type { AiConfig, TokenUsage } from './types'

export type { NcPromptSource } from './prompts'

export interface NcMarkResult {
  /** 属于 nc 的候选含义序号（1 起，来自输入；升序去重） */
  ncMeaningIndexes: number[]
  usage: TokenUsage
  promptVersion: string
}

export interface GenerateNcOptions {
  provider?: LlmProvider
  signal?: AbortSignal
  fetchImpl?: typeof fetch
}

/**
 * 校验模型输出：`ncMeaningIndexes` 必须是 1..maxIndex 的整数数组（可空）。
 * 注意 maxIndex 应是**候选含义的最大原始序号**（候选可能因排除不常考而不连续），
 * 生成后再与候选序号取交集，防止模型返回被排除的含义。
 */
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
    return { ncMeaningIndexes: [], usage: { input: 0, output: 0, total: 0 }, promptVersion: PROMPT_VERSION_NC }
  }
  const provider = opts.provider ?? createLlmProvider({ fetchImpl: opts.fetchImpl })
  const signal = opts.signal ?? new AbortController().signal
  const res = await provider.chat(
    {
      messages: [
        { role: 'system', content: buildNcSystemPrompt() },
        { role: 'user', content: buildNcUserPrompt(source) },
      ],
      temperature: 0.1,
      jsonMode: true,
    },
    config,
    signal,
  )
  const extracted = extractJsonObject(res.text)
  if (!extracted.json) {
    throw new AiRequestError('AI_FORMAT', extracted.error ?? 'AI 返回不是合法 JSON')
  }
  const maxIndex = source.meanings.reduce((max, meaning) => Math.max(max, meaning.index), 0)
  const allowed = new Set(source.meanings.map((meaning) => meaning.index))
  // 只保留「确实是本次候选」的序号（防止返回被排除的不常考含义）
  const ncMeaningIndexes = validateNcDraft(extracted.json, maxIndex).filter((index) => allowed.has(index))
  return { ncMeaningIndexes, usage: res.usage, promptVersion: PROMPT_VERSION_NC }
}
