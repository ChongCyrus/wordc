import './test-utils'
import { primeLegacySqliteContentSource } from './test-utils'
import { afterEach, describe, expect, it } from 'vitest'
import { getDb, readContentCounts, resetDatabase, setSqliteTransport } from '../../src/data'
import {
  applyContentKvToIdbCacheLight,
  healContentIdbCacheIfNeeded,
  rebuildContentCacheFromSqlite,
} from '../../src/data/content-cache-rebuild'
import {
  clearIdbCacheDirty,
  getContentIdbCacheFreshness,
  getIdbCacheMeta,
  markContentIdbCacheDirty,
  markIdbCacheDirty,
  noteContentIdbCacheApplied,
  writeIdbCacheMeta,
} from '../../src/data/idb-cache'
import { ensureContentSourceAfterImport } from '../../src/data/content-switch'
import { SQLITE_SCHEMA_VERSION } from '../../src/data'

afterEach(() => {
  setSqliteTransport(null)
  delete (globalThis as unknown as { MomoBridge?: unknown }).MomoBridge
})

interface MockRow {
  key: string
  kind: string
  json: string
  updated_at: number
  revision: number
  deleted: 0 | 1
}

interface MockOptions {
  rows: MockRow[]
  /** 原生 contentCounts：total 含 tombstone，deleted 为 tombstone 数，byKind 为 live 分 kind */
  revision?: number
  /** 返回 byKind（默认按 rows 计算） */
  byKind?: Record<string, number>
  /** 模拟原生忽略 offset（第二页重复第一页） */
  ignoreOffset?: boolean
  /** 单页返回上限（默认等于请求值；可模拟「原生上限 500」） */
  hardPageLimit?: number
  /** 故意返回不一致的 counts total（模拟分页截断/计数漂移） */
  countsTotalOverride?: number
  /** 记录 contentList 请求的 offset/limit，供断言 */
  listCalls?: Array<{ offset: number; limit: number; returned: number }>
  /** 记录 contentWrite 的 deletes，供差集门禁断言 */
  deletesWritten?: string[]
}

/** 真实原生语义的 content mock：contentList 支持 offset/limit/includeDeleted，contentCounts 含 tombstone */
function installContentMock(opts: MockOptions) {
  const live = opts.rows.filter((row) => row.deleted === 0)
  const deleted = opts.rows.length - live.length
  const liveByKind: Record<string, number> = {}
  for (const row of live) liveByKind[row.kind] = (liveByKind[row.kind] ?? 0) + 1
  const byKind = opts.byKind ?? liveByKind
  const revision = opts.revision ?? 10
  const listCalls = opts.listCalls ?? []
  const deletesWritten = opts.deletesWritten ?? []
  let seq = 0
  setSqliteTransport({
    sqliteCall(json: string) {
      const req = JSON.parse(json) as { id: string; method: string; payload?: Record<string, unknown> }
      const id = `${req.id}-r${++seq}`
      setTimeout(() => {
        const cb = (globalThis as unknown as { __momoSqliteResult?: (id: string, j: string) => void }).__momoSqliteResult
        if (req.method === 'contentCounts') {
          cb?.(id, JSON.stringify({
            ok: true,
            total: opts.countsTotalOverride ?? opts.rows.length,
            deleted,
            byKind,
            revision,
          }))
          return
        }
        if (req.method === 'contentList') {
          const payload = req.payload ?? {}
          const offset = Math.max(0, Number(payload.offset ?? 0))
          const requested = Math.max(1, Number(payload.limit ?? 200))
          const limit = Math.min(requested, opts.hardPageLimit ?? requested)
          const includeDeleted = payload.includeDeleted !== false
          const source = includeDeleted ? opts.rows : live
          const effectiveOffset = opts.ignoreOffset ? 0 : offset
          const page = source.slice(effectiveOffset, effectiveOffset + limit)
          listCalls.push({ offset, limit: requested, returned: page.length })
          cb?.(id, JSON.stringify({
            ok: true,
            revision,
            rows: page,
            hasMore: effectiveOffset + page.length < source.length,
          }))
          return
        }
        if (req.method === 'contentWrite') {
          const payload = (req.payload ?? {}) as { deletes?: string[] }
          for (const key of payload.deletes ?? []) deletesWritten.push(key)
          cb?.(id, JSON.stringify({ ok: true, revision: revision + 1 }))
          return
        }
        cb?.(id, JSON.stringify({ ok: true, rows: [] }))
      }, 0)
      return JSON.stringify({ requestId: id })
    },
  })
  return { listCalls, deletesWritten, revision }
}

function wordRow(index: number): MockRow {
  const id = `custom:w${index}`
  return {
    key: `word:${id}`,
    kind: 'word',
    json: JSON.stringify({
      id, deckId: 'custom', headword: `w${index}`, headwordLower: `w${index}`,
      meanings: [{ id: 'm', cn: '义' }], examples: [], mnemonics: [], phrases: [], tags: [],
      order: index, createdAt: 1, updatedAt: 1,
    }),
    updated_at: 1,
    revision: index + 2,
    deleted: 0,
  }
}

function customDeckRow(): MockRow {
  return {
    key: 'deck:custom',
    kind: 'deck',
    json: JSON.stringify({ id: 'custom', name: 'C', source: 'custom', wordCount: 1, version: 1, isDefault: false, createdAt: 1, updatedAt: 1 }),
    updated_at: 1,
    revision: 1,
    deleted: 0,
  }
}

async function bootContentSqlite(): Promise<void> {
  await resetDatabase()
  await primeLegacySqliteContentSource()
}

// 只跳过内置 seed（很慢）与回滚（用例自己断言）；applyRows 走真实 applyContentCache，
// 这样才能校验「重建后 IDB 内容表按 content_kv 精确落地」。
const NOOP_HOOKS = { seed: async () => undefined, restoreCache: async () => undefined }

describe('task-342 H-1a · 内容 cache 重建分页必须读完（原 offset+=1000/limit:500 截断）', () => {
  it('1200 行全部读到（步长 1000 时原来只读 700 行）', async () => {
    await bootContentSqlite()
    const rows: MockRow[] = [customDeckRow(), ...Array.from({ length: 1199 }, (_, index) => wordRow(index))]
    const mock = installContentMock({ rows })
    const result = await rebuildContentCacheFromSqlite({ testHooks: NOOP_HOOKS })
    expect(result.ok, result.error ?? '').toBe(true)
    expect(result.rows).toBe(1200)
    // 分页确实按页前进，且每页不超过原生上限
    expect(mock.listCalls.length).toBeGreaterThanOrEqual(2)
    for (const call of mock.listCalls) expect(call.limit).toBeLessThanOrEqual(1000)
    expect(Math.max(...mock.listCalls.map((call) => call.returned))).toBeLessThanOrEqual(1000)
  }, 120_000)

  it('原生页上限只有 500 时也不丢行（按实际返回行数前进）', async () => {
    await bootContentSqlite()
    const rows: MockRow[] = [customDeckRow(), ...Array.from({ length: 1199 }, (_, index) => wordRow(index))]
    installContentMock({ rows, hardPageLimit: 500 })
    const result = await rebuildContentCacheFromSqlite({ testHooks: NOOP_HOOKS })
    expect(result.ok, result.error ?? '').toBe(true)
    expect(result.rows).toBe(1200)
  }, 120_000)

  it('分页无进展（原生忽略 offset）→ 失败且不写 clean', async () => {
    await bootContentSqlite()
    const rows: MockRow[] = [customDeckRow(), ...Array.from({ length: 1199 }, (_, index) => wordRow(index))]
    installContentMock({ rows, ignoreOffset: true })
    const result = await rebuildContentCacheFromSqlite({ testHooks: NOOP_HOOKS })
    expect(result.ok).toBe(false)
    expect(result.error ?? '').toMatch(/分页无进展|截断/)
    expect((await getIdbCacheMeta())?.content?.dirty).toBe(true)
  }, 120_000)

  it('读取行数与 contentCounts 不一致 → 失败、回滚、绝不写 clean（原实现报 ok + dirty:false）', async () => {
    await bootContentSqlite()
    const db = getDb()
    await db.decks.put({ id: 'kept', name: 'kept', source: 'custom', wordCount: 0, version: 1, isDefault: false, createdAt: 1, updatedAt: 1 } as never)
    const rows: MockRow[] = [customDeckRow(), ...Array.from({ length: 299 }, (_, index) => wordRow(index))]
    // counts 多报 1 行：模拟「分页截断/计数漂移」→ 必须失败
    installContentMock({ rows, countsTotalOverride: rows.length + 1 })
    const result = await rebuildContentCacheFromSqlite({ testHooks: NOOP_HOOKS })
    expect(result.ok).toBe(false)
    expect(result.error ?? '').toMatch(/行数校验失败|contentCounts/)
    expect((await getIdbCacheMeta())?.content?.dirty).toBe(true)
    expect((await getDb().meta.get('contentCacheRebuild.diag'))?.value).toMatchObject({ ok: false })
  }, 120_000)
})

describe('task-342 H-1b · 内容 dirty 与 facts dirty 分离（方案A）', () => {
  it('content dirty 不被 facts 路径（mark/clear/writeIdbCacheMeta）抹掉', async () => {
    await bootContentSqlite()
    await markContentIdbCacheDirty('test-content-failure')
    expect((await getContentIdbCacheFreshness()).ok).toBe(false)

    // facts 路径：标 dirty
    await markIdbCacheDirty('plan-tx-committed')
    expect((await getIdbCacheMeta())?.content?.dirty).toBe(true)
    // facts 路径：清 dirty（例如评分后台回填完成）
    await clearIdbCacheDirty({ generation: 0, sqliteUserVersion: SQLITE_SCHEMA_VERSION, dirty: false })
    expect((await getIdbCacheMeta())?.dirty).toBe(false)
    // 关键：内容仍然脏
    expect((await getIdbCacheMeta())?.content?.dirty).toBe(true)
    expect((await getContentIdbCacheFreshness()).code).toBe('E_CONTENT_CACHE_DIRTY')
    // facts 路径直接写 meta（如 ensureM4b0Schema / fresh-sqlite）同样不能抹掉
    await writeIdbCacheMeta({ generation: 0, sqliteUserVersion: SQLITE_SCHEMA_VERSION, dirty: false, reason: 'm4b0' })
    expect((await getIdbCacheMeta())?.content?.dirty).toBe(true)
  })

  it('factories：facts 写 meta 保留 content revision；完整应用后才转 clean', async () => {
    await bootContentSqlite()
    await noteContentIdbCacheApplied({ revision: 7, live: 3, full: true })
    expect((await getIdbCacheMeta())?.content).toMatchObject({ appliedRevision: 7, appliedLive: 3, dirty: false })
    await markIdbCacheDirty('settings-cache-write-failed')
    await clearIdbCacheDirty({ generation: 0, sqliteUserVersion: SQLITE_SCHEMA_VERSION, dirty: false })
    expect((await getIdbCacheMeta())?.content?.appliedRevision).toBe(7)
    expect((await getContentIdbCacheFreshness({ revision: 7, live: 3 })).ok).toBe(true)
    // revision 前进但未完整应用 → 不再可信
    expect((await getContentIdbCacheFreshness({ revision: 8, live: 3 })).code).toBe('E_CONTENT_CACHE_REVISION_MISMATCH')
    // live 变化同样不可信（revision 相同但行被删/加）
    expect((await getContentIdbCacheFreshness({ revision: 7, live: 4 })).code).toBe('E_CONTENT_CACHE_LIVE_MISMATCH')
  })

  it('内容写失败用 content dirty；单批增量应用不把内容标干净、也不推进 appliedRevision', async () => {
    await bootContentSqlite()
    await markContentIdbCacheDirty('content-entities-cache-write-failed')
    await noteContentIdbCacheApplied({ revision: 9, full: false })
    // 单批写入只能证明「这几行落进 IDB」，不能证明整体对齐：dirty 保持、revision 不前进
    const state = (await getIdbCacheMeta())?.content
    expect(state?.dirty).toBe(true)
    expect(state?.appliedRevision).toBeUndefined()
    expect(state?.lastWrittenRevision).toBe(9)
    expect((await getContentIdbCacheFreshness({ revision: 9 })).ok).toBe(false)
  })

  it('可信标记 + 连续 revision +1 的增量应用可前进；跳号则保持陈旧（fail-closed）', async () => {
    await bootContentSqlite()
    await noteContentIdbCacheApplied({ revision: 5, live: 2, full: true })
    // 连续 +1：contentWrite 单事务写成功，IDB 也写成功 → 可以继续信任
    await noteContentIdbCacheApplied({ revision: 6, full: false })
    const advanced = (await getIdbCacheMeta())?.content
    expect(advanced?.appliedRevision).toBe(6)
    expect(advanced?.dirty).toBe(false)
    // appliedLive 已清（单批推不出 live 总数），live 校验自动跳过
    expect(advanced?.appliedLive).toBeUndefined()
    expect((await getContentIdbCacheFreshness({ revision: 6 })).ok).toBe(true)
    // 跳号（+2，中间有未知写入）→ 不前进
    await noteContentIdbCacheApplied({ revision: 8, full: false })
    const stale = (await getIdbCacheMeta())?.content
    expect(stale?.appliedRevision).toBe(6)
    expect((await getContentIdbCacheFreshness({ revision: 8 })).code).toBe('E_CONTENT_CACHE_REVISION_MISMATCH')
  })
})

describe('task-342 H-1c · 导入后差集门禁改用内容 freshness', () => {
  it('内容 cache 陈旧（无标记/revision 不一致）→ 放行前拒绝，且不写任何 tombstone', async () => {
    await bootContentSqlite()
    ;(globalThis as unknown as { MomoBridge?: unknown }).MomoBridge = { isNativeApp: () => 'momo-apk' }
    const rows: MockRow[] = [customDeckRow(), wordRow(0)]
    const mock = installContentMock({ rows, revision: 10 })
    // 没有内容新鲜度标记 → 不可信
    const blocked = await ensureContentSourceAfterImport()
    expect(blocked.ok).toBe(false)
    expect(blocked.code).toBe('E_IDB_CACHE_DIRTY_AFTER_IMPORT')
    expect(mock.deletesWritten).toEqual([])
    expect((await getDb().meta.get('import.contentFreshnessGate.diag'))?.value).toMatchObject({ revision: 10, live: 2 })

    // facts 路径把 dirty 写成 clean 也不能放行（旧实现正是被这一步绕过的）
    await writeIdbCacheMeta({ generation: 0, sqliteUserVersion: SQLITE_SCHEMA_VERSION, dirty: false, reason: 'facts-only' })
    const stillBlocked = await ensureContentSourceAfterImport()
    expect(stillBlocked.ok).toBe(false)

    // IDB 内容表就是该 revision 的完整快照 → 放行
    await noteContentIdbCacheApplied({ revision: 10, live: 2, full: true })
    const allowed = await ensureContentSourceAfterImport({ idbContentKeys: rows.map((row) => row.key) })
    expect(allowed.ok, allowed.error ?? '').toBe(true)
    expect(allowed.tombstoned).toBe(0)
  }, 60_000)
})

describe('task-342 H-3 · 覆盖安装/IDB 被回收后内容 cache 自愈', () => {
  it('content_kv 非空 + IDB 内容表为空 → 轻量 apply 自愈并写新鲜度标记', async () => {
    await bootContentSqlite()
    ;(globalThis as unknown as { MomoBridge?: unknown }).MomoBridge = { isNativeApp: () => 'momo-apk' }
    const rows: MockRow[] = [customDeckRow(), ...Array.from({ length: 1199 }, (_, index) => wordRow(index))]
    installContentMock({ rows, revision: 20 })
    const db = getDb()
    expect(await db.words.count()).toBe(0)

    const healed = await healContentIdbCacheIfNeeded()
    expect(healed.ok, healed.error ?? '').toBe(true)
    expect(healed.skipped).toBeUndefined()
    expect(healed.applied).toBe(1200)
    expect(await db.decks.get('custom')).toBeTruthy()
    expect(await db.words.where('deckId').equals('custom').count()).toBe(1199)
    const meta = await getIdbCacheMeta()
    expect(meta?.content).toMatchObject({ appliedRevision: 20, appliedLive: 1200, dirty: false })
    expect((await db.meta.get('contentCacheHeal.diag'))?.value).toMatchObject({ ok: true, appliedRows: 1200 })
  }, 180_000)

  it('新鲜度可信时自愈直接跳过（不重复全量 apply）', async () => {
    await bootContentSqlite()
    ;(globalThis as unknown as { MomoBridge?: unknown }).MomoBridge = { isNativeApp: () => 'momo-apk' }
    const rows: MockRow[] = [customDeckRow(), wordRow(0)]
    installContentMock({ rows, revision: 3 })
    await noteContentIdbCacheApplied({ revision: 3, live: 2, full: true })
    const healed = await healContentIdbCacheIfNeeded()
    expect(healed.ok).toBe(true)
    expect(healed.skipped).toBe('content-cache-fresh')
  })

  it('content_kv 为空 / 恢复中断 → 跳过（不抢 seed 与恢复流程的职责）', async () => {
    await bootContentSqlite()
    ;(globalThis as unknown as { MomoBridge?: unknown }).MomoBridge = { isNativeApp: () => 'momo-apk' }
    installContentMock({ rows: [], revision: 1 })
    expect((await healContentIdbCacheIfNeeded()).skipped).toBe('content-kv-empty')

    const rows: MockRow[] = [customDeckRow(), wordRow(0)]
    installContentMock({ rows, revision: 4 })
    await getDb().meta.put({ key: 'content.restore.stageNow', value: { id: 'base-x', at: Date.now() }, updatedAt: Date.now() })
    expect((await healContentIdbCacheIfNeeded()).skipped).toBe('content-restore-interrupted')
  })

  it('自愈失败不静默：返回 ok:false + 写 diag + 内容保持 dirty', async () => {
    await bootContentSqlite()
    ;(globalThis as unknown as { MomoBridge?: unknown }).MomoBridge = { isNativeApp: () => 'momo-apk' }
    const rows: MockRow[] = [customDeckRow(), wordRow(0)]
    // counts 多报：apply 完成后对账失败 → 整体失败
    installContentMock({ rows, revision: 6, countsTotalOverride: rows.length + 1 })
    const healed = await healContentIdbCacheIfNeeded()
    expect(healed.ok).toBe(false)
    expect(healed.code).toBe('E_CONTENT_CACHE_HEAL_FAILED')
    expect(healed.error ?? '').toMatch(/行数校验失败|contentCounts/)
    expect((await getIdbCacheMeta())?.content?.dirty).toBe(true)
    expect((await getDb().meta.get('contentCacheHeal.diag'))?.value).toMatchObject({ ok: false })
  }, 60_000)
})

describe('task-342 · 轻量 apply 自身分页 + tombstone 应用', () => {
  it('1200 行全应用；tombstone 行会从 IDB 删除', async () => {
    await bootContentSqlite()
    const rows: MockRow[] = [customDeckRow(), ...Array.from({ length: 1199 }, (_, index) => wordRow(index))]
    installContentMock({ rows, revision: 30 })
    const db = getDb()
    // 预置一条会被 tombstone 的词
    await db.words.put({ id: 'custom:w0', deckId: 'custom', headword: 'w0', headwordLower: 'w0', meanings: [], examples: [], mnemonics: [], phrases: [], tags: [], order: 0, createdAt: 1, updatedAt: 1 } as never)
    const applied = await applyContentKvToIdbCacheLight()
    expect(applied.ok, applied.error ?? '').toBe(true)
    expect(applied.rows).toBe(1200)
    expect((await getIdbCacheMeta())?.content).toMatchObject({ appliedRevision: 30, appliedLive: 1200 })

    // 现在把其中一行改成 tombstone：轻量 apply 应删除对应 IDB 行
    const tombstoned = rows.map((row) => (row.key === 'word:custom:w5' ? { ...row, deleted: 1 as const, json: 'null' } : row))
    installContentMock({ rows: tombstoned, revision: 31 })
    const counts = await readContentCounts()
    expect(counts.total).toBe(1200)
    expect(counts.deleted).toBe(1)
    const appliedAgain = await applyContentKvToIdbCacheLight()
    expect(appliedAgain.ok, appliedAgain.error ?? '').toBe(true)
    expect(await db.words.get('custom:w5')).toBeUndefined()
    expect((await getIdbCacheMeta())?.content).toMatchObject({ appliedRevision: 31, appliedLive: 1199 })
  }, 180_000)
})

describe('0.19.2 · 轻量 apply 撞上并发写（public 首启内容包导入中自愈）', () => {
  it('分页期间 revision 前进 → 自动重试整轮，而不是直接报「自动修复未成功」', async () => {
    await bootContentSqlite()
    const rows: MockRow[] = [customDeckRow(), ...Array.from({ length: 1499 }, (_, index) => wordRow(index))]
    // 模拟 native contentList 在「首次被动写入打乱 offset」后返回重复页：
    // 第 1 轮 offset>0 时返回第一页（整页重复），并让 revision +1（并发写发生）；
    // 之后各轮恢复正常分页 + 稳定 revision。
    let revision = 40
    let drifted = false
    let seq = 0
    setSqliteTransport({
      sqliteCall(json: string) {
        const req = JSON.parse(json) as { id: string; method: string; payload?: Record<string, unknown> }
        const id = `${req.id}-r${++seq}`
        setTimeout(() => {
          const cb = (globalThis as unknown as { __momoSqliteResult?: (id: string, j: string) => void }).__momoSqliteResult
          const live = rows.filter((row) => row.deleted === 0)
          if (req.method === 'contentCounts') {
            const byKind: Record<string, number> = {}
            for (const row of live) byKind[row.kind] = (byKind[row.kind] ?? 0) + 1
            cb?.(id, JSON.stringify({ ok: true, total: rows.length, deleted: rows.length - live.length, byKind, revision }))
            return
          }
          if (req.method === 'contentList') {
            const payload = req.payload ?? {}
            const offset = Math.max(0, Number(payload.offset ?? 0))
            const limit = Math.max(1, Number(payload.limit ?? 200))
            if (!drifted && offset > 0) {
              drifted = true
              revision += 1 // 并发写：content_kv revision 前进
              const firstPage = rows.slice(0, limit)
              cb?.(id, JSON.stringify({ ok: true, revision, rows: firstPage, hasMore: true }))
              return
            }
            const page = rows.slice(offset, offset + limit)
            cb?.(id, JSON.stringify({ ok: true, revision, rows: page, hasMore: offset + page.length < rows.length }))
            return
          }
          cb?.(id, JSON.stringify({ ok: true }))
        }, 0)
        return JSON.stringify({ requestId: id })
      },
    })
    const applied = await applyContentKvToIdbCacheLight()
    expect(applied.ok, applied.error ?? '').toBe(true)
    expect(applied.rows).toBe(rows.length)
    expect((await getIdbCacheMeta())?.content).toMatchObject({ appliedRevision: revision, appliedLive: rows.length })
  }, 60_000)
})
