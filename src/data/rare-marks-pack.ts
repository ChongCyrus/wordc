/**
 * 2026-12-09：「不常考标记包」导入（离线生成 → 导入本机）
 *
 * 用途：用户在别处（例如 AI 批量标注）生成好「哪些含义不常考」的结果后，
 * 打包成 JSON 导入，避免必须在 App 内联网跑一遍。
 *
 * 包格式（format 固定，便于校验与未来扩展）：
 * {
 *   "format": "momo-rare-marks",
 *   "formatVersion": 1,
 *   "kind": "rare-meanings",
 *   "createdAt": 1765000000000,
 *   "meta": { "source": "...", "units": ["基础词 Unit 1", ...] },
 *   "items": [
 *     { "headword": "embrace", "rareMeaningIndexes": [2] }
 *   ]
 * }
 *
 * 导入语义：
 * - 按 headwordLower 在**指定词库**内匹配（不跨库，避免误标）
 * - rareMeaningIndexes 是 1 起、对应 word.meanings 的顺序
 * - **合并**写入（不覆盖用户已有标记），并 stamp rareMarkCheckedAt
 * - 匹配不到的词计入 skipped（不报错，便于部分导入）
 */
import { getDb } from './db'
import { getSettings } from './settings.repo'
import { applyRareMarkResults } from './rare-meanings'

export const RARE_MARKS_PACK_FORMAT = 'momo-rare-marks'
export const RARE_MARKS_PACK_VERSION = 1

export interface RareMarksPackItem {
  headword: string
  rareMeaningIndexes: number[]
}

export interface RareMarksPack {
  format: string
  formatVersion: number
  kind?: string
  createdAt?: number
  meta?: Record<string, unknown>
  items: RareMarksPackItem[]
}

export interface RareMarksImportReport {
  ok: boolean
  /** 包里条目数 */
  total: number
  /** 成功应用（含「无标记但已记录检查时间」） */
  applied: number
  /** 词库里找不到该词 */
  skippedUnknown: number
  /** index 全部越界（该词含义数变了） */
  skippedOutOfRange: number
  /** 写入失败 */
  failed: Array<{ headword: string; error: string }>
  /** 词库 id / 名称，便于用户确认导对了库 */
  deckId?: string
  error?: string
}

export function parseRareMarksPack(text: string): { ok: true; pack: RareMarksPack } | { ok: false; error: string } {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return { ok: false, error: '不是合法 JSON' }
  }
  const obj = raw as Partial<RareMarksPack> | null
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { ok: false, error: '包内容必须是 JSON 对象' }
  if (obj.format !== RARE_MARKS_PACK_FORMAT) {
    return { ok: false, error: `不是不常考标记包（format 应为 ${RARE_MARKS_PACK_FORMAT}）` }
  }
  if (!Array.isArray(obj.items)) return { ok: false, error: '缺少 items 数组' }
  const items: RareMarksPackItem[] = []
  for (const [i, item] of obj.items.entries()) {
    const row = item as { headword?: unknown; rareMeaningIndexes?: unknown } | null
    const headword = typeof row?.headword === 'string' ? row.headword.trim() : ''
    if (!headword) return { ok: false, error: `第 ${i + 1} 条缺少 headword` }
    const arr = row?.rareMeaningIndexes
    if (!Array.isArray(arr)) return { ok: false, error: `第 ${i + 1} 条（${headword}）缺少 rareMeaningIndexes 数组` }
    const indexes = arr.filter((n): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 1)
    items.push({ headword, rareMeaningIndexes: [...new Set(indexes)].sort((a, b) => a - b) })
  }
  return {
    ok: true,
    pack: {
      format: obj.format!,
      formatVersion: Number(obj.formatVersion ?? RARE_MARKS_PACK_VERSION),
      ...(obj.kind ? { kind: obj.kind } : {}),
      ...(obj.createdAt != null ? { createdAt: Number(obj.createdAt) } : {}),
      ...(obj.meta ? { meta: obj.meta as Record<string, unknown> } : {}),
      items,
    },
  }
}

/**
 * 应用标记包。
 * @param deckId 目标词库；省略则用设置里的当前词库
 */
export async function importRareMarksPack(
  pack: RareMarksPack,
  opts: { deckId?: string; onProgress?: (p: { done: number; total: number }) => void } = {},
): Promise<RareMarksImportReport> {
  const report: RareMarksImportReport = {
    ok: false,
    total: pack.items.length,
    applied: 0,
    skippedUnknown: 0,
    skippedOutOfRange: 0,
    failed: [],
  }
  try {
    const db = getDb()
    let deckId = opts.deckId
    if (!deckId) {
      const settings = await getSettings()
      deckId = settings['data.selectedDeckId'] || undefined
    }
    if (!deckId) return { ...report, error: '没有指定词库，也没有当前词库' }
    report.deckId = deckId

    const deck = await db.decks.get(deckId)
    const words = await db.words.where('deckId').equals(deckId).toArray()
    const byLower = new Map(words.map((w) => [w.headwordLower, w]))
    const byHeadword = new Map(words.map((w) => [w.headword.toLowerCase(), w]))

    const applyItems: Array<{ wordId: string; rareMeaningIndexes: number[]; headword: string }> = []
    for (const item of pack.items) {
      const lower = item.headword.toLowerCase()
      const word = byLower.get(lower) ?? byHeadword.get(lower)
      if (!word) {
        report.skippedUnknown += 1
        continue
      }
      const max = word.meanings.length
      const valid = item.rareMeaningIndexes.filter((i) => i >= 1 && i <= max)
      if (item.rareMeaningIndexes.length > 0 && valid.length === 0) {
        report.skippedOutOfRange += 1
        continue
      }
      applyItems.push({ wordId: word.id, rareMeaningIndexes: valid, headword: item.headword })
    }

    // 分批应用（applyRareMarkResults 内部会合并 + stamp checkedAt）
    const BATCH = 50
    for (let i = 0; i < applyItems.length; i += BATCH) {
      const slice = applyItems.slice(i, i + BATCH)
      const result = await applyRareMarkResults(
        slice.map((s) => ({ wordId: s.wordId, rareMeaningIndexes: s.rareMeaningIndexes })),
      )
      report.applied += result.checked
      for (const f of result.failed) {
        const hit = slice.find((s) => s.wordId === f.wordId)
        report.failed.push({ headword: hit?.headword ?? f.wordId, error: f.error })
      }
      opts.onProgress?.({ done: Math.min(i + BATCH, applyItems.length), total: applyItems.length })
    }

    report.ok = report.failed.length === 0
    void deck
    return report
  } catch (error) {
    return { ...report, error: error instanceof Error ? error.message : String(error) }
  }
}
