/** 0.14：从 content_kv 重建 IDB 内容 cache；先清内容表→seed 内置正文→应用自定义/overlay→重放 packs */
import { applyContentCache, type ContentEntityRow } from './content-write-source'
import {
  listContentRowsPage,
  readContentCounts,
  type ContentCountsResult,
  type ContentKvRow,
} from './content-store'
import { getDb } from './db'
import { ensureBuiltinDecks } from './builtin'
import { reapplyAppliedPacks } from './packs.repo'
import {
  getContentIdbCacheFreshness,
  markContentIdbCacheDirty,
  markIdbCacheDirty,
  noteContentIdbCacheApplied,
  writeIdbCacheMeta,
} from './idb-cache'
import { getDataEpoch } from './data-epoch'
import { SQLITE_SCHEMA_VERSION } from './sqlite-store'

export interface ContentCacheRebuildResult { ok: boolean; rows: number; revision: number; error?: string }

const CONTENT_META_PREFIXES = ['derivationMap:', 'userNote:', 'userMnemonic:', 'rootEtymology:']

/**
 * 0.19 H-1（审计C）：原生 contentList 单页上限 1000。
 * **步长必须等于实际返回页大小**，否则 `offset += 1000` 而只读 500 就每 1000 行丢 500 行。
 * 这里 offset 按「实际返回行数」前进，即便原生将来把上限降到 500 也不会丢行。
 */
const CONTENT_PAGE_LIMIT = 1000
const CONTENT_PAGE_MAX_LOOPS = 10_000
const CONTENT_ROW_CEILING = 1_000_000

async function snapshotCache(): Promise<{ decks: unknown[]; words: unknown[]; packs: unknown[]; packItems: unknown[]; rejects: unknown[]; meta: Array<{ key: string; value: unknown; updatedAt: number }> }> {
  const db = getDb()
  return { decks: await db.decks.toArray(), words: await db.words.toArray(), packs: await db.packs.toArray(), packItems: await db.packItems.toArray(), rejects: await db.contentRejects.toArray(), meta: (await db.meta.toArray()).filter((row) => CONTENT_META_PREFIXES.some((prefix) => row.key.startsWith(prefix))) }
}

async function restoreCache(snapshot: Awaited<ReturnType<typeof snapshotCache>>): Promise<void> {
  const db = getDb()
  await db.transaction('rw', [db.decks, db.words, db.packs, db.packItems, db.contentRejects, db.meta], async () => {
    await db.decks.clear(); await db.words.clear(); await db.packs.clear(); await db.packItems.clear(); await db.contentRejects.clear()
    await db.decks.bulkPut(snapshot.decks as never); await db.words.bulkPut(snapshot.words as never); await db.packs.bulkPut(snapshot.packs as never); await db.packItems.bulkPut(snapshot.packItems as never); await db.contentRejects.bulkPut(snapshot.rejects as never)
    for (const row of snapshot.meta) await db.meta.put(row as never)
  })
}

/** contentCounts.total 两种口径都要接受（真实原生「含 tombstone」，部分 mock/旧实现「只算 live」） */
function matchesRowTotal(rowsRead: number, counts: ContentCountsResult): boolean {
  if (rowsRead === counts.total) return true
  return counts.deleted > 0 && rowsRead === counts.total + counts.deleted
}

function matchesLiveTotal(liveRows: number, counts: ContentCountsResult): boolean {
  return liveRows === Math.max(0, counts.total - counts.deleted) || liveRows === counts.total
}

interface ContentKvFullRead {
  rows: ContentKvRow[]
  counts: ContentCountsResult
  live: number
}

/**
 * 0.19 H-1（阻断）严格全量读 content_kv。
 *
 * 修复的三件事：
 * 1. 步长与页大小对齐（原 `offset += 1000` + `limit: 500` → 1200 行只读到 700 行却报 ok）；
 * 2. 任何一页「无进展 / 返回超限 / 分页无进展」直接抛错，不静默截断；
 * 3. 读完必须与 contentCounts 对账（总行数 + live 行数 + 可解释时的 byKind），
 *    不一致就抛错 —— 调用方据此**拒绝写 clean**（原实现截断后仍然 `ok:true` + `dirty:false`）。
 */
async function readAllContentKvRows(): Promise<ContentKvFullRead> {
  const countsBefore = await readContentCounts()
  if (countsBefore.ok === false) throw new Error(countsBefore.error ?? '读取 content_kv 计数失败')
  const rows: ContentKvRow[] = []
  const seen = new Set<string>()
  let offset = 0
  let hasMore = false
  for (let loop = 0; loop < CONTENT_PAGE_MAX_LOOPS; loop += 1) {
    if (offset > CONTENT_ROW_CEILING) {
      throw new Error(`content_kv 行数超过上限 ${CONTENT_ROW_CEILING}（已读 ${rows.length}，offset=${offset}），拒绝截断重建`)
    }
    const page = await listContentRowsPage({ offset, limit: CONTENT_PAGE_LIMIT, includeDeleted: true, orderBy: 'key' })
    if (!page.ok) throw new Error(page.error ?? '读取 content_kv 失败')
    if (page.rows.length > CONTENT_PAGE_LIMIT) {
      throw new Error(`contentList 返回超过 limit（offset=${offset} rows=${page.rows.length} limit=${CONTENT_PAGE_LIMIT}），拒绝截断重建`)
    }
    hasMore = page.hasMore
    if (page.rows.length === 0) {
      if (page.hasMore) {
        throw new Error(`contentList 分页无进展（offset=${offset} 返回 0 行但 hasMore=true），拒绝截断重建`)
      }
      break
    }
    let added = 0
    for (const row of page.rows) {
      if (!seen.has(row.key)) { seen.add(row.key); rows.push(row); added += 1 }
    }
    if (added === 0) {
      // 原生忽略 offset 时第二页会整页重复：必须报错，不能静默截断
      throw new Error(
        `contentList 分页无进展（offset=${offset} rows=${page.rows.length} dup=${page.rows.length} added=0 firstKey=${String(page.rows[0]?.key).slice(0, 60)} hasMore=${page.hasMore}），拒绝截断重建`,
      )
    }
    // 关键：按实际返回行数前进（原生页上限可能小于请求值）
    offset += page.rows.length
    if (!page.hasMore) break
  }
  if (hasMore) throw new Error(`content_kv 分页未能读完（已读 ${rows.length} 行，offset=${offset}），拒绝截断重建`)
  const countsAfter = await readContentCounts()
  const counts = countsAfter.ok === false ? countsBefore : countsAfter
  if (!matchesRowTotal(rows.length, countsBefore) && !matchesRowTotal(rows.length, counts)) {
    throw new Error(
      `content_kv 行数校验失败（读到 ${rows.length} 行，contentCounts total=${counts.total} deleted=${counts.deleted}）；分页可能截断，拒绝重建`,
    )
  }
  const live = rows.filter((row) => row.deleted === 0).length
  if (!matchesLiveTotal(live, countsBefore) && !matchesLiveTotal(live, counts)) {
    throw new Error(
      `content_kv live 行数校验失败（读到 ${live} 行，contentCounts total=${counts.total} deleted=${counts.deleted}）；分页可能截断，拒绝重建`,
    )
  }
  // byKind 可解释时（其和恰好等于 live）做分 kind 精确对账；否则只做总量对账（部分 mock/旧实现 byKind 为空）
  const byKind = counts.byKind ?? {}
  const byKindTotal = Object.values(byKind).reduce((sum, value) => sum + Number(value ?? 0), 0)
  if (Object.keys(byKind).length > 0 && byKindTotal === live) {
    const liveByKind = new Map<string, number>()
    for (const row of rows) if (row.deleted === 0) liveByKind.set(row.kind, (liveByKind.get(row.kind) ?? 0) + 1)
    for (const [kind, expected] of Object.entries(byKind)) {
      const actual = liveByKind.get(kind) ?? 0
      if (actual !== expected) throw new Error(`content_kv 分 kind 行数校验失败（${kind}: ${actual}/${expected}），拒绝重建`)
    }
    for (const [kind, actual] of liveByKind) {
      const expected = Number(byKind[kind] ?? 0)
      if (actual !== expected) throw new Error(`content_kv 分 kind 行数校验失败（${kind}: ${actual}/${expected}），拒绝重建`)
    }
  }
  return { rows, counts, live }
}

export interface ContentCacheRebuildTestHooks {
  applyRows?: (rows: ContentEntityRow[]) => Promise<void>
  restoreCache?: () => Promise<void>
  seed?: () => Promise<void>
}

export async function rebuildContentCacheFromSqlite(opts: { testHooks?: ContentCacheRebuildTestHooks } = {}): Promise<ContentCacheRebuildResult> {
  const hooks = opts.testHooks
  const { getContentWriteSource } = await import('./content-write-source')
  if ((await getContentWriteSource()) !== 'sqlite') return { ok: false, rows: 0, revision: 0, error: 'contentWriteSource 不是 sqlite，拒绝从 content_kv 重建' }
  // P1-4：内容恢复中断时禁止从可能半替换的 content_kv 重建 cache
  try {
    const interrupted = await getDb().meta.get('content.restore.stageNow')
    if (interrupted) return { ok: false, rows: 0, revision: 0, error: '上次内容恢复被中断，请先恢复内容备份再重建 cache' }
  } catch { /* ignore */ }
  // 0.19：v15/0.14 迁移状态已全部删除，重建门禁只剩上方两条（写源必须 sqlite + 恢复未中断）。
  // 非原生（Web/PWA）在上方第一道守卫就会被拒绝（写源恒 idb），不会走到这里。
  const db = getDb()
  const backup = await snapshotCache()
  // P1：重建 apply 过程被 kill 时 cache 不能算干净；先标 dirty，成功后再写 clean。
  // 0.19 H-1：同时标 **facts dirty 与 content dirty** ——
  // - content：本次要整体重写 IDB 内容表，中途被 kill 时内容一定不可信；
  // - facts：`ensureBuiltinDecks({force:true})` 会清理 states 的 meaningStats key（facts 行会被改写），
  //   所以在重建结束前 facts cache 也不算干净。内容路径标 facts dirty 是保守方向，不违反「facts 路径不得清 content dirty」。
  await markIdbCacheDirty('content-cache-rebuild-start').catch(() => undefined)
  await markContentIdbCacheDirty('content-cache-rebuild-start').catch(() => undefined)
  try {
    const { rows, counts, live } = await readAllContentKvRows()
    const custom = rows.filter((row) => row.deleted === 0 && (row.kind === 'deck' || row.kind === 'word' || row.kind === 'pack' || row.kind === 'pack-item' || row.kind === 'content-reject' || row.kind === 'meta'))
    const overlays = rows.filter((row) => row.deleted === 0 && row.kind === 'word-overlay')
    const deletedPacks = new Set(rows.filter((row) => row.deleted === 1 && row.kind === 'pack').map((row) => row.key.replace(/^pack:/, '')))
    // F3a：先清 IDB 内容，再 seed 内置正文，最后应用自定义/overlay；避免 overlay 被内置 word put 覆盖
    await db.transaction('rw', [db.decks, db.words, db.packs, db.packItems, db.contentRejects, db.meta], async () => {
      await db.decks.clear(); await db.words.clear(); await db.packs.clear(); await db.packItems.clear(); await db.contentRejects.clear()
      const metaRows = (await db.meta.toArray()).filter((row) => CONTENT_META_PREFIXES.some((prefix) => row.key.startsWith(prefix)))
      for (const row of metaRows) await db.meta.delete(row.key)
    })
    const seeded = hooks?.seed ? await hooks.seed().then(() => ({ ok: true })) : await ensureBuiltinDecks({ force: true })
    if (seeded && 'ok' in seeded && seeded.ok === false) throw new Error(`seed 内置正文失败：${(seeded as { error?: string }).error ?? '未知'}`)
    const entityRows: ContentEntityRow[] = [...custom, ...overlays].map((row) => ({ key: row.key, kind: row.kind, json: row.json, updatedAt: row.updatedAt }))
    if (hooks?.applyRows) await hooks.applyRows(entityRows)
    else await applyContentCache(entityRows)
    // 0.15：按 content_kv 的 key 集合校验 cache 实际应用结果，避免内置 deck/custom 内置词口径误差
    const liveKeys = new Set(rows.filter((row) => row.deleted === 0).map((row) => row.key))
    const expectedByKind = new Map<string, number>()
    for (const row of rows) if (row.deleted === 0) expectedByKind.set(row.kind, (expectedByKind.get(row.kind) ?? 0) + 1)
    const dbRows = await Promise.all([db.decks.toArray(), db.words.toArray(), db.packs.toArray(), db.packItems.toArray(), db.contentRejects.toArray()])
    const actualByKind: Record<string, number> = {
      deck: dbRows[0].filter((row) => liveKeys.has(`deck:${row.id}`)).length,
      word: dbRows[1].filter((row) => liveKeys.has(`word:${row.id}`)).length,
      pack: dbRows[2].filter((row) => liveKeys.has(`pack:${row.id}`)).length,
      'pack-item': dbRows[3].filter((row) => liveKeys.has(`pack-item:${row.id}`)).length,
      'content-reject': dbRows[4].filter((row) => liveKeys.has(`content-reject:${row.id}`)).length,
    }
    for (const [kind, expected] of expectedByKind) {
      if (kind === 'meta' || kind === 'word-overlay') continue
      const actual = actualByKind[kind] ?? 0
      if (actual !== expected) throw new Error(`重建 counts 不一致（${kind}: ${actual}/${expected}）`)
    }
    // F3b：已应用 pack 重放；已删除 pack 不复活的 packItems 在 content_kv 中本就不存在
    await reapplyAppliedPacks().catch(() => undefined)
    if (deletedPacks.size > 0) {
      for (const id of deletedPacks) { await db.packs.delete(id); await db.packItems.where('packId').equals(id).delete() }
    }
    // 0.19 H-1：内容 cache 已与 content_kv（revision + live）完整对齐 → 写内容新鲜度标记。
    // 若读取期间 revision 又前进了，本次重建的是旧快照，不能写成「已对齐」。
    if ((await readContentCounts()).revision !== counts.revision) {
      throw new Error('content_kv 在重建期间发生变化（revision 前进），本次 cache 不能标记为已对齐，请重试')
    }
    // 失败必须整体失败（不能报 ok 却留下不可信 cache），由 catch 回滚 cache 快照。
    //
    // facts 的 clean 由本函数显式写（保持 0.19 前语义：完整重建 + 重新 seed 后 facts 行已同步落盘，
    // 若不写 clean，`builtin-reseed` 留下的 dirty 会让下次启动的读路径永远回源）；
    // 但**只写 facts 字段**，`content` 由下方 noteContentIdbCacheApplied 独占维护。
    await writeIdbCacheMeta({
      generation: await getDataEpoch().catch(() => 0),
      sqliteUserVersion: SQLITE_SCHEMA_VERSION,
      rebuiltAt: Date.now(),
      dirty: false,
      reason: 'content-cache-rebuild',
    }).catch(() => undefined)
    await noteContentIdbCacheApplied({ revision: counts.revision, live, full: true, reason: 'content-cache-rebuild' })
    await getDb().meta.put({ key: 'contentCacheRebuild.diag', value: { at: Date.now(), rows: rows.length, live, revision: counts.revision }, updatedAt: Date.now() }).catch(() => undefined)
    return { ok: true, rows: rows.length, revision: counts.revision }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    await markIdbCacheDirty(`content-cache-rebuild: ${message}`).catch(() => undefined)
    await markContentIdbCacheDirty(`content-cache-rebuild: ${message}`).catch(() => undefined)
    await getDb().meta.put({ key: 'contentCacheRebuild.diag', value: { at: Date.now(), ok: false, error: message }, updatedAt: Date.now() }).catch(() => undefined)
    let rollbackError: string | undefined
    try { if (hooks?.restoreCache) await hooks.restoreCache(); else await restoreCache(backup) } catch (rollback) { rollbackError = rollback instanceof Error ? rollback.message : String(rollback) }
    await getDb().meta.put({ key: 'contentCacheRebuild.diag', value: { at: Date.now(), ok: false, error: message, rollbackError }, updatedAt: Date.now() }).catch(() => undefined)
    return { ok: false, rows: 0, revision: 0, error: rollbackError ? `${message}；旧 cache 恢复失败：${rollbackError}` : message }
  }
}

/**
 * 0.19 H-2：轻量应用时「只补缺不覆盖」的 overlay 合并。
 *
 * 问题（审计A）：seed 库自带 word-overlay（rootEtymology / derivationMap / senseMnemonics），
 * 直接 applyContentCache 会用 seed 值覆盖 IDB 里用户手改过的同名字段，且静默回退。
 *
 * 策略：以 **IDB 现有值为准**，只把 IDB 上「不存在」的 seed 字段补进去。
 * - 用户改过的字段：保留 IDB 值（不回退）
 * - IDB 没有的字段（如首次 seed 时的 rootEtymology）：用 seed 值补齐
 * 这样既能拿到 seed 带来的可再生内容，又不会覆盖用户编辑。
 */
function mergeOverlayFillMissing(
  existing: Record<string, unknown> | null | undefined,
  incoming: Record<string, unknown>,
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...incoming }
  if (existing) {
    for (const key of Object.keys(incoming)) {
      if (existing[key] !== undefined) merged[key] = existing[key]
    }
  }
  return merged
}

/** 轻量应用失败时的重试次数/间隔：pubic 首启「内容包还在导入」时自愈会撞上并发写 */
const CONTENT_LIGHT_APPLY_ATTEMPTS = 4
const CONTENT_LIGHT_APPLY_RETRY_MS = 1_200

function lightApplySleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

interface ContentLightApplyOnce {
  ok: boolean
  rows: number
  error?: string
  /** 失败是否由「content_kv 在读取期间被并发写」引起（可安全重试） */
  revisionChanged?: boolean
}

/**
 * 0.18.3：seed 后的轻量增量应用（也用于 0.19 H-3 覆盖安装后自愈）。
 * 不清 IDB（不重灌内置词），只把 content_kv 的行按页 apply 到 cache（含 tombstone → 删对应 IDB 行）。
 *
 * 0.19 H-1：与完整重建同一套严格分页 + 对账；不通过就不写内容新鲜度标记。
 * 0.19 H-2：word-overlay 改为「只补缺不覆盖」，不覆盖用户手改过的 seed 字段。
 * 0.19.2：并发写保护。public 首启没有 seed 库，走「内置内容包导入」，导入写 content_kv 的同时
 *   启动链尾部的自愈也在分页读 content_kv → offset 漂移导致整页重复（offset=3000 rows=500 added=0）
 *   → 首启顶部红条「自动修复未成功」。现在：失败时若 revision 已前进，就等写入稍停后整轮重试；
 *   重试仍变化则返回 `E_CONTENT_BUSY`，调用方按「写入中，下次启动再对齐」安静跳过，不报错。
 */
export async function applyContentKvToIdbCacheLight(): Promise<{ ok: boolean; rows: number; error?: string; code?: string }> {
  let last: ContentLightApplyOnce | null = null
  for (let attempt = 1; attempt <= CONTENT_LIGHT_APPLY_ATTEMPTS; attempt += 1) {
    const result = await applyContentKvToIdbCacheLightOnce()
    if (result.ok) return result
    last = result
    if (!result.revisionChanged) return { ok: false, rows: result.rows, error: result.error }
    if (attempt < CONTENT_LIGHT_APPLY_ATTEMPTS) await lightApplySleep(CONTENT_LIGHT_APPLY_RETRY_MS)
  }
  return {
    ok: false,
    rows: last?.rows ?? 0,
    code: 'E_CONTENT_BUSY',
    error: `content_kv 正在写入（重试 ${CONTENT_LIGHT_APPLY_ATTEMPTS} 次仍在变化）：${last?.error ?? '未知错误'}`,
  }
}

async function applyContentKvToIdbCacheLightOnce(): Promise<ContentLightApplyOnce> {
  const countsBefore = await readContentCounts().catch((error: unknown) => ({ ok: false, total: 0, deleted: 0, byKind: {}, revision: 0, error: error instanceof Error ? error.message : String(error) }) as ContentCountsResult)
  if (countsBefore.ok === false) return { ok: false, rows: 0, error: countsBefore.error ?? '读取 content_kv 计数失败' }
  const db = getDb()
  const seen = new Set<string>()
  let applied = 0
  let liveApplied = 0
  let revisionChanged = false
  try {
    let offset = 0
    let hasMore = false
    for (let loop = 0; loop < CONTENT_PAGE_MAX_LOOPS; loop += 1) {
      if (offset > CONTENT_ROW_CEILING) throw new Error(`content_kv 行数超过上限 ${CONTENT_ROW_CEILING}（已应用 ${applied}，offset=${offset}）`)
      const page = await listContentRowsPage({ offset, limit: CONTENT_PAGE_LIMIT, includeDeleted: true, orderBy: 'key' })
      if (!page.ok) throw new Error(page.error ?? '读取 content_kv 失败')
      if (page.rows.length > CONTENT_PAGE_LIMIT) throw new Error(`contentList 返回超过 limit（offset=${offset} rows=${page.rows.length}），拒绝半量应用`)
      hasMore = page.hasMore
      if (page.rows.length === 0) {
        if (page.hasMore) throw new Error(`contentList 分页无进展（offset=${offset} 返回 0 行但 hasMore=true），拒绝半量应用`)
        break
      }
      const rows = page.rows.filter((row) => !seen.has(row.key))
      for (const row of rows) seen.add(row.key)
      if (rows.length === 0) {
        throw new Error(`contentList 分页无进展（offset=${offset} rows=${page.rows.length} added=0），拒绝半量应用`)
      }
      liveApplied += rows.filter((row) => row.deleted === 0).length
      // 0.19 H-2：先取出本批 overlay 对应的 IDB 现有词，合并成「只补缺」的 overlay
      const overlayRows = rows.filter((row) => row.kind === 'word-overlay' && row.deleted === 0)
      const mergedOverlay = new Map<string, string>()
      if (overlayRows.length > 0) {
        const ids = overlayRows.map((row) => row.key.replace(/^word-overlay:/, ''))
        const existingWords = await db.words.bulkGet(ids)
        overlayRows.forEach((row, index) => {
          let incoming: Record<string, unknown>
          try {
            incoming = JSON.parse(row.json) as Record<string, unknown>
          } catch {
            return // json 损坏：交给 applyContentCache 原样处理（不吞成成功）
          }
          const existing = existingWords[index] as unknown as Record<string, unknown> | undefined
          mergedOverlay.set(row.key, JSON.stringify(mergeOverlayFillMissing(existing, incoming)))
        })
      }
      await applyContentCache(
        rows.map((row) => ({
          key: row.key,
          kind: row.kind,
          json: mergedOverlay.get(row.key) ?? row.json,
          updatedAt: row.updatedAt,
          ...(row.deleted === 1 ? { deleted: true } : {}),
        })),
      )
      applied += rows.length
      // 关键：按实际返回行数前进
      offset += page.rows.length
      if (!page.hasMore) break
    }
    if (hasMore) throw new Error(`content_kv 分页未能读完（已应用 ${applied}，offset=${offset}），拒绝半量应用`)
    // 与 contentCounts 对账：总行数 + live 行数必须一致，否则不写新鲜度标记
    const countsAfter = await readContentCounts()
    const counts = countsAfter.ok === false ? countsBefore : countsAfter
    if (!matchesRowTotal(applied, countsBefore) && !matchesRowTotal(applied, counts)) {
      throw new Error(`content_kv 行数校验失败（已应用 ${applied} 行，contentCounts total=${counts.total} deleted=${counts.deleted}），拒绝标记为已同步`)
    }
    if (!matchesLiveTotal(liveApplied, countsBefore) && !matchesLiveTotal(liveApplied, counts)) {
      throw new Error(`content_kv live 行数校验失败（已应用 ${liveApplied} 行，contentCounts total=${counts.total} deleted=${counts.deleted}），拒绝标记为已同步`)
    }
    // revision 在 apply 期间前进 → 我们应用的是旧快照，不能标记为「已对齐到新 revision」
    if (counts.revision !== countsBefore.revision) {
      revisionChanged = true
      throw new Error(`content_kv 在应用期间发生变化（revision ${countsBefore.revision} → ${counts.revision}），拒绝标记为已同步，请重试`)
    }
    await noteContentIdbCacheApplied({ revision: countsBefore.revision, live: liveApplied, full: true, reason: 'content-kv-light-apply' })
    return { ok: true, rows: applied }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    // 分页/校验失败也可能只是「读的过程中被并发写」：用 revision 是否前进判定，可重试的不要报错
    if (!revisionChanged) {
      try {
        const countsNow = await readContentCounts()
        if (countsNow.ok !== false && countsNow.revision !== countsBefore.revision) revisionChanged = true
      } catch {
        /* ignore */
      }
    }
    await markContentIdbCacheDirty(`content-kv-light-apply: ${message}`).catch(() => undefined)
    await getDb().meta.put({ key: 'contentCacheLightApply.diag', value: { at: Date.now(), ok: false, applied, revisionChanged, error: message }, updatedAt: Date.now() }).catch(() => undefined)
    return { ok: false, rows: applied, error: message, ...(revisionChanged ? { revisionChanged: true } : {}) }
  }
}

export interface ContentIdbCacheHealResult {
  ok: boolean
  /** 跳过原因（正常路径都带 skipped，便于诊断） */
  skipped?: string
  applied?: number
  revision?: number
  error?: string
  code?: string
}

/**
 * 0.19 H-3（审计C 高危）：覆盖安装 / WebView 回收 IDB 后的内容 cache 自愈。
 *
 * 场景：`content_kv` 非空但 IDB 内容表被清空/落后（新装覆盖安装、WebView 存储被回收）。
 * 原启动链只看 `liveContent === 0` 才走轻量 apply，于是用户看到空词库且没有修复入口。
 *
 * 门禁（任一不满足就跳过，不做任何写）：
 * - 原生 content runtime 且内容写源是 sqlite（Web/PWA 由 IDB 自身作事实源，不适用）；
 * - 内容恢复未中断（半替换 kv 不能当作事实源）；
 * - content_kv live > 0（空库交给 seed 流程）；
 * - 内容新鲜度标记不可信（revision/live 不一致或从未标记）。
 *
 * 修复动作 = 一次完整轻量 apply（严格分页 + 对账，成功后写新鲜度标记）。
 */
export async function healContentIdbCacheIfNeeded(): Promise<ContentIdbCacheHealResult> {
  try {
    const { getContentWriteSource, isNativeContentSqliteRuntime } = await import('./content-write-source')
    if (!isNativeContentSqliteRuntime()) return { ok: true, skipped: 'not-native' }
    if ((await getContentWriteSource()) !== 'sqlite') return { ok: true, skipped: 'content-source-not-sqlite' }
    if (await getDb().meta.get('content.restore.stageNow')) return { ok: true, skipped: 'content-restore-interrupted' }
    const counts = await readContentCounts()
    if (counts.ok === false) return { ok: false, skipped: 'counts-failed', error: counts.error ?? '读取 content_kv 计数失败', code: 'E_CONTENT_COUNTS_FAILED' }
    const live = Math.max(0, counts.total - counts.deleted)
    if (live <= 0) return { ok: true, skipped: 'content-kv-empty' }
    const freshness = await getContentIdbCacheFreshness({ revision: counts.revision, live })
    if (freshness.ok) return { ok: true, skipped: 'content-cache-fresh', revision: counts.revision }
    const db = getDb()
    const [decks, words] = await Promise.all([db.decks.count(), db.words.count()])
    await markContentIdbCacheDirty(`content-cache-heal: ${freshness.code ?? 'stale'}`).catch(() => undefined)
    const applied = await applyContentKvToIdbCacheLight()
    const diag = {
      at: Date.now(),
      ok: applied.ok,
      code: freshness.code ?? null,
      reason: freshness.reason ?? null,
      stage: 'light-apply-done',
      idbBefore: { decks, words },
      kv: { total: counts.total, deleted: counts.deleted, live, revision: counts.revision },
      appliedRows: applied.rows,
      ...(applied.error ? { error: applied.error } : {}),
    }
    await db.meta.put({ key: 'contentCacheHeal.diag', value: diag, updatedAt: Date.now() }).catch(() => undefined)
    if (!applied.ok) {
      // 0.19.2：首启内置内容包还在写 content_kv 时，自愈会读到半程快照；这是暂时状态，
      // 保持 dirty（下次启动/下次自愈会再对齐），但不弹红条打扰用户。
      if (applied.code === 'E_CONTENT_BUSY') {
        return { ok: true, skipped: 'content-writes-in-flight', applied: applied.rows, error: applied.error }
      }
      return { ok: false, skipped: 'light-apply-failed', applied: applied.rows, error: applied.error ?? '内容 cache 自愈失败', code: 'E_CONTENT_CACHE_HEAL_FAILED' }
    }
    return { ok: true, applied: applied.rows, revision: counts.revision }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    await markContentIdbCacheDirty(`content-cache-heal-error: ${message}`).catch(() => undefined)
    await getDb().meta.put({ key: 'contentCacheHeal.diag', value: { at: Date.now(), ok: false, error: message }, updatedAt: Date.now() }).catch(() => undefined)
    return { ok: false, skipped: 'heal-error', error: message, code: 'E_CONTENT_CACHE_HEAL_FAILED' }
  }
}
