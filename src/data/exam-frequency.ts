/**
 * 2026-12-12 用户需求：单词**本身**的考研频次判定。
 *
 * 与既有字段的区别（不要混用）：
 *   - `word.frequency`（大纲词频，来自词表数据，商业词表没有）
 *   - `word.examCount`（真题出现次数，来自词表数据）
 *   - 本模块的 `examLowFreq` / `examFrequencyScore` 是**判定结论**：
 *     由 AI、用户手工或导入数据包产生，可直接用于筛选 / 排序 / 每日加词。
 *
 * 为什么单独一套：词频原始数据并不覆盖所有词库，且「考研低频」是一个
 * 带语境判断的结论（同一词在通用语料高频，在考研真题可能几乎不出现）。
 */
import { getDb } from './db'
import { saveWordOverlay, saveWordOverlaysBatch } from './content-write-source'
import type { Word } from '../core/types'

async function getWordOrThrow(wordId: string): Promise<Word> {
  const word = await getDb().words.get(wordId)
  if (!word) throw new Error(`单词不存在：${wordId}`)
  return word
}

export type ExamFreqSource = 'ai' | 'manual' | 'import'

export interface ExamFreqPatch {
  /** 是否考研低频；null = 清除判定（回到未判定） */
  lowFreq?: boolean | null
  /** 高频程度 1–10；null = 清除 */
  score?: number | null
  source: ExamFreqSource
  /** 手工值保护：true 时不覆盖已有 manual 值（AI 调用默认 true） */
  skipIfManual?: boolean
}

export interface ExamFreqResult {
  ok: boolean
  /** 是否真的写入（被 manual 保护或值非法时可能未写） */
  written: boolean
  lowFreq?: boolean
  score?: number
  /** 未写入的原因 */
  reason?: 'manual-protected' | 'invalid-score' | 'unchanged'
}

function normalizeScore(input: unknown): number | null | undefined {
  if (input === null) return null
  if (typeof input !== 'number' || !Number.isFinite(input)) return undefined
  const rounded = Math.round(input)
  if (rounded < 1 || rounded > 10) return undefined
  return rounded
}

/**
 * 写入频次判定。
 * - `lowFreq` 与 `score` 可单独设置；未传的字段保持原值
 * - 传 `null` 表示清除该字段（回到未判定）
 * - `skipIfManual` 为 true 且现有来源是 manual 时直接跳过（AI 不覆盖用户手工值）
 */
export async function setExamFrequency(wordId: string, patch: ExamFreqPatch): Promise<ExamFreqResult> {
  const word = await getWordOrThrow(wordId)

  if (patch.skipIfManual && word.examFreqSource === 'manual' && patch.source !== 'manual') {
    return { ok: true, written: false, reason: 'manual-protected' }
  }

  let score: number | null | undefined
  if (patch.score !== undefined) {
    score = normalizeScore(patch.score)
    if (score === undefined) return { ok: false, written: false, reason: 'invalid-score' }
  }

  // 两个字段都清空 → 整个判定撤销，回到「未判定」
  const nextScore = score !== undefined ? score : word.examFrequencyScore ?? null
  const nextLow = patch.lowFreq !== undefined ? patch.lowFreq : word.examLowFreq ?? null

  if (nextScore === null && nextLow === null) {
    delete word.examFrequencyScore
    delete word.examLowFreq
    delete word.examFreqCheckedAt
    delete word.examFreqSource
  } else {
    if (nextScore !== null) word.examFrequencyScore = nextScore
    else delete word.examFrequencyScore
    /*
     * lowFreq 与 score 必须自洽：score<=3 → lowFreq=true。
     * 若调用方只给 score，lowFreq 自动推导；若只给 lowFreq，score 保持不变。
     */
    const low = patch.lowFreq !== undefined ? patch.lowFreq : nextScore !== null ? nextScore <= 3 : nextLow === true
    word.examLowFreq = Boolean(low)
    word.examFreqCheckedAt = Date.now()
    word.examFreqSource = patch.source
  }

  await saveWordOverlay(word)
  return {
    ok: true,
    written: true,
    ...(word.examLowFreq !== undefined ? { lowFreq: word.examLowFreq } : {}),
    ...(word.examFrequencyScore !== undefined ? { score: word.examFrequencyScore } : {}),
  }
}

/** 批量写入（导入数据包用）；返回统计 */
export async function setExamFrequencyBatch(
  items: Array<{ wordId: string; lowFreq?: boolean; score?: number }>,
  source: ExamFreqSource = 'import',
): Promise<{ written: number; failed: Array<{ wordId: string; error: string }> }> {
  let written = 0
  const failed: Array<{ wordId: string; error: string }> = []
  for (const item of items) {
    try {
      const r = await setExamFrequency(item.wordId, {
        lowFreq: item.lowFreq,
        score: item.score,
        source,
      })
      if (r.written) written += 1
      else if (r.reason) failed.push({ wordId: item.wordId, error: r.reason })
    } catch (error) {
      failed.push({ wordId: item.wordId, error: error instanceof Error ? error.message : String(error) })
    }
  }
  return { written, failed }
}

// ============ 数据包导入（2026-12-12） ============

export const EXAM_FREQ_PACK_FORMAT = 'momo-exam-freq'
export const EXAM_FREQ_PACK_VERSION = 1

export interface ExamFreqPackItem {
  headword: string
  examFrequencyScore: number
  examLowFreq?: boolean
}

export interface ExamFreqPack {
  format: string
  formatVersion: number
  kind?: string
  createdAt?: number
  meta?: Record<string, unknown>
  items: ExamFreqPackItem[]
}

export interface ExamFreqImportReport {
  ok: boolean
  total: number
  applied: number
  skippedUnknown: number
  skippedInvalid: number
  failed: Array<{ headword: string; error: string }>
  /** 回读校验：抽查了多少个词、其中有多少确实带上了频次 */
  verified?: number
  verifySample?: number
  deckId?: string
  error?: string
}

export function parseExamFreqPack(
  text: string,
): { ok: true; pack: ExamFreqPack } | { ok: false; error: string } {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return { ok: false, error: '不是合法 JSON' }
  }
  const obj = raw as Partial<ExamFreqPack> | null
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { ok: false, error: '包内容必须是 JSON 对象' }
  if (obj.format !== EXAM_FREQ_PACK_FORMAT) {
    return { ok: false, error: `不是考研频次包（format 应为 ${EXAM_FREQ_PACK_FORMAT}）` }
  }
  if (!Array.isArray(obj.items)) return { ok: false, error: '缺少 items 数组' }
  const items: ExamFreqPackItem[] = []
  for (const [i, item] of obj.items.entries()) {
    const row = item as { headword?: unknown; examFrequencyScore?: unknown; examLowFreq?: unknown } | null
    const headword = typeof row?.headword === 'string' ? row.headword.trim() : ''
    if (!headword) return { ok: false, error: `第 ${i + 1} 条缺少 headword` }
    const score = typeof row?.examFrequencyScore === 'number' ? Math.round(row.examFrequencyScore) : NaN
    if (!Number.isFinite(score) || score < 1 || score > 10) {
      return { ok: false, error: `第 ${i + 1} 条（${headword}）examFrequencyScore 必须是 1–10` }
    }
    items.push({
      headword,
      examFrequencyScore: score,
      examLowFreq: typeof row?.examLowFreq === 'boolean' ? row.examLowFreq : score <= 3,
    })
  }
  return {
    ok: true,
    pack: {
      format: obj.format!,
      formatVersion: Number(obj.formatVersion ?? EXAM_FREQ_PACK_VERSION),
      ...(obj.kind ? { kind: obj.kind } : {}),
      ...(obj.createdAt != null ? { createdAt: Number(obj.createdAt) } : {}),
      ...(obj.meta ? { meta: obj.meta as Record<string, unknown> } : {}),
      items,
    },
  }
}

/**
 * 导入考研频次包（按词形在当前词库匹配）。
 * 不覆盖 `manual` 来源的判定（用户手工值优先）。
 */
export async function importExamFreqPack(
  pack: ExamFreqPack,
  opts: { deckId?: string; overwriteManual?: boolean; onProgress?: (p: { done: number; total: number }) => void } = {},
): Promise<ExamFreqImportReport> {
  const report: ExamFreqImportReport = {
    ok: false,
    total: pack.items.length,
    applied: 0,
    skippedUnknown: 0,
    skippedInvalid: 0,
    failed: [],
  }
  try {
    const db = getDb()
    /*
     * 2026-12-12 根因修复（用户三次反馈「导入成功但仍是未判定」）：
     *
     * 原实现**只在「当前选中词库」里按词形匹配**。但用户实际学习的词库
     * 可能不是 settings.data.selectedDeckId 指向的那个（例如在词库详情里
     * 看的是商业词表，而 selectedDeckId 还是别的库），于是 byLower 为空 →
     * 所有词都 skippedUnknown → applied=0，UI 却只是「已应用 0 个词」，
     * 看起来像成功。
     *
     * 现在：**跨全部词库按 headwordLower 匹配**（频次是单词本身的属性，
     * 与哪个词库无关；同一个词在多个库里应拿到同一频次）。
     * 若调用方显式传 deckId，仍只在该库内匹配（保持可控）。
     */
    let deckId = opts.deckId
    let words: Word[]
    if (deckId) {
      words = await db.words.where('deckId').equals(deckId).toArray()
    } else {
      words = await db.words.toArray()
      const { getSettings } = await import('./settings.repo')
      const selected = (await getSettings())['data.selectedDeckId']
      if (selected) report.deckId = selected
    }
    if (words.length === 0) {
      return {
        ...report,
        error: '词库里读不到任何单词（本地内容库可能未加载），请重启 App 后重试',
      }
    }
    /*
     * 同一 headwordLower 可能在多个词库出现 → 全部写入（频次与词库无关）。
     */
    const byLower = new Map<string, Word[]>()
    for (const w of words) {
      const key = w.headwordLower
      const list = byLower.get(key)
      if (list) list.push(w)
      else byLower.set(key, [w])
    }

    /*
     * 2026-12-12 性能修复（用户反馈「导入太慢」）：
     *
     * 原实现逐词 setExamFrequency → 每个词一次读库 + 一次写库（含 SQLite 桥往返）。
     * 2542 词 ≈ 5000 次往返，手机上要几十秒且中途看不到进度。
     *
     * 现在：先算出所有要改的 Word（内存中一次 bulkGet 已完成），
     * 再**分批批量写**（每批 200 个），往返次数从 5000+ 降到约 13 次。
     */
    const now = Date.now()
    const toWrite: Word[] = []
    for (const item of pack.items) {
      const matched = byLower.get(item.headword.toLowerCase())
      if (!matched || matched.length === 0) {
        report.skippedUnknown += 1
        continue
      }
      const score = item.examFrequencyScore
      if (!Number.isInteger(score) || score < 1 || score > 10) {
        report.skippedInvalid += 1
        continue
      }
      let wroteOne = false
      for (const word of matched) {
        if (word.examFreqSource === 'manual' && !opts.overwriteManual) continue
        toWrite.push({
          ...word,
          examFrequencyScore: score,
          examLowFreq: typeof item.examLowFreq === 'boolean' ? item.examLowFreq : score <= 3,
          examFreqCheckedAt: now,
          examFreqSource: 'import',
        })
        wroteOne = true
      }
      if (!wroteOne) report.skippedInvalid += 1
    }

    /*
     * 原生 contentWrite 单次上限 2000 条（SqliteDao.CONTENT_MAX_ROWS）；
     * 取 500 兼顾内存与往返次数：2542 词只需 6 次原生调用。
     */
    const BATCH = 500
    for (let i = 0; i < toWrite.length; i += BATCH) {
      const slice = toWrite.slice(i, i + BATCH)
      try {
        await saveWordOverlaysBatch(slice)
        report.applied += slice.length
      } catch (error) {
        for (const w of slice) {
          report.failed.push({
            headword: w.headword,
            error: error instanceof Error ? error.message : String(error),
          })
        }
      }
      opts.onProgress?.({ done: Math.min(i + BATCH, toWrite.length), total: toWrite.length })
    }
    /*
     * 2026-12-12 诊断（用户报「导入成功但看不到频次」）：
     * 写完立即回读几个词，确认值真的落到 words 表里。
     * 若回读为空，说明写入路径有问题（例如 SQLite 模式下 cache 被后续重建覆盖），
     * 这份诊断能让 UI 直接报出来，而不是让用户猜。
     */
    try {
      const sample = toWrite.slice(0, Math.min(5, toWrite.length))
      const reread = await db.words.bulkGet(sample.map((w) => w.id))
      const verified = reread.filter((w) => typeof w?.examFrequencyScore === 'number').length
      if (sample.length > 0 && verified === 0) {
        report.error =
          '写入后回读不到频次：可能是缓存被覆盖，请重启 App 后重新导入（若仍失败请反馈）'
      }
      report.verified = verified
      report.verifySample = sample.length
    } catch {
      /* 诊断失败不影响导入结果 */
    }

    report.ok = report.failed.length === 0
    return report
  } catch (error) {
    return { ...report, error: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * 2026-12-12 诊断：把「频次数据在本机到底是什么状态」写成文本报告。
 *
 * 为什么需要：用户三次反馈「导入成功但注释面仍显示未判定」，
 * 而单看 UI 无法区分「词库不匹配 / 写入失败 / 读取路径没带上」。
 * 这份报告把三个环节的实际数据都打出来，一次定位。
 */
export async function buildExamFreqDiagnostic(): Promise<string> {
  const lines: string[] = []
  const db = getDb()
  const stamp = new Date().toISOString()
  lines.push(`考研频次诊断 @ ${stamp}`)
  lines.push('')

  try {
    const { getSettings } = await import('./settings.repo')
    const selected = (await getSettings())['data.selectedDeckId']
    lines.push(`当前选中词库 id: ${String(selected ?? '(空)')}`)
  } catch (error) {
    lines.push(`读设置失败: ${error instanceof Error ? error.message : String(error)}`)
  }
  lines.push('')

  try {
    const decks = await db.decks.toArray()
    lines.push(`词库数: ${decks.length}`)
    const allWords = await db.words.toArray()
    lines.push(`words 表总词数: ${allWords.length}`)
    lines.push('')

    lines.push('各词库词数 / 其中已判定频次数:')
    const byDeck = new Map<string, { total: number; scored: number }>()
    for (const w of allWords) {
      const entry = byDeck.get(w.deckId) ?? { total: 0, scored: 0 }
      entry.total += 1
      if (typeof w.examFrequencyScore === 'number') entry.scored += 1
      byDeck.set(w.deckId, entry)
    }
    for (const deck of decks) {
      const entry = byDeck.get(deck.id) ?? { total: 0, scored: 0 }
      const known = ['kaoyan-2027-dagang', 'kaoyan-2027-dagang'].includes(deck.id) ? ' [内置]' : ''
      lines.push(`  ${deck.id}${known}「${deck.name}」: ${entry.total} 词，已判定 ${entry.scored}`)
    }
    lines.push('')

    const scored = allWords.filter((w) => typeof w.examFrequencyScore === 'number')
    lines.push(`全库已判定频次: ${scored.length} / ${allWords.length}`)
    lines.push('')
    lines.push('抽样（前 15 个已判定的词）:')
    for (const w of scored.slice(0, 15)) {
      lines.push(
        `  ${w.headword} = ${w.examFrequencyScore}/10${w.examLowFreq ? '（低频）' : ''} · 来源 ${w.examFreqSource ?? '?'}`,
      )
    }
    lines.push('')
    lines.push('关键抽查:')
    for (const probe of ['inhibit', 'abdomen', 'above', 'abrupt']) {
      const hit = allWords.find((w) => w.headwordLower === probe)
      if (!hit) {
        lines.push(`  ${probe}: 本机 words 表里没有这个词`)
      } else {
        lines.push(
          `  ${probe}: deck=${hit.deckId} score=${
            typeof hit.examFrequencyScore === 'number' ? hit.examFrequencyScore : '未判定'
          } source=${hit.examFreqSource ?? '-'}`,
        )
      }
    }
  } catch (error) {
    lines.push(`读 words 失败: ${error instanceof Error ? error.message : String(error)}`)
  }
  return lines.join('\n')
}
