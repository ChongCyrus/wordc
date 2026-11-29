/**
 * 0.20.0：词根缀树「AI 简化/重新整理」——把同一词根缀从多词聚合出的含义集
 * 重新生成一份去重、合并、精简过的含义集（不改词根缀本身的词源事实，只整理释义）。
 *
 * 设计要点（复用既有 AI 模式：provider 注入 + 严格 JSON 校验 + usage 记账）：
 * - 输入由 `collectRootAffixAiRequests`（src/data/root-affix-tree.ts）产出，本模块不读 DB；
 * - 输出必须是 `{"meanings": string[]}`，条数/长度受限，归一化去重；不合规直接抛 AiRequestError('AI_FORMAT')；
 * - 不编造原含义集里没有的语义：prompt 明确禁止新增含义，只允许同义合并/精简/措辞统一；
 * - 失败不落盘：写 override 由调用方在成功并通过 schema 校验后自行执行（见 root-affix-tree-store）。
 */
import { createLlmProvider, AiRequestError, type LlmProvider } from './provider'
import { extractJsonObject } from './generate'
import { addUsage, emptyUsage } from './cost'
import type { AiConfig, TokenUsage } from './types'

export const ROOT_AFFIX_TREE_PROMPT_VERSION = 'root-affix-tree-v1'

/** 单次简化请求（与 collectRootAffixAiRequests 的输出同构） */
export interface RootAffixMeaningSimplifyInput {
  /** `${type}:${normalizedText}`，仅用于回传对齐 */
  key: string
  /** prefix / root / suffix / other */
  type: string
  /** 归一化后的词根缀文本（展示用） */
  text: string
  /** 从多词聚合、已去重计数的含义列表（AI 的整理输入） */
  meanings: string[]
  /** 代表词，仅供 AI 判断语境，不要求输出 */
  words?: string[]
}

export interface GenerateRootAffixMeaningsOptions {
  provider?: LlmProvider
  signal?: AbortSignal
  fetchImpl?: typeof fetch
  /**
   * simplify（默认）：把已有汇总含义整理/去重/统一措辞（不新增语义）；
   * generate：只看词根缀本身，生成它的常见含义集（用于含义缺失/质量差）。
   */
  mode?: 'simplify' | 'generate'
}

export interface RootAffixMeaningsGenerateResult {
  meanings: string[]
  usage: TokenUsage
  promptVersion: string
}

const TYPE_LABEL: Record<string, string> = {
  prefix: '前缀',
  root: '词根',
  suffix: '后缀',
  other: '其他',
}

/** 输出含义条数上限（词根缀义项本来就少；超过说明 AI 在啰嗦/编造） */
export const ROOT_AFFIX_MAX_MEANINGS = 8
/** 单条含义长度上限 */
export const ROOT_AFFIX_MAX_MEANING_CHARS = 80

export function buildRootAffixTreeSystemPrompt(): string {
  return [
    '你是英语词根词缀释义整理助手。',
    '用户会给出一个词根/前缀/后缀，以及它从多个单词里聚合出来的含义列表（可能有同义重复、措辞不一、粒度不同）。',
    '请输出**整理后的含义集**：合并同义/近义项，去掉重复与冗余修饰，统一措辞，保留原含义集里出现过的全部语义（宁可分成两项，也不要丢语义）。',
    `严格 JSON：{"meanings":["...","..."]}；最多 ${ROOT_AFFIX_MAX_MEANINGS} 项，每项不超过 ${ROOT_AFFIX_MAX_MEANING_CHARS} 个字符。`,
    '禁止新增原含义集里没有的语义，禁止编造词源，禁止输出解释文字；只输出 JSON。',
  ].join('\n')
}

/** 「AI 生成」版 system prompt：从词根缀本身生成常见含义集（不看已有聚合含义） */
export function buildRootAffixTreeGenerateSystemPrompt(): string {
  return [
    '你是英语词根词缀老师。',
    '用户会给出一个词根/前缀/后缀，请给出它在英语构词中最常见、最可靠的含义集（中文，简短义项）。',
    `严格 JSON：{"meanings":["...","..."]}；最多 ${ROOT_AFFIX_MAX_MEANINGS} 项，每项不超过 ${ROOT_AFFIX_MAX_MEANING_CHARS} 个字符。`,
    '只输出可确认的常见含义；不确定就不要编造，宁可少给；只输出 JSON。',
  ].join('\n')
}

/** 「AI 生成」版 user prompt */
export function buildRootAffixTreeGenerateUserPrompt(input: { type: string; text: string; words?: string[] }): string {
  const label = TYPE_LABEL[input.type] ?? input.type
  const lines = [`词根缀：${input.text}（${label}）`]
  if (input.words && input.words.length > 0) {
    lines.push(`它出现在这些词里（仅作语境参考）：${input.words.slice(0, 12).join('、')}`)
  }
  lines.push('请输出该词根缀最常见含义集的 JSON。')
  return lines.join('\n')
}

export function buildRootAffixTreeUserPrompt(input: RootAffixMeaningSimplifyInput): string {
  const label = TYPE_LABEL[input.type] ?? input.type
  const lines = [
    `词根缀：${input.text}（${label}）`,
    `聚合含义（待整理）：${input.meanings.join('；')}`,
  ]
  if (input.words && input.words.length > 0) {
    lines.push(`出现在这些词里：${input.words.slice(0, 12).join('、')}`)
  }
  lines.push('请输出整理后的含义集 JSON。')
  return lines.join('\n')
}

/** 归一化用于去重比较（与任务书 T2 的 normalizeAffixMeaning 同口径，避免两处规则漂移） */
function normalizeForDedup(text: string): string {
  return text
    .replace(/[，,、；;／/|｜]+/g, ' ')
    .replace(/[（）()【】\[\]{}「」『』]/g, '')
    .replace(/[。．.！!？?：:]+$/g, '')
    .replace(/\s+/g, '')
    .trim()
    .toLowerCase()
}

/**
 * 校验 AI 返回的 JSON 并归一化：
 * - 必须是对象且 `meanings` 是字符串数组；
 * - 每项 trim 后非空、长度 ≤ ROOT_AFFIX_MAX_MEANING_CHARS；
 * - 条数 1..ROOT_AFFIX_MAX_MEANINGS；
 * - 按归一化去重（保留首次出现写法）。
 */
export function validateRootAffixMeaningsDraft(json: unknown): string[] {
  if (!json || typeof json !== 'object') throw new Error('AI 返回不是对象')
  const raw = (json as { meanings?: unknown }).meanings
  if (!Array.isArray(raw)) throw new Error('AI 返回缺少 meanings 数组')
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (typeof item !== 'string') throw new Error('meanings 必须全是字符串')
    const text = item.trim()
    if (!text) continue
    if (text.length > ROOT_AFFIX_MAX_MEANING_CHARS) throw new Error(`含义过长（>${ROOT_AFFIX_MAX_MEANING_CHARS} 字符）：${text.slice(0, 20)}…`)
    const key = normalizeForDedup(text)
    if (!key || seen.has(key)) continue
    seen.add(key)
    out.push(text)
  }
  if (out.length === 0) throw new Error('AI 返回的 meanings 为空')
  if (out.length > ROOT_AFFIX_MAX_MEANINGS) throw new Error(`含义过多（>${ROOT_AFFIX_MAX_MEANINGS} 项）`)
  return out
}

export async function generateRootAffixMeanings(
  input: RootAffixMeaningSimplifyInput,
  config: AiConfig,
  opts: GenerateRootAffixMeaningsOptions = {},
): Promise<RootAffixMeaningsGenerateResult> {
  const mode = opts.mode ?? 'simplify'
  if (mode === 'simplify' && input.meanings.length === 0) throw new AiRequestError('AI_FORMAT', '含义集为空，无法整理')
  if (mode === 'generate' && !String(input.text ?? '').trim()) throw new AiRequestError('AI_FORMAT', '词根缀文本为空，无法生成')
  const provider = opts.provider ?? createLlmProvider({ fetchImpl: opts.fetchImpl })
  const signal = opts.signal ?? new AbortController().signal
  const res = await provider.chat(
    {
      messages: [
        { role: 'system', content: mode === 'generate' ? buildRootAffixTreeGenerateSystemPrompt() : buildRootAffixTreeSystemPrompt() },
        { role: 'user', content: mode === 'generate' ? buildRootAffixTreeGenerateUserPrompt(input) : buildRootAffixTreeUserPrompt(input) },
      ],
      temperature: 0.1,
      jsonMode: true,
    },
    config,
    signal,
  )
  const extracted = extractJsonObject(res.text)
  if (!extracted.json) throw new AiRequestError('AI_FORMAT', extracted.error ?? 'AI 返回不是合法 JSON')
  let meanings: string[]
  try {
    meanings = validateRootAffixMeaningsDraft(extracted.json)
  } catch (error) {
    throw new AiRequestError('AI_FORMAT', error instanceof Error ? error.message : String(error))
  }
  return { meanings, usage: res.usage, promptVersion: ROOT_AFFIX_TREE_PROMPT_VERSION }
}

export interface RootAffixMeaningsBatchItemResult {
  key: string
  ok: boolean
  meanings?: string[]
  error?: string
}

export interface SimplifyRootAffixTreeBatchOptions extends GenerateRootAffixMeaningsOptions {
  /** 并发数 1..4，默认 2（避免手机端一次打太多请求） */
  concurrency?: number
  /** 每个请求完成回调（用于进度条） */
  onProgress?: (done: number, total: number, item: RootAffixMeaningsBatchItemResult) => void
}

export interface SimplifyRootAffixTreeBatchResult {
  results: RootAffixMeaningsBatchItemResult[]
  /** 全部成功时的合计 usage；失败项不计入 */
  usage: TokenUsage
  promptVersion: string
  okCount: number
  failCount: number
}

/**
 * 批量整理：逐项独立成败（一项格式错误不影响其它项），返回逐项结果供 UI 选择应用。
 * 调用方拿到 ok 项后再统一写 override。
 */
export async function simplifyRootAffixTreeBatch(
  inputs: RootAffixMeaningSimplifyInput[],
  config: AiConfig,
  opts: SimplifyRootAffixTreeBatchOptions = {},
): Promise<SimplifyRootAffixTreeBatchResult> {
  const concurrency = Math.max(1, Math.min(4, Math.floor(opts.concurrency ?? 2)))
  const total = inputs.length
  const results: RootAffixMeaningsBatchItemResult[] = new Array(total)
  let usage: TokenUsage = emptyUsage()
  let done = 0
  let cursor = 0

  const worker = async (): Promise<void> => {
    while (true) {
      const index = cursor
      cursor += 1
      if (index >= total) return
      const input = inputs[index]!
      try {
        const generated = await generateRootAffixMeanings(input, config, opts)
        usage = addUsage(usage, generated.usage)
        results[index] = { key: input.key, ok: true, meanings: generated.meanings }
      } catch (error) {
        results[index] = {
          key: input.key,
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        }
      }
      done += 1
      opts.onProgress?.(done, total, results[index]!)
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, total) }, () => worker()))
  const okCount = results.filter((item) => item && item.ok).length
  return {
    results: results.filter(Boolean),
    usage,
    promptVersion: ROOT_AFFIX_TREE_PROMPT_VERSION,
    okCount,
    failCount: total - okCount,
  }
}
