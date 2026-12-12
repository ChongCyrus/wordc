/**
 * 0.14/0.15：内容写源 + 内置词 overlay 统一写入口（root/notes 样板）。
 *
 * 0.17 single-source（v15 一次性迁移已删除，内容由 APK 内置 seed 库提供）：
 * - 原生 APK（MomoBridge momo-apk + 原生 SQLite 可用）= SQLite 唯一事实源，getContentWriteSource() 恒为 sqlite；
 * - Web/PWA = IDB 唯一事实源，永远不出现 sqlite 写源；
 * - emergency rollback 仅内部/调试：meta `contentWriteSourceEmergency` 覆盖为 idb。
 */
import { isSqliteAvailable } from './native-sqlite'
import { getDb } from './db'
import { getSettings, updateSettings } from './settings.repo'
import { wordOverlayOf } from './content-snapshot'
import { writeContentRows } from './content-store'
import type { Word } from '../core'

export type ContentWriteSource = 'idb' | 'sqlite'
/** 0.14 遗留 settings（0.15 只作迁移输入/兼容镜像，不再由用户切换） */
export const CONTENT_WRITE_SOURCE_KEY = 'data.contentWriteSource'
/** 0.15 emergency rollback（仅内部/调试）：{ source:'idb', at, reason } 时 getContentWriteSource 返回 idb */
export const CONTENT_WRITE_SOURCE_EMERGENCY_KEY = 'contentWriteSourceEmergency'

export class ContentWriteError extends Error {
  code: string
  constructor(message: string, code = 'CONTENT_WRITE_FAILED') { super(message); this.code = code; this.name = 'ContentWriteError' }
}

/** 原生 APK WebView（MomoBridge.isNativeApp()==='momo-apk'） */
function isNativeApkRuntime(): boolean {
  try {
    const w = globalThis as unknown as { MomoBridge?: { isNativeApp?: () => string } }
    return w.MomoBridge?.isNativeApp?.() === 'momo-apk'
  } catch {
    return false
  }
}

/** 0.15：原生 APK 且原生 SQLite 可用 → 内容事实源必须是 SQLite */
export function isNativeContentSqliteRuntime(): boolean {
  return isNativeApkRuntime() && isSqliteAvailable()
}

/** 0.15：emergency override 是否把写源强制为 idb（仅内部/调试） */
export async function isContentSourceEmergencyIdb(): Promise<boolean> {
  try {
    const value = (await getDb().meta.get(CONTENT_WRITE_SOURCE_EMERGENCY_KEY))?.value as { source?: string } | undefined
    return value?.source === 'idb'
  } catch {
    return false
  }
}

export async function setContentSourceEmergencyIdb(reason = 'emergency-rollback'): Promise<void> {
  await getDb().meta.put({ key: CONTENT_WRITE_SOURCE_EMERGENCY_KEY, value: { source: 'idb', at: Date.now(), reason }, updatedAt: Date.now() })
}

export async function clearContentSourceEmergency(): Promise<void> {
  await getDb().meta.delete(CONTENT_WRITE_SOURCE_EMERGENCY_KEY)
}

/** 0.14 迁移输入：只读旧 settings 写源（v15 done 后不再作为运行时依据） */
export async function getLegacyContentWriteSource(): Promise<ContentWriteSource> {
  const settings = await getSettings().catch(() => ({} as Record<string, unknown>))
  return settings[CONTENT_WRITE_SOURCE_KEY] === 'sqlite' ? 'sqlite' : 'idb'
}

/**
 * 0.17：运行时内容写源（唯一判定入口）。
 * - 非原生 content runtime（Web/PWA/无原生 SQLite）→ idb（settings 残留 sqlite 也不认）
 * - native：emergency idb override > sqlite（v15 迁移已删除，原生恒 sqlite）
 */
export async function getContentWriteSource(): Promise<ContentWriteSource> {
  if (!isNativeContentSqliteRuntime()) {
    // 真实 Web/PWA（有 window）：IDB 唯一事实源，settings 残留 sqlite 也不认。
    // Node 测试环境（vitest env=node，无 window）沿用 0.14 settings 语义，
    // 供既有数据层测试用 settings+sqlite mock 模拟原生；生产 Web 不会走这条分支。
    if (typeof window === 'undefined') return getLegacyContentWriteSource()
    return 'idb'
  }
  if (await isContentSourceEmergencyIdb()) return 'idb'
  return 'sqlite'
}

export async function persistContentWriteSource(source: ContentWriteSource): Promise<void> {
  // 0.14 兼容镜像（native 运行时判定不再读它）
  await updateSettings({ [CONTENT_WRITE_SOURCE_KEY]: source }, { allowContentWriteSource: true })
}

export interface SaveWordContentResult { source: ContentWriteSource; revision: number }

/** 写内置词 overlay：sqlite 模式先写 content_kv（失败 fail-closed，不写 IDB），成功后写 IDB cache + 事件 */
export async function saveWordOverlay(word: Word, opts: { skipSqlite?: boolean } = {}): Promise<SaveWordContentResult> {
  const source = await getContentWriteSource()
  if (source === 'sqlite' && opts.skipSqlite !== true) {
    const overlay = wordOverlayOf(word as unknown as Record<string, unknown>)
    const result = await writeContentRows([{ key: `word-overlay:${word.id}`, kind: 'word-overlay', json: JSON.stringify(overlay), updatedAt: Date.now() }])
    if (!result.ok) throw new ContentWriteError(result.error ?? 'SQLite 内容写入失败', 'CONTENT_SQLITE_WRITE_FAILED')
    try {
      await getDb().words.put(word)
      // 0.19 H-1：内容 cache 已跟上这次 content_kv 写入（增量，不清 dirty；只有完整应用能证明对齐）
      const { noteContentIdbCacheApplied } = await import('./idb-cache')
      await noteContentIdbCacheApplied({ revision: result.revision, full: false, reason: 'word-overlay-applied' }).catch(() => undefined)
    } catch {
      const { markContentIdbCacheDirty } = await import('./idb-cache')
      await markContentIdbCacheDirty('word-overlay-cache-write-failed').catch(() => undefined)
    }
    try { if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('momo:content-changed', { detail: { type: 'word-overlay', key: word.id } })) } catch { /* ignore */ }
    return { source, revision: result.revision }
  }
  await getDb().words.put(word)
  try { if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('momo:content-changed', { detail: { type: 'word-overlay', key: word.id } })) } catch { /* ignore */ }
  return { source, revision: 0 }
}

/**
 * 2026-12-12：**批量**写 word overlay（性能修复）。
 *
 * 背景：导入 2542 个词的频次时，逐词调用 saveWordOverlay 会产生
 * 「每词一次读 + 一次写」的 SQLite 桥往返（5000+ 次），手机上几十秒。
 * 这里把所有 overlay 合并成**一次 writeContentRows** + **一次 bulkPut**，
 * 往返从 5000+ 降到个位数。
 *
 * 语义与 saveWordOverlay 保持一致：
 * - sqlite 模式：先写 content_kv（事实源），成功后写 IDB cache
 * - idb 模式：直接写 IDB
 */
export async function saveWordOverlaysBatch(words: Word[]): Promise<SaveWordContentResult> {
  if (words.length === 0) return { source: await getContentWriteSource(), revision: 0 }
  const source = await getContentWriteSource()
  const now = Date.now()
  if (source === 'sqlite') {
    const rows = words.map((word) => ({
      key: `word-overlay:${word.id}`,
      kind: 'word-overlay' as const,
      json: JSON.stringify(wordOverlayOf(word as unknown as Record<string, unknown>)),
      updatedAt: now,
    }))
    const result = await writeContentRows(rows)
    if (!result.ok) throw new ContentWriteError(result.error ?? 'SQLite 内容写入失败', 'CONTENT_SQLITE_WRITE_FAILED')
    try {
      await getDb().words.bulkPut(words)
      const { noteContentIdbCacheApplied } = await import('./idb-cache')
      await noteContentIdbCacheApplied({ revision: result.revision, full: false, reason: 'word-overlay-batch-applied' }).catch(
        () => undefined,
      )
    } catch {
      const { markContentIdbCacheDirty } = await import('./idb-cache')
      await markContentIdbCacheDirty('word-overlay-batch-cache-write-failed').catch(() => undefined)
    }
    try {
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('momo:content-changed', { detail: { type: 'word-overlay-batch', count: words.length } }))
      }
    } catch {
      /* ignore */
    }
    return { source, revision: result.revision }
  }
  await getDb().words.bulkPut(words)
  try {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('momo:content-changed', { detail: { type: 'word-overlay-batch', count: words.length } }))
    }
  } catch {
    /* ignore */
  }
  return { source, revision: 0 }
}

export interface ContentEntityRow { key: string; kind: 'deck' | 'word' | 'word-overlay' | 'pack' | 'pack-item' | 'content-reject' | 'meta'; json: string; updatedAt?: number; deleted?: boolean }
export interface SaveContentEntitiesResult { ok: boolean; written: number; revision: number; error?: string }

export async function applyContentCache(rows: ContentEntityRow[]): Promise<void> {
  const db = getDb()
  // 先写非 overlay 内容（deck/word/pack/...），最后应用 overlay，避免被 word 正文覆盖
  // 0.18.4：按表批量写（此前逐条 await put，1.3 万条会拖几分钟）
  const putsByTable = new Map<string, unknown[]>()
  const deletesByTable = new Map<string, string[]>()
  for (const row of rows.filter((item) => item.kind !== 'word-overlay')) {
    const id = row.key.replace(/^(deck|word|pack|pack-item|content-reject|meta):/, '')
    if (row.kind === 'meta') {
      if (row.deleted) await db.meta.delete(id)
      else await db.meta.put({ key: id, value: JSON.parse(row.json), updatedAt: Date.now() })
      continue
    }
    const tableName = row.kind
    if (row.deleted) {
      const list = deletesByTable.get(tableName) ?? []
      list.push(id)
      deletesByTable.set(tableName, list)
    } else {
      const list = putsByTable.get(tableName) ?? []
      list.push(JSON.parse(row.json))
      putsByTable.set(tableName, list)
    }
  }
  const tableOf = (kind: string) =>
    kind === 'deck' ? db.decks : kind === 'word' ? db.words : kind === 'pack' ? db.packs : kind === 'pack-item' ? db.packItems : db.contentRejects
  for (const [kind, values] of putsByTable) {
    const table = tableOf(kind)
    for (let i = 0; i < values.length; i += 500) {
      await (table.bulkPut as (items: unknown[]) => Promise<unknown>)(values.slice(i, i + 500))
    }
  }
  for (const [kind, ids] of deletesByTable) {
    const table = tableOf(kind)
    for (let i = 0; i < ids.length; i += 500) {
      await (table.bulkDelete as (keys: string[]) => Promise<unknown>)(ids.slice(i, i + 500))
    }
  }
  const overlays = rows.filter((row) => row.kind === 'word-overlay' && !row.deleted)
  if (overlays.length > 0) {
    const ids = overlays.map((row) => row.key.replace(/^word-overlay:/, ''))
    const words = await db.words.bulkGet(ids)
    const next = words.map((word, index) => word ? { ...word, ...(JSON.parse(overlays[index]!.json) as Record<string, unknown>) } : null).filter((word): word is NonNullable<typeof word> => Boolean(word))
    if (next.length > 0) await db.words.bulkPut(next as never)
  }
  for (const row of rows.filter((item) => item.kind === 'word-overlay' && item.deleted)) {
    const id = row.key.replace(/^word-overlay:/, '')
    const word = await db.words.get(id)
    if (word) {
      const { WORD_OVERLAY_FIELDS } = await import('./content-snapshot')
      const stripped: Record<string, unknown> = { ...word }
      for (const field of WORD_OVERLAY_FIELDS) delete stripped[field]
      await db.words.put(stripped as never)
    }
  }
}

/** 0.18.4：单批回到 500 条（大请求会撑爆 JS↔native 桥；性能靠编译语句而非更大批） */
export const CONTENT_BATCH_MAX_ROWS = 500
/** 单批 JSON 字节上限（原生硬上限 8MB，这里留一半余量给 key/kind/开销） */
export const CONTENT_BATCH_MAX_BYTES = 4 * 1024 * 1024

/** B1/B2 统一批量：≤2000/批；SQLite 成功后才写 IDB cache；失败不回写 */
export async function saveContentEntitiesBatch(rows: readonly ContentEntityRow[]): Promise<SaveContentEntitiesResult> {
  if (rows.length === 0) return { ok: true, written: 0, revision: 0 }
  if (rows.length > CONTENT_BATCH_MAX_ROWS) return { ok: false, written: 0, revision: 0, error: `单批超过 ${CONTENT_BATCH_MAX_ROWS} 条` }
  const source = await getContentWriteSource()
  if (source === 'idb') {
    await applyContentCache([...rows])
    return { ok: true, written: rows.length, revision: 0 }
  }
  const result = await writeContentRows(rows.map((row) => ({ key: row.key, kind: row.kind, json: row.json, ...(row.updatedAt ? { updatedAt: row.updatedAt } : {}), ...(row.deleted ? { deleted: true } : {}) })))
  if (!result.ok) return { ok: false, written: 0, revision: result.revision, error: result.error ?? '内容批量写入失败' }
  try {
    await applyContentCache([...rows])
    // 0.19 H-1：同上，增量应用只前进 revision，不把内容 cache 标干净
    const { noteContentIdbCacheApplied } = await import('./idb-cache')
    await noteContentIdbCacheApplied({ revision: result.revision, full: false, reason: 'content-entities-applied' }).catch(() => undefined)
  } catch {
    const { markContentIdbCacheDirty } = await import('./idb-cache')
    await markContentIdbCacheDirty('content-entities-cache-write-failed').catch(() => undefined)
  }
  try { if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('momo:content-changed', { detail: { type: 'batch', count: rows.length } })) } catch { /* ignore */ }
  return { ok: true, written: rows.length, revision: result.revision }
}

/** 按「行数 + 字节」双阈值自动切批；部分失败停止并返回已写 */
export async function saveContentEntitiesChunked(rows: readonly ContentEntityRow[]): Promise<SaveContentEntitiesResult> {
  let written = 0; let revision = 0
  let batch: ContentEntityRow[] = []
  let batchBytes = 0
  const flush = async (): Promise<SaveContentEntitiesResult | null> => {
    if (batch.length === 0) return null
    const result = await saveContentEntitiesBatch(batch)
    batch = []
    batchBytes = 0
    revision = result.revision || revision
    if (!result.ok) return result
    written += result.written
    return null
  }
  for (const row of rows) {
    const size = row.json.length + row.key.length + 32
    if (batch.length >= CONTENT_BATCH_MAX_ROWS || (batchBytes + size) > CONTENT_BATCH_MAX_BYTES) {
      const failed = await flush()
      if (failed) return { ok: false, written, revision, error: failed.error }
    }
    batch.push(row)
    batchBytes += size
  }
  const failed = await flush()
  if (failed) return { ok: false, written, revision, error: failed.error }
  return { ok: true, written, revision }
}
