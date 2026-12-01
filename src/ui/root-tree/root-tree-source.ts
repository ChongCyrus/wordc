/**
 * 0.20.0/task-348：词根缀树的「取词」数据访问（只读）。
 *
 * 三个入口的取词路径：
 * - `today`：首页直接把今日计划 wordIds 交接过来，这里只需 `getWords` 批量取词；
 * - `deck-filter`：词库详情页按当前筛选条件分页（每批 ≤500）收集 wordId；
 * - `all`：内置 deck 分批（≤500/批）拉词，累计上限 `ROOT_TREE_ALL_MAX_WORDS` 防 OOM。
 *
 * 全部只读：不新增任何数据写路径（任务书 §T5 硬约束）。
 */
import { getStates, getWords, getWordsPage, listDecks } from '../../data'
import { wordUnfamiliarityFromStats } from '../../data'
import type { RootAffixTreeWordInput } from '../../data'
import {
  ROOT_TREE_ALL_MAX_WORDS,
  ROOT_TREE_WORD_PAGE_SIZE,
  toRootAffixTreeWordInput,
} from './root-tree-model'
import type { RootTreeRequest } from './root-tree-entry'

/** 词库详情页当前筛选条件（与 `getWordsPage` 的查询参数同构） */
export interface DeckFilterQuery {
  deckId: string
  filter?: 'all' | 'new' | 'studied'
  search?: string
  sort?: 'order' | 'alpha' | 'due' | 'familiarity'
  direction?: 'asc' | 'desc'
  dimension?: 'meaning' | 'coreSense'
}

/** 取词只需这几个字段（放宽类型，便于单测注入假数据，不碰 IndexedDB） */
export interface RootTreeWordRow {
  id: string
  headword?: string
  deckId?: string
  rootEtymology?: RootAffixTreeWordInput['rootEtymology']
}

export interface RootTreeWordPageRow {
  words: RootTreeWordRow[]
  total: number
}

export interface RootTreeDeckRow {
  id: string
  builtinKey?: string
  source?: string
  isDefault?: boolean
}

/** 分页查询参数（与 data.getWordsPage 的 WordPageQuery 同构，便于单测注入） */
export interface RootTreeWordPageQuery {
  offset?: number
  limit?: number
  filter?: 'all' | 'new' | 'studied'
  search?: string
  sort?: 'order' | 'alpha' | 'due' | 'familiarity'
  direction?: 'asc' | 'desc'
  dimension?: 'meaning' | 'coreSense'
}

/** 学习状态行（只取算不熟悉度需要的字段） */
export interface RootTreeStateRow {
  wordId: string
  meaningStats?: Record<string, { clicks?: number; encounters?: number }> | null
  /** 词根缀级不熟悉度（注释面点词根缀标记；最贴近「词根缀不熟悉度」） */
  partStats?: Record<string, { clicks?: number; encounters?: number }> | null
}

/** 分页取词依赖（单测可注入，避免依赖 IndexedDB） */
export interface RootTreeSourceDeps {
  getWords: (wordIds: readonly string[]) => Promise<RootTreeWordRow[]>
  getWordsPage: (
    deckId: string,
    query?: RootTreeWordPageQuery,
  ) => Promise<RootTreeWordPageRow>
  listDecks: () => Promise<RootTreeDeckRow[]>
  /** 批量取学习状态（用于不熟悉度；缺失时降级为全部 null，不阻塞建树） */
  getStates?: (wordIds: readonly string[]) => Promise<RootTreeStateRow[]>
}

const DEFAULT_DEPS: RootTreeSourceDeps = {
  getWords,
  getWordsPage,
  listDecks,
  getStates: (wordIds) => getStates(wordIds),
}

function depsOf(overrides?: Partial<RootTreeSourceDeps>): RootTreeSourceDeps {
  return { ...DEFAULT_DEPS, ...(overrides ?? {}) }
}

/**
 * 词库详情页「当前筛选结果」的全部 wordId（分页累加，直到 total）。
 * 与列表页同一查询口径（filter/search/sort/direction/dimension），保证「看到什么就导出什么」。
 */
export async function loadDeckFilterWordIds(
  query: DeckFilterQuery,
  deps?: Partial<RootTreeSourceDeps>,
): Promise<string[]> {
  const source = depsOf(deps)
  const ids: string[] = []
  let offset = 0
  while (ids.length < ROOT_TREE_ALL_MAX_WORDS) {
    const page = await source.getWordsPage(query.deckId, {
      offset,
      limit: ROOT_TREE_WORD_PAGE_SIZE,
      filter: query.filter ?? 'all',
      ...(query.search?.trim() ? { search: query.search.trim() } : {}),
      sort: query.sort ?? 'order',
      direction: query.direction ?? 'asc',
      dimension: query.dimension ?? 'meaning',
    })
    for (const word of page.words) if (word.id) ids.push(word.id)
    if (page.words.length === 0) break
    offset += page.words.length
    if (offset >= page.total) break
  }
  return ids.slice(0, ROOT_TREE_ALL_MAX_WORDS)
}

/** 「全部英语词根缀」范围：内置词库（无 builtin 时退回默认词库） */
export function pickAllScopeDecks<T extends { builtinKey?: string; source?: string; isDefault?: boolean }>(
  decks: T[],
): T[] {
  const builtin = decks.filter((deck) => Boolean(deck.builtinKey) || deck.source === 'builtin')
  if (builtin.length > 0) return builtin
  const fallback = decks.find((deck) => deck.isDefault) ?? decks[0]
  return fallback ? [fallback] : []
}

/** 内置 deck 分批拉词（每批 ≤500；累计到上限或词库末尾停止） */
export async function loadAllScopeWords(
  onProgress?: (loadedWords: number) => void,
  isAlive: () => boolean = () => true,
  deps?: Partial<RootTreeSourceDeps>,
): Promise<RootAffixTreeWordInput[]> {
  const source = depsOf(deps)
  const decks = pickAllScopeDecks(await source.listDecks())
  const words: RootAffixTreeWordInput[] = []
  for (const deck of decks) {
    let offset = 0
    while (isAlive() && words.length < ROOT_TREE_ALL_MAX_WORDS) {
      const page = await source.getWordsPage(deck.id, {
        offset,
        limit: ROOT_TREE_WORD_PAGE_SIZE,
        filter: 'all',
      })
      for (const word of page.words) words.push(toRootAffixTreeWordInput(word))
      onProgress?.(words.length)
      if (page.words.length === 0) break
      offset += page.words.length
      if (offset >= page.total) break
    }
    if (!isAlive() || words.length >= ROOT_TREE_ALL_MAX_WORDS) break
  }
  return words
}

/**
 * 给词集补「不熟悉度」（只读）：批量取 states → 词级 clicks/encounters 均值。
 * 取状态失败时静默降级（全部 null），不影响树构建。
 */
export async function attachUnfamiliarity(
  words: readonly RootAffixTreeWordInput[],
  deps?: Partial<RootTreeSourceDeps>,
): Promise<RootAffixTreeWordInput[]> {
  if (words.length === 0) return []
  const source = depsOf(deps)
  const reader = source.getStates
  if (!reader) return words.map((word) => ({ ...word, unfamiliarity: null }))
  const ids = words.map((word) => word.wordId).filter((id) => id.length > 0)
  const byId = new Map<string, number | null>()
  /** wordId → (节点 key → 该词根缀自身的不熟悉度) */
  const partById = new Map<string, Record<string, number>>()
  try {
    // 分块读取：大词集（全部英语词根缀 1w+ 词）一次 bulkGet 会卡主线程
    for (let index = 0; index < ids.length; index += ROOT_TREE_WORD_PAGE_SIZE) {
      const chunk = ids.slice(index, index + ROOT_TREE_WORD_PAGE_SIZE)
      const rows = await reader(chunk)
      for (const row of rows) {
        if (!row?.wordId) continue
        byId.set(row.wordId, wordUnfamiliarityFromStats(row.meaningStats))
        const parts: Record<string, number> = {}
        for (const [key, stat] of Object.entries(row.partStats ?? {})) {
          const encounters = Number(stat?.encounters)
          const clicks = Number(stat?.clicks)
          if (!Number.isFinite(encounters) || encounters <= 0) continue
          if (!Number.isFinite(clicks) || clicks < 0) continue
          parts[key] = Math.max(0, Math.min(1, clicks / encounters))
        }
        if (Object.keys(parts).length > 0) partById.set(row.wordId, parts)
      }
    }
  } catch {
    return words.map((word) => ({ ...word, unfamiliarity: null, partUnfamiliarity: null }))
  }
  return words.map((word) => ({
    ...word,
    unfamiliarity: byId.get(word.wordId) ?? null,
    partUnfamiliarity: partById.get(word.wordId) ?? null,
  }))
}

/** 按 wordId 批量取词（today / deck-filter 共用；分批避免单次 bulkGet 过大） */
export async function loadWordsByIds(
  wordIds: readonly string[],
  onProgress?: (loadedWords: number) => void,
  isAlive: () => boolean = () => true,
  deps?: Partial<RootTreeSourceDeps>,
): Promise<RootAffixTreeWordInput[]> {
  const source = depsOf(deps)
  const ids = wordIds.slice(0, ROOT_TREE_ALL_MAX_WORDS)
  const words: RootAffixTreeWordInput[] = []
  for (let index = 0; index < ids.length; index += ROOT_TREE_WORD_PAGE_SIZE) {
    if (!isAlive()) break
    const chunk = ids.slice(index, index + ROOT_TREE_WORD_PAGE_SIZE)
    const rows = await source.getWords(chunk)
    for (const word of rows) words.push(toRootAffixTreeWordInput(word))
    onProgress?.(words.length)
  }
  return words
}

/** 树页统一入口：按交接请求的 source 取词 */
export async function loadWordsForRequest(
  request: RootTreeRequest,
  onProgress?: (loadedWords: number) => void,
  isAlive: () => boolean = () => true,
  deps?: Partial<RootTreeSourceDeps>,
): Promise<RootAffixTreeWordInput[]> {
  const words =
    request.source === 'all'
      ? await loadAllScopeWords(onProgress, isAlive, deps)
      : await loadWordsByIds(request.wordIds, onProgress, isAlive, deps)
  // 0.21.0：附上词级不熟悉度（供树「按不熟悉排名」；只读，失败降级为 null）
  return attachUnfamiliarity(words, deps)
}
