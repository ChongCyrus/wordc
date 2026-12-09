/**
 * 2026-12-09：`rareMarkCheckedAt` 一次性补写（历史数据修复）
 *
 * 背景：0.23.16 补的 `rare-meanings.applyItem` 直接写 `rareMeaningIds`
 * 却没写 `rareMarkCheckedAt`，导致这些被 AI 标记过的词在
 * `rareMarkStatusOf()` 里被判为 'unchecked'，
 * 高级筛选的「已标记 / 未标记」都查不到它们。
 *
 * 0.23.20 已修写入逻辑，但**历史数据仍是脏的**：
 * 有标记但没有 checkedAt。本模块做一次性补写。
 *
 * 判据（只补确定该补的）：
 *   - 有 `rareMeaningIds`（非空）或 `rareCoreSenses`（非空）
 *   - 且 `rareMarkCheckedAt` 为空
 *   → 说明「确实做过标记，只是没记检查时间」，补上 checkedAt。
 *
 * 不动的：
 *   - 无任何标记的词（保持 unchecked，符合语义：可能真没检查过）
 *   - 已有 checkedAt 的词（幂等）
 */
import { getDb } from './db'
import { RARE_MARK_VERSION } from './rare-meanings'
import { saveWordOverlay } from './content-write-source'
import { withDataWriteLock } from './write-lock'

export interface RareMarkBackfillChange {
  wordId: string
  headword: string
  rareMeaningCount: number
  rareCoreSenseCount: number
}

export interface RareMarkBackfillResult {
  ok: boolean
  dryRun: boolean
  scanned: number
  /** 需要补写（dryRun 时是「将要补写」） */
  changes: RareMarkBackfillChange[]
  applied: number
  error?: string
}

export interface RareMarkBackfillOptions {
  dryRun?: boolean
  now?: number
  onProgress?: (progress: { done: number; total: number }) => void
}

/**
 * 扫描全库并补写 `rareMarkCheckedAt`。
 * 幂等：重复执行时第二次 changes 为空。
 */
export async function backfillRareMarkCheckedAt(
  opts: RareMarkBackfillOptions = {},
): Promise<RareMarkBackfillResult> {
  const dryRun = opts.dryRun === true
  const now = opts.now ?? Date.now()
  return withDataWriteLock(async () => {
    try {
      const db = getDb()
      const words = await db.words.toArray()
      const changes: RareMarkBackfillChange[] = []
      let applied = 0
      let done = 0
      for (const word of words) {
        done += 1
        if (done % 200 === 0) opts.onProgress?.({ done, total: words.length })
        const hasMeaningMarks = Array.isArray(word.rareMeaningIds) && word.rareMeaningIds.length > 0
        const hasCoreMarks = Array.isArray(word.rareCoreSenses) && word.rareCoreSenses.length > 0
        if (!hasMeaningMarks && !hasCoreMarks) continue
        if (word.rareMarkCheckedAt != null) continue
        changes.push({
          wordId: word.id,
          headword: word.headword,
          rareMeaningCount: word.rareMeaningIds?.length ?? 0,
          rareCoreSenseCount: word.rareCoreSenses?.length ?? 0,
        })
        if (!dryRun) {
          await saveWordOverlay({
            ...word,
            rareMarkCheckedAt: now,
            rareMarkVersion: word.rareMarkVersion ?? RARE_MARK_VERSION,
          })
          applied += 1
        }
      }
      opts.onProgress?.({ done: words.length, total: words.length })
      return { ok: true, dryRun, scanned: words.length, changes, applied }
    } catch (error) {
      return {
        ok: false,
        dryRun,
        scanned: 0,
        changes: [],
        applied: 0,
        error: error instanceof Error ? error.message : String(error),
      }
    }
  })
}
