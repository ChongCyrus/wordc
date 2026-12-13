/**
 * 2026-12-13 用户需求：给**某一条含义**生成 AI 助记。
 *
 * 关键约束（用户原话）：
 * - 主要方法是谐音等「奇技淫巧」法；
 * - 必须能「单词 → 助记锚点 → 含义」两段式联想，缺一不可；
 * - 不要用拉丁/希腊、词源助记。
 *
 * 结果只回 UI 预览，**不自动写库**（与既有「AI 本义助记」一致，避免脏数据）。
 */
import {
  PROMPT_VERSION_MEANING_MNEMONIC,
  buildMeaningMnemonicSystemPrompt,
  buildMeaningMnemonicUserPrompt,
  type MeaningMnemonicPromptSource,
} from './prompts'

/* 供测试与上层复用的提示词构件（2026-12-13） */
export {
  PROMPT_VERSION_MEANING_MNEMONIC,
  buildMeaningMnemonicSystemPrompt,
  buildMeaningMnemonicUserPrompt,
}
import { createLlmProvider, AiRequestError, type LlmProvider } from './provider'
import { extractJsonObject } from './generate'
import type { AiConfig, TokenUsage } from './types'

export type { MeaningMnemonicPromptSource } from './prompts'

export interface MeaningMnemonicGenerateResult {
  /** 空字符串 = 模型认为这条含义想不出可靠联想（正常结果，不是错误） */
  mnemonic: string
  usage: TokenUsage
  promptVersion: string
}

export interface GenerateMeaningMnemonicOptions {
  provider?: LlmProvider
  signal?: AbortSignal
  fetchImpl?: typeof fetch
}

/** 常见的「词源式」措辞：命中即判定为不合规，要求重来或丢弃 */
const ETYMOLOGY_MARKERS = [
  '拉丁语',
  '拉丁文',
  '希腊语',
  '希腊文',
  '古法语',
  '古英语',
  '源自',
  '词源',
  '本义为',
  '来自…语',
]

export function validateMeaningMnemonicDraft(raw: unknown): string {
  const obj = raw as { mnemonic?: unknown } | null | undefined
  const text = typeof obj?.mnemonic === 'string' ? obj.mnemonic.trim() : ''
  if (!text) return '' // 允许空：宁可没有
  if (text.length > 200) throw new AiRequestError('AI_FORMAT', '助记过长（>200 字）')
  return text
}

/** 是否含词源式措辞（用户明确禁止） */
export function looksEtymological(text: string): boolean {
  return ETYMOLOGY_MARKERS.some((marker) => text.includes(marker))
}

export async function generateMeaningMnemonic(
  source: MeaningMnemonicPromptSource,
  config: AiConfig,
  opts: GenerateMeaningMnemonicOptions = {},
): Promise<MeaningMnemonicGenerateResult> {
  const provider = opts.provider ?? createLlmProvider(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {})
  const signal = opts.signal ?? new AbortController().signal
  const res = await provider.chat(
    {
      messages: [
        { role: 'system', content: buildMeaningMnemonicSystemPrompt() },
        { role: 'user', content: buildMeaningMnemonicUserPrompt(source) },
      ],
      // 谐音/联想需要一点发散，但也不能天马行空到脱离词形
      temperature: 0.8,
      jsonMode: true,
    },
    config,
    signal,
  )
  const extracted = extractJsonObject(res.text)
  if (!extracted.json) throw new AiRequestError('AI_FORMAT', extracted.error ?? 'AI 返回不是合法 JSON')
  return {
    mnemonic: validateMeaningMnemonicDraft(extracted.json),
    usage: res.usage,
    promptVersion: PROMPT_VERSION_MEANING_MNEMONIC,
  }
}
