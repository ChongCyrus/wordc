/**
 * 2026-12-12 用户需求：用 AI 判定「单词本身」的考研频次（是否低频 + 高频程度 1–10）。
 *
 * 与「不常考含义」不同：这里判断的是**整词**在考研英语中的出现频率，
 * 不看具体某个中文义项。
 */
import { createLlmProvider, AiRequestError } from './provider'
import { extractJsonObject } from './generate'
import type { AiConfig, TokenUsage } from './types'

export const PROMPT_VERSION_EXAM_FREQ = 'v1.0-exam-freq'

export interface ExamFreqPromptSource {
  word: string
  /** 该词的中文含义（供模型理解词义范围，避免把多义词误判为高频） */
  meanings?: string[]
}

export interface ExamFreqAiResult {
  /** 高频程度 1–10 */
  score: number
  /** 是否考研低频（通常 score<=3） */
  lowFreq: boolean
  usage?: TokenUsage
  promptVersion: string
}

export function buildExamFreqSystemPrompt(): string {
  return [
    '你是考研英语词汇研究者（prompt v1.0-exam-freq）。',
    '任务：判断给定单词**本身**在考研英语（英语一/英语二）真题的阅读与写作中出现的频率等级。',
    '注意：是判断「这个词在考研真题里常不常见」，不是判断哪个中文义项常考。',
    '评分标准（整数 1–10）：',
    '10 = 极高频（几乎每年出现、阅读写作核心词）',
    '8–9 = 高频（常见于真题阅读与写作）',
    '6–7 = 中频（真题出现过但不核心）',
    '4–5 = 低频（真题偶尔出现）',
    '1–3 = 极低频（真题几乎不出现，大纲边缘/生僻/专业词）',
    '判断依据必须是对**考研真题**的印象，不要用通用英语语料（如 COCA/BNC）的频率。',
    '只输出严格 JSON（不要 Markdown/代码块/解释）：{"score":number,"lowFreq":boolean}',
    '其中 lowFreq 必须与 score 自洽：score<=3 时为 true，否则 false。',
  ].join('\n')
}

export function buildExamFreqUserPrompt(source: ExamFreqPromptSource): string {
  const parts = [`word = ${source.word}`]
  if (source.meanings && source.meanings.length > 0) {
    parts.push(`该词的中文含义（仅供理解词义范围）：${JSON.stringify(source.meanings)}`)
  }
  parts.push('请输出 {"score":<1-10 整数>,"lowFreq":<true|false>}。')
  return parts.join('\n')
}

export async function generateExamFrequency(
  source: ExamFreqPromptSource,
  config: AiConfig,
  opts: { provider?: ReturnType<typeof createLlmProvider>; fetchImpl?: typeof fetch; signal?: AbortSignal } = {},
): Promise<ExamFreqAiResult> {
  const provider = opts.provider ?? createLlmProvider(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {})
  const signal = opts.signal ?? new AbortController().signal
  const res = await provider.chat(
    {
      messages: [
        { role: 'system', content: buildExamFreqSystemPrompt() },
        { role: 'user', content: buildExamFreqUserPrompt(source) },
      ],
      temperature: 0.1,
      jsonMode: true,
    },
    config,
    signal,
  )
  const extracted = extractJsonObject(res.text)
  if (!extracted.json) throw new AiRequestError('AI_FORMAT', extracted.error ?? 'AI 返回不是合法 JSON')
  const obj = extracted.json as { score?: unknown; lowFreq?: unknown }
  const raw = typeof obj.score === 'number' ? Math.round(obj.score) : NaN
  if (!Number.isFinite(raw) || raw < 1 || raw > 10) {
    throw new AiRequestError('AI_FORMAT', `score 必须是 1–10 的整数，实际为 ${String(obj.score)}`)
  }
  /*
   * 不信任模型给的 lowFreq：统一由 score 推导，保证两字段自洽
   * （模型常出现 score=2 但 lowFreq=false 的矛盾输出）。
   */
  return {
    score: raw,
    lowFreq: raw <= 3,
    usage: res.usage,
    promptVersion: PROMPT_VERSION_EXAM_FREQ,
  }
}
