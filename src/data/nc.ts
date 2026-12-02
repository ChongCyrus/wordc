/** task-164：nc（用户标记“不能从生成元直接理解”的含义）。存 Word 字段，不进 packItems，AI apply 不覆盖。 */
import { getDb } from './db'
import { saveWordOverlay } from './content-write-source'
import type { Word } from '../core/types'

async function getWordOrThrow(wordId: string): Promise<Word> {
  const word = await getDb().words.get(wordId)
  if (!word) throw new Error(`单词不存在：${wordId}`)
  return word
}

/** 读取 nc 含义 id 列表（按 Word.meanings 顺序返回，过滤已不存在的 id） */
export async function getNcMeaningIds(wordId: string): Promise<string[]> {
  const word = await getWordOrThrow(wordId)
  const order = new Map(word.meanings.map((meaning) => [meaning.id, meaning.id]))
  return (word.ncMeaningIds ?? []).filter((id) => order.has(id))
}

/** 设置 nc（去重/过滤非法含义 id；传空数组 = 清空）；返回保存后的列表 */
export async function setNcMeaningIds(wordId: string, meaningIds: string[]): Promise<string[]> {
  const word = await getWordOrThrow(wordId)
  const valid = new Set(word.meanings.map((meaning) => meaning.id))
  const next = [...new Set(meaningIds)].filter((id) => valid.has(id))
  if (next.length > 0) word.ncMeaningIds = next
  else delete word.ncMeaningIds
  await saveWordOverlay(word)
  return next
}

export async function clearNcMeaningIds(wordId: string): Promise<void> {
  await setNcMeaningIds(wordId, [])
}

// 兼容简短 API 名（dev-ui 可直接用）
export const getNc = getNcMeaningIds
export const setNc = setNcMeaningIds
export const clearNc = clearNcMeaningIds

// ============ 0.23.0：一键标 nc（依据引申图的「本义/核心义」） ============

/** 生成元的文字表述（优先 rootLabel；否则取引申图文字里的「本义/核心义」行） */
export interface NcRootSource {
  rootLabel: string
  /** 引申图文字原文（可为空） */
  text?: string
  /** 第一段「本义/核心义」原文（可为空） */
  firstParagraph?: string
}

/** 从引申图内容提取「本义/核心义」；没有则返回 null（= 不具备一键标 nc 的前提） */
export function ncRootSourceOf(
  map: { rootLabel?: string; text?: string; mermaid?: string } | null | undefined,
): NcRootSource | null {
  if (!map) return null
  const text = String(map.text ?? '').trim()
  const lines = text ? text.replace(/\r\n?/g, '\n').split('\n').map((line) => line.trim()).filter(Boolean) : []
  const firstParagraph =
    lines.find((line) => /^(?:[-*]\s*)?(本义|核心义)/.test(line)) ??
    lines.find((line) => /(本义|核心义)[：:]/.test(line)) ??
    ''
  const rootLabel = String(map.rootLabel ?? '').trim()
  if (!rootLabel && !firstParagraph) return null
  return {
    rootLabel: rootLabel || firstParagraph.replace(/^[-*]\s*/, '').replace(/^>\s*/, ''),
    ...(text ? { text } : {}),
    ...(firstParagraph ? { firstParagraph: firstParagraph.replace(/^[-*]\s*/, '').replace(/^>\s*/, '') } : {}),
  }
}

export interface NcCandidateMeaning {
  index: number
  cn: string
  pos?: string
}

/**
 * 一键标 nc 的候选含义：默认排除已标记「不常考」的含义（与 0.22.0 引申图 AI 设置同口径）。
 * index 保留**原始 1 起序号**（AI 返回的索引对回原词含义，不重排）。
 * 全部含义都被标为不常考 → 回退全量（否则无可标对象）。
 */
export function ncCandidateMeanings(
  word:
    | {
        meanings?: Array<{ id?: string; meaningId?: string; cn: string; pos?: string }> | null
        rareMeaningIds?: string[] | null
      }
    | null
    | undefined,
  options: { excludeRare?: boolean } = {},
): NcCandidateMeaning[] {
  const list = Array.isArray(word?.meanings) ? word!.meanings : []
  const all = list.map((meaning, index) => ({
    index: index + 1,
    cn: meaning.cn,
    ...(meaning.pos ? { pos: meaning.pos } : {}),
  }))
  if (options.excludeRare !== true) return all
  const rare = new Set(word?.rareMeaningIds ?? [])
  if (rare.size === 0) return all
  const kept = all.filter((meaning) => {
    const source = list[meaning.index - 1]
    return !rare.has(source?.id ?? source?.meaningId ?? '')
  })
  return kept.length === 0 ? all : kept
}

/** 把 AI 返回的 1 起序号映射成含义 id（过滤越界/非整数/重复） */
export function ncMeaningIdsFromIndexes(
  meanings: Array<{ id?: string; meaningId?: string }>,
  indexes: readonly number[],
): string[] {
  const out: string[] = []
  for (const index of indexes) {
    if (!Number.isInteger(index) || index < 1 || index > meanings.length) continue
    const source = meanings[index - 1]
    const id = source?.id ?? source?.meaningId
    if (id && !out.includes(id)) out.push(id)
  }
  return out
}

/**
 * 应用 nc 标记：与已有 `ncMeaningIds` **取并集**（不覆盖用户手工标记）。
 * 返回保存后的完整 nc 列表。
 */
export async function applyNcMeaningIds(
  wordId: string,
  meaningIds: readonly string[],
  deps: {
    getExisting?: (wordId: string) => Promise<string[]>
    set?: (wordId: string, ids: string[]) => Promise<string[]>
  } = {},
): Promise<string[]> {
  const readExisting = deps.getExisting ?? getNcMeaningIds
  const write = deps.set ?? setNcMeaningIds
  const existing = await readExisting(wordId)
  const next = [...new Set([...existing, ...meaningIds])]
  if (next.length === existing.length) return existing
  return write(wordId, next)
}

/**
 * 0.23.0：按**原始 1 起序号**把 nc 写回（并集，不覆盖手工标记）。
 * 供批量生成（高级筛选 AI 生成）在单条成功后立即落库。
 */
export async function appendNcMeaningIdsByIndexes(
  wordId: string,
  indexes: readonly number[],
): Promise<string[]> {
  const word = await getDb().words.get(wordId)
  if (!word) throw new Error(`单词不存在：${wordId}`)
  const ids = ncMeaningIdsFromIndexes(word.meanings, indexes)
  if (ids.length === 0) return getNcMeaningIds(wordId)
  return applyNcMeaningIds(wordId, ids)
}
