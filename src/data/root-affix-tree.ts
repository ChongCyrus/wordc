/**
 * 0.20.0/task-345：词根缀树数据层（纯函数，无 IO、无 React、不读 DB/settings）。
 *
 * 把一批词的 `rootEtymology.parts` 聚合成「前缀 / 词根 / 后缀 / 其他」四组树：
 * - 同 `(type, normalizedText)` 合并成一个节点；
 * - 节点含义由各词该 part 的 `meaning` 拆分（按「、，,；;/／|」）+ 归一化 + 去重计数；
 * - 支持 AI/用户 override（不可变覆盖，原始 meanings 保留）；
 * - `collectRootAffixAiRequests` 汇总可直接喂 AI 的输入。
 *
 * 排序稳定可测：组顺序 前缀→词根→后缀→其他；节点按 `wordCount` 降序、同数按 `text`
 * 字母序；含义按 `count` 降序、同数按首次出现顺序。
 *
 * 注意：本模块只读调用方传入的词集，不 import 任何 DB / settings / React 代码。
 */
import { normalizeAffixText } from './root-affix'

export interface RootAffixTreeWordInput {
  wordId: string
  headword: string
  deckId?: string
  /** 该词的词根缀源（与 rootEtymology 同构） */
  rootEtymology?: { parts?: Array<{ type?: string; text?: string; meaning?: string }>; composition?: string } | null
  /**
   * 该词的「不熟悉度」（0–1，越大越不熟；null/缺省 = 没有学习数据）。
   * 来自 meaningStats（单词含义级），只用于树上聚合排序，不参与含义合并。
   */
  unfamiliarity?: number | null
  /**
   * 该词各「词根缀」的不熟悉度：key 为 `${type}:${归一化text}`（与 partStats / 树节点 key 同构）。
   * 来自 partStats（注释面点词根缀标记），比单词级更贴近「词根缀不熟悉度」。
   */
  partUnfamiliarity?: Record<string, number | null> | null
}

export type RootAffixTreeNodeType = 'prefix' | 'root' | 'suffix' | 'other'

export interface RootAffixTreeMeaning {
  /** 归一化后的含义文本（去重键为它的 lower-case 形式） */
  text: string
  /** 合并次数（出现在多少个词的该词根缀含义里） */
  count: number
  /** 来源词（最多 5 个，便于 UI 展示） */
  words: string[]
}

export interface RootAffixTreeNode {
  type: RootAffixTreeNodeType
  /** 归一化后的词根缀文本（trim、去首尾连字符、小写） */
  text: string
  /** 该词根缀在词集里出现次数 */
  wordCount: number
  words: string[]
  meanings: RootAffixTreeMeaning[]
  /** AI/用户整理后的覆盖含义集（存在时 UI 优先展示它，并把原始 meanings 作为「原始含义」辅助信息） */
  override?: RootAffixTreeOverride
  /**
   * 该词根缀下「有学习数据」的词的聚合不熟悉度（0–1，越大越不熟）。
   * 没有任何词有数据时是 null（UI 显示「不熟悉 —」并在排序时排最后）。
   */
  unfamiliarity: RootAffixTreeUnfamiliarity
}

/** 词根缀的聚合不熟悉度（只为「按不熟悉排名」服务，不写回任何数据） */
export interface RootAffixTreeUnfamiliarity {
  /** 有数据的词的不熟悉度均值；无数据为 null */
  avg: number | null
  /** 有数据的词里最高的不熟悉度；无数据为 null */
  max: number | null
  /** 参与统计的词数（有学习数据的词） */
  words: number
  /**
   * 数据来源：`part` = 该词根缀的 partStats（注释面点词根缀标记，最准）；
   * `word` = 退化为单词含义级不熟悉度；null = 无数据。
   */
  source: 'part' | 'word' | null
}

export interface RootAffixTreeOverride {
  meanings: string[]
  at: number
  source: 'ai' | 'user'
  model?: string
  note?: string
}

export interface RootAffixTreeGroup {
  type: RootAffixTreeNodeType
  label: string
  nodes: RootAffixTreeNode[]
}

export interface RootAffixTreeResult {
  ok: boolean
  reason?: 'no-words' | 'no-root-etymology'
  groups: RootAffixTreeGroup[]
  stats: { words: number; wordsWithEtymology: number; affixes: number; meanings: number }
}

export interface RootAffixTreeBuildOptions {
  /** 每个节点保留的代表词上限（默认 5，0 = 不保留词但 wordCount 仍精确） */
  maxWordsPerNode?: number
  /** 是否按「、，,；;/／|」拆分含义（默认 true；false 时整段含义作为一个 token） */
  splitMeanings?: boolean
}

export interface RootAffixTreeAiRequest {
  key: string
  type: RootAffixTreeNodeType
  text: string
  meanings: string[]
  words: string[]
}

/** 节点代表词 / 含义来源词的上限（与任务书一致） */
const MEANING_WORDS_LIMIT = 5
const DEFAULT_MAX_WORDS_PER_NODE = 5

const GROUP_ORDER: RootAffixTreeNodeType[] = ['prefix', 'root', 'suffix', 'other']
const GROUP_LABELS: Record<RootAffixTreeNodeType, string> = {
  prefix: '前缀',
  root: '词根',
  suffix: '后缀',
  other: '其他',
}

/** 含义拆分符：任务书「、，,；;/／|」+ 全角竖线 / 换行（防御 AI 输出） */
const MEANING_SPLIT_RE = /[、，,；;/／|｜\n\r]+/u

/** 全角标点 → 半角（只用于归一化比较，不影响含义语义） */
const FULLWIDTH_PUNCT: Record<string, string> = {
  '，': ',',
  '。': '.',
  '、': ',',
  '；': ';',
  '：': ':',
  '！': '!',
  '？': '?',
  '（': '(',
  '）': ')',
  '【': '[',
  '】': ']',
  '「': '"',
  '」': '"',
  '『': '"',
  '』': '"',
  '《': '<',
  '》': '>',
  '～': '~',
  '－': '-',
  '—': '-',
  '–': '-',
  '·': '.',
  '／': '/',
  '＼': '\\',
  '｜': '|',
  '　': ' ',
}

/**
 * 尾部标点（归一化时去掉，避免「进入」与「进入，」被算成两个含义）。
 * 不收尾的括号/引号不删（「（进入）」→「(进入)」保持成对，不破坏语义）。
 */
const TRAILING_PUNCT_RE = /[.,;:!?，。、；：！？…~\-_/|\\]+$/u

const FULLWIDTH_PUNCT_RE = new RegExp(`[${Object.keys(FULLWIDTH_PUNCT).join('')}]`, 'g')

function normalizeType(raw: string): RootAffixTreeNodeType {
  return raw === 'prefix' || raw === 'root' || raw === 'suffix' ? raw : 'other'
}

/** 文本比较（code unit 序，跨环境确定；affix text 基本都是小写 ASCII） */
function compareText(a: string, b: string): number {
  if (a === b) return 0
  return a < b ? -1 : 1
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const num = Number(value)
  if (!Number.isFinite(num)) return fallback
  return Math.max(min, Math.min(max, Math.floor(num)))
}

/**
 * 含义归一化：trim、全角标点转半角、去尾部标点。
 *
 * 只做「去重比较」需要的清洗，**不做小写化**（展示保留首次出现的写法）；
 * 去重键请用 `normalizeAffixMeaning(raw).toLowerCase()`。
 */
export function normalizeAffixMeaning(raw: string): string {
  let text = String(raw ?? '').trim()
  if (!text) return ''
  text = text.replace(FULLWIDTH_PUNCT_RE, (ch) => FULLWIDTH_PUNCT[ch] ?? ch)
  text = text.replace(TRAILING_PUNCT_RE, '').trim()
  return text
}

/** 拆分一段原始含义文本 → 归一化 token（同一段内去重，保留首次写法） */
function splitMeaningTokens(raw: string, split: boolean): string[] {
  const text = String(raw ?? '')
  if (!text.trim()) return []
  const pieces = split ? text.split(MEANING_SPLIT_RE) : [text]
  const seen = new Set<string>()
  const tokens: string[] = []
  for (const piece of pieces) {
    const token = normalizeAffixMeaning(piece)
    if (!token) continue
    const key = token.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    tokens.push(token)
  }
  return tokens
}

interface MeaningAcc {
  text: string
  count: number
  /** 首次出现顺序（同 count 排序用） */
  order: number
  words: string[]
}

function toMeaning(acc: MeaningAcc): RootAffixTreeMeaning {
  return { text: acc.text, count: acc.count, words: [...acc.words] }
}

/** 含义排序：count 降序、同 count 按首次出现顺序 */
function sortMeaningAccs(accs: MeaningAcc[]): RootAffixTreeMeaning[] {
  return accs
    .slice()
    .sort((a, b) => (b.count !== a.count ? b.count - a.count : a.order - b.order))
    .map(toMeaning)
}

/**
 * 合并一次含义集合（供 AI 简化/覆盖时复用）：拆词 → 归一化 → 去重 → 计数排序。
 * 同一段原始文本里重复出现的含义只计一次；不同段各计一次。
 */
export function mergeAffixMeanings(rawMeanings: string[]): RootAffixTreeMeaning[] {
  const list = Array.isArray(rawMeanings) ? rawMeanings : []
  const accs = new Map<string, MeaningAcc>()
  for (const raw of list) {
    for (const token of splitMeaningTokens(raw, true)) {
      const key = token.toLowerCase()
      const existing = accs.get(key)
      if (existing) {
        existing.count += 1
        continue
      }
      accs.set(key, { text: token, count: 1, order: accs.size, words: [] })
    }
  }
  return sortMeaningAccs([...accs.values()])
}

/**
 * 从一个词的 meaningStats（或 coreSenseStats）算「单词级不熟悉度」：各含义 clicks/encounters 的均值。
 * 与词库列表页的口径一致（DeckDetailPage 的 familiarityMap），无有效 encounters 时返回 null。
 */
export function wordUnfamiliarityFromStats(
  stats: Record<string, { clicks?: number; encounters?: number }> | null | undefined,
): number | null {
  if (!stats || typeof stats !== 'object') return null
  const values: number[] = []
  for (const stat of Object.values(stats)) {
    const encounters = Number(stat?.encounters)
    const clicks = Number(stat?.clicks)
    if (!Number.isFinite(encounters) || encounters <= 0) continue
    if (!Number.isFinite(clicks) || clicks < 0) continue
    values.push(Math.max(0, Math.min(1, clicks / encounters)))
  }
  if (values.length === 0) return null
  return values.reduce((sum, value) => sum + value, 0) / values.length
}

interface NodeAcc {
  type: RootAffixTreeNodeType
  text: string
  /** 贡献过该词根缀的词（去重键，wordCount 用） */
  wordKeys: Set<string>
  /** 代表词（首见顺序，受 maxWordsPerNode 截断） */
  words: string[]
  meanings: Map<string, MeaningAcc>
  /** wordKey → 该词不熟悉度（只收 0–1 的有效数值） */
  unfamiliarities: Map<string, number>
  /** 该词根缀自身的 partStats 不熟悉度（按词，key = wordKey） */
  partUnfamiliarities: Map<string, number>
}

/** 把任意输入收敛成 0–1 的不熟悉度；非法值返回 null */
export function normalizeUnfamiliarity(raw: unknown): number | null {
  // null/undefined/空串代表「没有学习数据」，不能当成 0（0 = 完全不陌生）
  if (raw == null || (typeof raw === 'string' && raw.trim() === '')) return null
  const value = Number(raw)
  if (!Number.isFinite(value)) return null
  return Math.max(0, Math.min(1, value))
}

function summarizeValues(values: Iterable<number>, source: 'part' | 'word'): RootAffixTreeUnfamiliarity {
  let sum = 0
  let max: number | null = null
  let count = 0
  for (const value of values) {
    sum += value
    count += 1
    if (max == null || value > max) max = value
  }
  if (count === 0) return { avg: null, max: null, words: 0, source: null }
  return { avg: sum / count, max, words: count, source }
}

/**
 * 节点不熟悉度：**优先 partStats（该词根缀自身被标记的不熟悉度）**，
 * 没有时退化为单词含义级不熟悉度；两者都无 → 无数据。
 */
function summarizeNodeUnfamiliarity(node: NodeAcc): RootAffixTreeUnfamiliarity {
  if (node.partUnfamiliarities.size > 0) return summarizeValues(node.partUnfamiliarities.values(), 'part')
  return summarizeValues(node.unfamiliarities.values(), 'word')
}

function compareNodes(a: NodeAcc, b: NodeAcc): number {
  if (a.wordKeys.size !== b.wordKeys.size) return b.wordKeys.size - a.wordKeys.size
  return compareText(a.text, b.text)
}

/**
 * 从词集构建树：同 (type, text) 合并；含义按「、，,；;/／|」拆分归一化后去重计数，
 * 按 count 降序、同 count 按首次出现顺序。
 *
 * 脏数据（无 parts、text/meaning 为空、同词内重复 part、无 wordId/headword）容错跳过，
 * 不抛错，体现在 stats 里（words vs wordsWithEtymology）。
 */
export function buildRootAffixTree(
  words: RootAffixTreeWordInput[],
  opts: RootAffixTreeBuildOptions = {},
): RootAffixTreeResult {
  const list = Array.isArray(words) ? words : []
  const maxWordsPerNode = clampInt(opts.maxWordsPerNode, 0, 100, DEFAULT_MAX_WORDS_PER_NODE)
  const splitMeanings = opts.splitMeanings !== false

  const nodes = new Map<string, NodeAcc>()
  let wordsWithEtymology = 0

  for (const word of list) {
    if (!word || typeof word !== 'object') continue
    const wordId = String(word.wordId ?? '').trim()
    const headword = String(word.headword ?? '').trim()
    // 没有稳定身份的词无法归属，按脏数据跳过
    const wordKey = wordId || headword.toLowerCase()
    if (!wordKey) continue
    const parts = word.rootEtymology?.parts
    if (!Array.isArray(parts)) continue

    const seenParts = new Set<string>()
    let contributed = false
    for (const part of parts) {
      if (!part || typeof part !== 'object') continue
      const type = normalizeType(String(part.type ?? ''))
      const text = normalizeAffixText(String(part.text ?? ''))
      const rawMeaning = String(part.meaning ?? '').trim()
      // text / meaning 为空 → 脏数据跳过
      if (!text || !rawMeaning) continue
      const nodeKey = `${type}:${text}`
      // 同词内重复 part → 跳过（不重复计 wordCount / 含义）
      if (seenParts.has(nodeKey)) continue
      seenParts.add(nodeKey)
      contributed = true

      let node = nodes.get(nodeKey)
      if (!node) {
        node = {
          type,
          text,
          wordKeys: new Set(),
          words: [],
          meanings: new Map(),
          unfamiliarities: new Map(),
          partUnfamiliarities: new Map(),
        }
        nodes.set(nodeKey, node)
      }
      if (!node.wordKeys.has(wordKey)) {
        node.wordKeys.add(wordKey)
        if (node.words.length < maxWordsPerNode) node.words.push(headword || wordKey)
      }
      const unfamiliarity = normalizeUnfamiliarity(word.unfamiliarity)
      if (unfamiliarity != null) node.unfamiliarities.set(wordKey, unfamiliarity)
      // 词根缀级（partStats）：同一词对该词根缀的标记优先于单词级
      const partRaw = word.partUnfamiliarity?.[nodeKey]
      const partValue = normalizeUnfamiliarity(partRaw)
      if (partValue != null) node.partUnfamiliarities.set(wordKey, partValue)

      for (const token of splitMeaningTokens(rawMeaning, splitMeanings)) {
        const key = token.toLowerCase()
        let acc = node.meanings.get(key)
        if (!acc) {
          acc = { text: token, count: 0, order: node.meanings.size, words: [] }
          node.meanings.set(key, acc)
        }
        acc.count += 1
        if (acc.words.length < MEANING_WORDS_LIMIT) acc.words.push(headword || wordKey)
      }
    }
    if (contributed) wordsWithEtymology += 1
  }

  const groups: RootAffixTreeGroup[] = []
  let meaningTotal = 0
  for (const type of GROUP_ORDER) {
    const accs = [...nodes.values()].filter((node) => node.type === type).sort(compareNodes)
    if (accs.length === 0) continue
    const groupNodes = accs.map((node) => {
      meaningTotal += node.meanings.size
      return {
        type: node.type,
        text: node.text,
        wordCount: node.wordKeys.size,
        words: [...node.words],
        meanings: sortMeaningAccs([...node.meanings.values()]),
        unfamiliarity: summarizeNodeUnfamiliarity(node),
      } satisfies RootAffixTreeNode
    })
    groups.push({ type, label: GROUP_LABELS[type], nodes: groupNodes })
  }

  const ok = groups.length > 0
  return {
    ok,
    ...(ok ? {} : { reason: (list.length === 0 ? 'no-words' : 'no-root-etymology') as 'no-words' | 'no-root-etymology' }),
    groups,
    stats: {
      words: list.length,
      wordsWithEtymology,
      affixes: nodes.size,
      meanings: meaningTotal,
    },
  }
}

/** 解析 override key `${type}:${text}`（text 归一化后匹配） */
function parseOverrideKey(key: string): { type: RootAffixTreeNodeType; text: string } | null {
  const index = key.indexOf(':')
  if (index <= 0) return null
  const type = normalizeType(key.slice(0, index).trim())
  const text = normalizeAffixText(key.slice(index + 1))
  if (!text) return null
  return { type, text }
}

function cleanOverride(raw: unknown): RootAffixTreeOverride | null {
  if (!raw || typeof raw !== 'object') return null
  const value = raw as Partial<RootAffixTreeOverride>
  const list = Array.isArray(value.meanings) ? value.meanings : []
  const seen = new Set<string>()
  const meanings: string[] = []
  for (const item of list) {
    const text = normalizeAffixMeaning(String(item ?? ''))
    if (!text) continue
    const key = text.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    meanings.push(text)
  }
  if (meanings.length === 0) return null
  const at = Number(value.at)
  const result: RootAffixTreeOverride = {
    meanings,
    at: Number.isFinite(at) ? at : 0,
    source: value.source === 'ai' || value.source === 'user' ? value.source : 'user',
  }
  if (typeof value.model === 'string' && value.model.trim()) result.model = value.model.trim()
  if (typeof value.note === 'string' && value.note.trim()) result.note = value.note.trim()
  return result
}

/**
 * 应用 AI/用户覆盖：返回新树（不可变），按 `${type}:${text}` 命中。
 * 命中后 UI 优先展示 `override.meanings`，原始 `meanings` 原样保留作辅助信息。
 * 无效 override（含义为空 / 结构不对）忽略。
 */
export function applyRootAffixTreeOverrides(
  tree: RootAffixTreeResult,
  overrides: Record<string, RootAffixTreeOverride>,
): RootAffixTreeResult {
  const overrideMap = new Map<string, RootAffixTreeOverride>()
  const entries = overrides && typeof overrides === 'object' ? Object.entries(overrides) : []
  for (const [key, value] of entries) {
    const parsed = parseOverrideKey(key)
    if (!parsed) continue
    const cleaned = cleanOverride(value)
    if (!cleaned) continue
    overrideMap.set(`${parsed.type}:${parsed.text}`, cleaned)
  }

  const groups: RootAffixTreeGroup[] = tree.groups.map((group) => ({
    ...group,
    nodes: group.nodes.map((node) => {
      const meanings: RootAffixTreeMeaning[] = node.meanings.map((meaning) => ({
        ...meaning,
        words: [...meaning.words],
      }))
      const override = overrideMap.get(`${node.type}:${node.text}`)
      return override ? { ...node, meanings, override } : { ...node, meanings }
    }),
  }))
  return { ...tree, groups }
}

/**
 * 汇总请求 AI 时的输入：每个词根缀的合并后含义集（AI 重新整理用）。
 *
 * 含义取节点合并后的原始 `meanings`（override 是 AI 的输出，不回流作输入）；
 * 顺序与树一致（组顺序 → 节点排序），可直接逐条喂给 AI。
 */
export function collectRootAffixAiRequests(tree: RootAffixTreeResult): RootAffixTreeAiRequest[] {
  const requests: RootAffixTreeAiRequest[] = []
  for (const group of tree?.groups ?? []) {
    for (const node of group?.nodes ?? []) {
      requests.push({
        key: `${node.type}:${node.text}`,
        type: node.type,
        text: node.text,
        meanings: node.meanings.map((meaning) => meaning.text),
        words: [...node.words],
      })
    }
  }
  return requests
}
