/**
 * 内容写源相关内部动作（0.19：0.14 切源/迁移机制已全部删除）。
 *
 * - native 内容写源固定 SQLite（内容由 APK 内置 seed 库提供），Web 恒为 IDB，没有用户可切换的入口。
 * - 保留 emergency rollback（仅内部/调试）：native 写 meta override 仍可强制 idb。
 * - 导入/恢复后统一调 `ensureContentSourceAfterImport()`。
 */
import {
  clearContentSourceEmergency,
  getContentWriteSource,
  isNativeContentSqliteRuntime,
  persistContentWriteSource,
  setContentSourceEmergencyIdb,
} from './content-write-source'
import type { ContentEntityRow } from './content-write-source'
import type { ContentWriteSource } from './content-write-source'
import { CONTENT_KV_STALE_KEY, listContentRowsPage, writeContentRows } from './content-store'
import { getDb } from './db'

/**
 * Emergency rollback（仅内部/调试，UI 不再暴露）：把内容写源强制回 IDB。
 * 0.17：native 旧 settings 已不生效，必须写 meta override 才会真正回 idb。
 * 调用方需自行确保 IDB cache 与 content_kv 一致（如先 rebuildContentCacheFromSqlite）。
 */
export async function rollbackContentWriteSource(opts: { reason?: string } = {}): Promise<{ ok: boolean; error?: string }> {
  try {
    if (isNativeContentSqliteRuntime()) await setContentSourceEmergencyIdb(opts.reason ?? 'emergency-rollback')
    await persistContentWriteSource('idb')
    return { ok: true }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

/** 清除 emergency override（内部/调试）；native 恢复 sqlite，否则回旧 settings 语义。 */
export async function clearContentWriteSourceEmergency(): Promise<{ ok: boolean; error?: string }> {
  try {
    await clearContentSourceEmergency()
    const target: ContentWriteSource = isNativeContentSqliteRuntime() ? 'sqlite' : 'idb'
    await persistContentWriteSource(target)
    return { ok: true }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

/* ========================================================================== *
 * 0.15 B：导入/恢复后的内容写源（task-294 契约）
 * ========================================================================== */

export interface ContentSourceAfterImportResult {
  ok: boolean
  source: ContentWriteSource
  /** native sqlite 下按差集补 tombstone 的 content_kv live 实体行数 */
  tombstoned: number
  error?: string
  code?: string
}

const IMPORT_ENTITY_KINDS = new Set(['deck', 'word', 'word-overlay', 'pack', 'pack-item', 'content-reject', 'meta'])

/**
 * 0.19：导入成功后调用（不要在外层锁内再套锁）。
 * - native 且写源已是 sqlite：保持 sqlite，按差集 tombstone content_kv 中 live 但不在 IDB 内容事实源的
 *   实体行（deck/word/pack/pack-item/content-reject；word-overlay/meta 由各自写入口管理，不动）。
 * - 非原生（web/PWA）：写源恒 idb、content_kv 不是事实源，无需处理，直接返回 idb。
 * - 失败返回 ok:false 且不改变调用前写源（fail-closed，调用方按导入告警处理）。
 */
export async function ensureContentSourceAfterImport(opts: { idbContentKeys?: readonly string[] } = {}): Promise<ContentSourceAfterImportResult> {
  const sourceBefore = await getContentWriteSource().catch(() => (opts.idbContentKeys ? 'sqlite' : 'idb') as ContentWriteSource)
  try {
    if (sourceBefore !== 'sqlite' || !isNativeContentSqliteRuntime()) return { ok: true, source: 'idb', tombstoned: 0 }
    // A-P1-4 / 0.19 H-1：IDB 内容 cache 不可信/落后时，不能以 cache 为基准 tombstone 合法 kv 内容。
    // 原来读 `IdbCacheMeta.dirty`，但该字段被 facts 路径（ensureM4b0Schema / facts rebuild / 迁移）
    // 无条件写 clean → 内容 cache 陈旧也会被放行。现在只看内容作用域的新鲜度标记：
    // 必须是「非脏 + appliedRevision === 当前 content_kv revision + live 行数一致」。
    const { getContentIdbCacheFreshness } = await import('./idb-cache')
    const { readContentCounts: readCountsForGate } = await import('./content-store')
    const counts = await readCountsForGate().catch(() => null)
    if (!counts || counts.ok === false) {
      return {
        ok: false,
        source: 'sqlite',
        tombstoned: 0,
        error: '读取 content_kv 计数失败，跳过导入差集以免误删内容；请重建 cache 后重试',
        code: 'E_IDB_CACHE_DIRTY_AFTER_IMPORT',
      }
    }
    const live = Math.max(0, counts.total - counts.deleted)
    const freshness = await getContentIdbCacheFreshness({ revision: counts.revision, live }).catch(() => null)
    if (!freshness || !freshness.ok) {
      const diag = { at: Date.now(), code: freshness?.code ?? 'E_CONTENT_CACHE_FRESHNESS_UNKNOWN', reason: freshness?.reason ?? null, revision: counts.revision, live }
      await getDb().meta.put({ key: 'import.contentFreshnessGate.diag', value: diag, updatedAt: Date.now() }).catch(() => undefined)
      return {
        ok: false,
        source: 'sqlite',
        tombstoned: 0,
        error: `IDB 内容 cache 不可信（${freshness?.reason ?? '新鲜度标记缺失'}），跳过导入差集以免误删 content_kv；请重建 cache 后重试`,
        code: 'E_IDB_CACHE_DIRTY_AFTER_IMPORT',
      }
    }
    const tombstoned = await tombstoneStaleContentKvEntities(opts.idbContentKeys)
    await persistContentWriteSource('sqlite').catch(() => undefined)
    await getDb().meta.delete(CONTENT_KV_STALE_KEY).catch(() => undefined)
    return { ok: true, source: 'sqlite', tombstoned }
  } catch (error) {
    return { ok: false, source: sourceBefore, tombstoned: 0, error: error instanceof Error ? error.message : String(error), code: 'E_CONTENT_SOURCE_AFTER_IMPORT' }
  }
}

/** content_kv live 但不在 IDB 内容事实源（实体类 kind）的旧行 → tombstone；防止 cache 重建复活旧内容 */
async function tombstoneStaleContentKvEntities(idbContentKeys?: readonly string[]): Promise<number> {
  const db = getDb()
  const live: Array<{ key: string; kind: string }> = []
  for (let offset = 0; offset < 1_000_000; offset += 500) {
    const page = await listContentRowsPage({ offset, limit: 500, includeDeleted: false, orderBy: 'key' })
    if (!page.ok) throw new Error(page.error ?? '读取 content_kv 失败')
    for (const row of page.rows) if (row.deleted === 0 && IMPORT_ENTITY_KINDS.has(row.kind)) live.push({ key: row.key, kind: row.kind })
    if (!page.hasMore || page.rows.length === 0) break
  }
  if (live.length === 0) return 0
  const current = new Set<string>(idbContentKeys ?? [])
  if (!idbContentKeys) {
    const kinds = new Set(live.map((row) => row.kind))
    if (kinds.has('deck')) for (const deck of await db.decks.toArray()) current.add(`deck:${deck.id}`)
    if (kinds.has('word')) for (const word of await db.words.toArray()) current.add(`word:${word.id}`)
    if (kinds.has('pack')) for (const pack of await db.packs.toArray()) current.add(`pack:${pack.id}`)
    if (kinds.has('pack-item')) for (const item of await db.packItems.toArray()) current.add(`pack-item:${item.id}`)
    if (kinds.has('content-reject')) for (const reject of await db.contentRejects.toArray()) current.add(`content-reject:${reject.id}`)
    if (kinds.has('word-overlay')) {
      for (const word of await db.words.toArray()) {
        { const { WORD_OVERLAY_FIELDS } = await import('./content-snapshot'); if (WORD_OVERLAY_FIELDS.some((field) => (word as unknown as Record<string, unknown>)[field] !== undefined)) current.add(`word-overlay:${word.id}`) }
      }
    }
    if (kinds.has('meta')) {
      const { CONTENT_META_PREFIXES } = await import('./content-snapshot')
      for (const row of await db.meta.toArray()) if (CONTENT_META_PREFIXES.some((prefix) => row.key.startsWith(prefix))) current.add(`meta:${row.key}`)
    }
  }
  const stale = live.filter((row) => !current.has(row.key))
  let tombstoned = 0
  for (let i = 0; i < stale.length; i += 500) {
    const chunk = stale.slice(i, i + 500)
    const saved = await writeContentRows(chunk.map((row) => ({ key: row.key, kind: row.kind as ContentEntityRow['kind'], json: 'null', deleted: true })))
    if (!saved.ok) throw new Error(saved.error ?? '清理 content_kv 差集失败')
    tombstoned += chunk.length
  }
  return tombstoned
}
