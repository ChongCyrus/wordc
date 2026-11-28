/** 0.11.0 M1：IndexedDB 读缓存 generation/dirty/回源（SQLite 是事实源） */
import { getDb } from './db'
import { getDataEpoch } from './data-epoch'

export const IDB_CACHE_META_KEY = 'sqlite.idbCache'

/**
 * 0.19 H-1（审计C）：内容 cache 的独立新鲜度标记。
 *
 * 背景：`IdbCacheMeta.dirty` 同时被 facts 路径（states/plans/settings/review_logs）和
 * 内容路径（decks/words/packs/packItems/contentRejects）使用，facts 路径重建/校验成功后会
 * 无条件写 `dirty:false`，把「内容 cache 陈旧」这件事一起抹掉。
 * 后果：`ensureContentSourceAfterImport()` 的 fail-closed 门禁失效 →
 * `tombstoneStaleContentKvEntities()` 以陈旧 IDB 为准批量 tombstone 真实 `content_kv` 行（永久内容删除）。
 *
 * 修复（方案A）：内容 cache 用独立字段 `content` 记录「已应用到 IDB 内容表的 content_kv revision」。
 * - facts 路径只维护顶层 `dirty/generation/sqliteUserVersion`，`writeIdbCacheMeta` 中央保留 `content`；
 * - 内容路径只能通过 `markContentIdbCacheDirty` / `noteContentIdbCacheApplied` 改 `content`；
 * - 门禁读 `getContentIdbCacheFreshness()`，只有「非脏 + revision 与当前 content_kv 一致」才放行。
 */
export interface IdbContentCacheState {
  /** 已确认应用到 IDB 内容表的 content_kv revision；undefined = 从未确认 */
  appliedRevision?: number
  /** 应用时 content_kv 的 live 行数（诊断/自愈判定用） */
  appliedLive?: number
  /** 内容 cache 是否脏（内容写失败/重建失败/恢复中断） */
  dirty: boolean
  /** 最近一次「完整应用」成功时间（full rebuild / light apply） */
  appliedAt?: number
  /**
   * 最近一次内容写入成功落进 IDB 的 revision（**诊断用，不参与新鲜度判定**）。
   * 单批写入无法证明「IDB 内容表整体 == content_kv」，只有完整应用（full）才可以。
   */
  lastWrittenRevision?: number
  dirtyAt?: number
  reason?: string
}

export interface IdbCacheMeta {
  generation: number
  sqliteUserVersion: number
  rebuiltAt?: number
  dirty: boolean
  dirtyAt?: number
  reason?: string
  /** 0.19 H-1：内容 cache 新鲜度（与 facts 的 dirty 分离） */
  content?: IdbContentCacheState
}

function parseContentState(value: unknown): IdbContentCacheState | undefined {
  if (!value || typeof value !== 'object') return undefined
  const raw = value as Record<string, unknown>
  const state: IdbContentCacheState = { dirty: raw.dirty === true }
  if (typeof raw.appliedRevision === 'number' && Number.isFinite(raw.appliedRevision)) state.appliedRevision = raw.appliedRevision
  if (typeof raw.appliedLive === 'number' && Number.isFinite(raw.appliedLive)) state.appliedLive = raw.appliedLive
  if (typeof raw.appliedAt === 'number' && Number.isFinite(raw.appliedAt)) state.appliedAt = raw.appliedAt
  if (typeof raw.lastWrittenRevision === 'number' && Number.isFinite(raw.lastWrittenRevision)) state.lastWrittenRevision = raw.lastWrittenRevision
  if (typeof raw.dirtyAt === 'number' && Number.isFinite(raw.dirtyAt)) state.dirtyAt = raw.dirtyAt
  if (typeof raw.reason === 'string' && raw.reason) state.reason = raw.reason
  return state
}

export async function getIdbCacheMeta(): Promise<IdbCacheMeta | null> {
  const row = await getDb().meta.get(IDB_CACHE_META_KEY)
  const value = row?.value as IdbCacheMeta | undefined
  if (!value) return null
  const content = parseContentState((value as { content?: unknown }).content)
  return {
    generation: Number(value.generation ?? 0),
    sqliteUserVersion: Number(value.sqliteUserVersion ?? 0),
    dirty: value.dirty === true,
    ...(value.rebuiltAt != null ? { rebuiltAt: value.rebuiltAt } : {}),
    ...(value.dirtyAt != null ? { dirtyAt: value.dirtyAt } : {}),
    ...(value.reason ? { reason: value.reason } : {}),
    ...(content ? { content } : {}),
  }
}

/**
 * 写 cache meta。
 *
 * 0.19 H-1：`content` 字段的**中央保留**。facts 路径构造 meta 时不会带 `content`
 * （`ensureM4b0Schema` / facts rebuild / 迁移 / 清除），这里统一从现有 meta 继承最新内容状态，
 * 保证「facts 路径写 clean」不会抹掉「内容 cache 脏/落后」这件事。
 */
export async function writeIdbCacheMeta(meta: IdbCacheMeta): Promise<void> {
  const next: IdbCacheMeta = { ...meta }
  if (next.content === undefined) {
    const existing = await getIdbCacheMeta().catch(() => null)
    if (existing?.content) next.content = existing.content
  }
  await getDb().meta.put({ key: IDB_CACHE_META_KEY, value: next, updatedAt: Date.now() })
}

/** 只保留 facts 字段（去掉 content），用于 facts 路径写 meta 时不触碰内容新鲜度 */
function factsOnlyMeta(meta: IdbCacheMeta): IdbCacheMeta {
  const out: IdbCacheMeta = {
    generation: meta.generation,
    sqliteUserVersion: meta.sqliteUserVersion,
    dirty: meta.dirty,
  }
  if (meta.rebuiltAt != null) out.rebuiltAt = meta.rebuiltAt
  if (meta.dirtyAt != null) out.dirtyAt = meta.dirtyAt
  if (meta.reason) out.reason = meta.reason
  return out
}

/** facts cache 脏（只影响 states/plans/settings/review_logs；内容新鲜度见 markContentIdbCacheDirty） */
export async function markIdbCacheDirty(reason: string): Promise<void> {
  const existing = (await getIdbCacheMeta()) ?? { generation: 0, sqliteUserVersion: 0, dirty: false }
  // 只改 facts 字段；content 由 writeIdbCacheMeta 从最新 meta 继承
  await writeIdbCacheMeta({ ...factsOnlyMeta(existing), dirty: true, dirtyAt: Date.now(), reason })
}

export async function clearIdbCacheDirty(meta: IdbCacheMeta): Promise<void> {
  // 只清 facts dirty；不要把调用方陈旧快照里的 content 一起写回（否则会回退内容 revision 标记）
  await writeIdbCacheMeta({ ...factsOnlyMeta(meta), dirty: false, rebuiltAt: Date.now() })
}

/* ========================================================================== *
 * 0.19 H-1：内容 cache 作用域 API
 * ========================================================================== */

/** 内容 cache 脏：只有内容路径（写入失败/重建失败/恢复中断）可标；facts 路径不会清 */
export async function markContentIdbCacheDirty(reason: string): Promise<void> {
  const existing = await getIdbCacheMeta().catch(() => null)
  const base: IdbCacheMeta = existing ?? {
    // 没有 facts meta 时也必须留下内容脏标记；为此创建的 meta 必须让 facts 读路径 fail-closed 回源
    generation: 0,
    sqliteUserVersion: 0,
    dirty: true,
    reason: 'content-dirty-without-facts-meta',
  }
  const previous = existing?.content
  await writeIdbCacheMeta({
    ...base,
    content: {
      ...(previous?.appliedRevision != null ? { appliedRevision: previous.appliedRevision } : {}),
      ...(previous?.appliedLive != null ? { appliedLive: previous.appliedLive } : {}),
      ...(previous?.appliedAt != null ? { appliedAt: previous.appliedAt } : {}),
      dirty: true,
      dirtyAt: Date.now(),
      reason,
    },
  })
}

/**
 * 内容 cache 已应用到某个 content_kv revision。
 *
 * - `full:true`：完整应用（完整重建 / 轻量全量 apply）→ 覆盖 revision、清 dirty。
 *   这是**唯一**能证明「IDB 内容表整体 == content_kv」的路径。
 * - `full:false`：单批内容写入后的增量 apply → 仅在「revision 连续 +1」时前进 appliedRevision
 *   （contentWrite 每个写事务 revision+1；跳号说明中间有未知写入，保持陈旧交给下一次完整应用）。
 *   永远不清 dirty，也不写 appliedLive（单批无法精确推出 live 总数）。
 */
export async function noteContentIdbCacheApplied(input: {
  revision: number
  live?: number
  full?: boolean
  reason?: string
}): Promise<void> {
  const existing = await getIdbCacheMeta().catch(() => null)
  const previous = existing?.content
  if (!existing) {
    // 没有 facts meta：只有「完整应用」才有资格建 meta（覆盖安装自愈场景）；单批应用不凭空造 meta。
    if (input.full !== true) return
  }
  const base: IdbCacheMeta = existing ?? {
    // 完整应用 + 无 facts meta：IDB 刚从「内容表被清空」恢复，facts cache 同样不可信
    // → 建 meta 时把 facts 标脏，让读路径继续回源 SQLite（fail-closed）。
    generation: 0,
    sqliteUserVersion: 0,
    dirty: true,
    reason: 'content-marker-after-idb-loss',
  }
  if (input.full === true) {
    await writeIdbCacheMeta({
      ...base,
      content: {
        appliedRevision: input.revision,
        ...(input.live != null ? { appliedLive: input.live } : {}),
        dirty: false,
        appliedAt: Date.now(),
        ...(previous?.lastWrittenRevision != null ? { lastWrittenRevision: previous.lastWrittenRevision } : {}),
      },
    })
    return
  }
  if (!existing) return
  const content: IdbContentCacheState = { ...(previous ?? { dirty: true }) }
  content.lastWrittenRevision = Math.max(previous?.lastWrittenRevision ?? -1, input.revision)
  // 只有「此前标记可信且本次 revision 恰好 +1」才前进；否则保持陈旧（fail-closed，等完整 apply 对齐）。
  const canAdvance =
    previous != null &&
    previous.dirty === false &&
    previous.appliedRevision != null &&
    input.revision === previous.appliedRevision + 1
  if (canAdvance) {
    content.appliedRevision = input.revision
    delete content.appliedLive
  }
  await writeIdbCacheMeta({ ...existing, content })
}

export interface ContentIdbCacheFreshness {
  ok: boolean
  reason?: string
  code?: string
  state?: IdbContentCacheState | null
}

/**
 * 内容 cache 是否可信（`ensureContentSourceAfterImport` / 启动自愈的门禁）。
 *
 * 只有同时满足下列条件才算可信：
 * 1. 存在内容新鲜度标记；
 * 2. 标记不是 dirty；
 * 3. 标记的 appliedRevision === 当前 content_kv revision（IDB 内容表就是按这个 revision 建的）；
 * 4. 若调用方给了 live，且标记记录了 appliedLive，则必须一致（防「revision 相同但行被清掉」）。
 */
export async function getContentIdbCacheFreshness(
  expected: { revision?: number; live?: number } = {},
): Promise<ContentIdbCacheFreshness> {
  const state = (await getIdbCacheMeta().catch(() => null))?.content ?? null
  if (!state) return { ok: false, reason: 'content cache 缺少新鲜度标记（从未完整应用）', code: 'E_CONTENT_CACHE_MARKER_MISSING', state }
  if (state.dirty) return { ok: false, reason: `content cache 脏（${state.reason ?? '未知原因'}）`, code: 'E_CONTENT_CACHE_DIRTY', state }
  if (state.appliedRevision == null) {
    return { ok: false, reason: 'content cache 未记录已应用的 revision', code: 'E_CONTENT_CACHE_MARKER_MISSING', state }
  }
  if (expected.revision != null && state.appliedRevision !== expected.revision) {
    return {
      ok: false,
      reason: `content cache revision 不一致（cache ${state.appliedRevision} / content_kv ${expected.revision}）`,
      code: 'E_CONTENT_CACHE_REVISION_MISMATCH',
      state,
    }
  }
  if (expected.live != null && state.appliedLive != null && state.appliedLive !== expected.live) {
    return {
      ok: false,
      reason: `content cache live 行数不一致（cache ${state.appliedLive} / content_kv ${expected.live}）`,
      code: 'E_CONTENT_CACHE_LIVE_MISMATCH',
      state,
    }
  }
  return { ok: true, state }
}

/** 缓存的 generation 是否仍与 SQLite/epoch 一致（facts 作用域；内容新鲜度用 getContentIdbCacheFreshness） */
export async function isIdbCacheStale(expected: { generation: number; sqliteUserVersion: number }): Promise<boolean> {
  const meta = await getIdbCacheMeta()
  if (!meta) return true
  return meta.dirty || meta.generation !== expected.generation || meta.sqliteUserVersion !== expected.sqliteUserVersion
}

export interface ReadThroughOptions<T> {
  cacheRead: () => Promise<T | null>
  sqliteRead: () => Promise<T>
  generation: number
  sqliteUserVersion: number
}

/** dirty/版本不一致 → 回源 SQLite；不把 stale cache 当事实 */
export async function readThroughIdbCache<T>(opts: ReadThroughOptions<T>): Promise<{ value: T; source: 'cache' | 'sqlite' }> {
  const stale = await isIdbCacheStale({ generation: opts.generation, sqliteUserVersion: opts.sqliteUserVersion })
  if (!stale) {
    const cached = await opts.cacheRead()
    if (cached != null) return { value: cached, source: 'cache' }
  }
  const value = await opts.sqliteRead()
  return { value, source: 'sqlite' }
}

export interface RebuildIdbCacheInput {
  generation: number
  sqliteUserVersion: number
  /** 分页从 SQLite 拉取并写 cache；返回写入数 */
  rebuildTable: (table: 'states' | 'plans' | 'settings' | 'review_logs') => Promise<number>
  onProgress?: (progress: { table: string; done: number }) => void
}

/** M1 骨架：按表重建；words/decks 由 assets 重建，不在此处 */
export async function rebuildIdbCache(input: RebuildIdbCacheInput): Promise<IdbCacheMeta> {
  const tables: Array<'states' | 'plans' | 'settings' | 'review_logs'> = ['settings', 'states', 'plans', 'review_logs']
  let done = 0
  for (const table of tables) {
    done += await input.rebuildTable(table)
    input.onProgress?.({ table, done })
  }
  const meta: IdbCacheMeta = {
    generation: input.generation,
    sqliteUserVersion: input.sqliteUserVersion,
    rebuiltAt: Date.now(),
    dirty: false,
  }
  await writeIdbCacheMeta(meta)
  return meta
}

/** 当前 cache 是否可直接用（供启动流程） */
export async function idbCacheReady(expected: { generation: number; sqliteUserVersion: number }): Promise<boolean> {
  return !(await isIdbCacheStale(expected))
}

/** 诊断：cache 与 data epoch 摘要 */
export async function getIdbCacheDiagnostics(): Promise<{
  meta: IdbCacheMeta | null
  dataEpoch: number
}> {
  return { meta: await getIdbCacheMeta(), dataEpoch: await getDataEpoch() }
}
