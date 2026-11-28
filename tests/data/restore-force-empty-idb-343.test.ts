/**
 * task-343（审计B 阻断 + 中危）：
 *
 * 1. 【阻断】「清空 → 从自动备份恢复 → logs 恢复」场景：IDB facts 全空时
 *    `rebuildIdbCacheFromSqlite({force:true})` 的分叉检测循环零次执行 → conflict 恒 undefined。
 *    旧实现把 force 重写分支挂在 `conflict` 上 → 分支不可达 → 落到普通 delta 路径 →
 *    counts 门禁（IDB 0 vs SQLite N）拒绝 → `restoreDb` 已换库却返回 ok:false →
 *    调用方误标 contentKvStale + 写源回 idb（双源分叉）→ 重启 readonly。
 *
 * 2. 【中】`sqlite-safety-*` 内部快照：不进恢复候选、恢复结束后清理、不占自动备份配额。
 *
 * 3. 【中】`skipPostRestoreCacheRebuild` 语义过大：应只跳 cache 重建，
 *    写源修复 / stale 清除照常执行。
 */
import './test-utils'
import { afterEach, describe, expect, it } from 'vitest'
import {
  getDb,
  getLearningWriteSource,
  listValidSqliteBackupFiles,
  persistLearningWriteSource,
  rebuildIdbCacheFromSqlite,
  resetDatabase,
  restoreSqliteFactsBackup,
  setSqliteTransport,
  SQLITE_SCHEMA_VERSION,
  runAutoBackup,
  AUTO_BACKUP_KEEP,
  type SqliteBackupManifest,
  type AutoBackupBridge,
  type AutoBackupEntry,
} from '../../src/data'

afterEach(async () => {
  setSqliteTransport(null)
  await persistLearningWriteSource('idb').catch(() => undefined)
})

interface MockOptions {
  /** restoreDb 成功后 SQLite 里的 facts 行数 */
  restoredStates?: number
  restoredPlans?: number
  restoredLogs?: number
  /** 让 cache 重建阶段的「重新查询」抛错，模拟恢复后 cache 重建失败 */
  failCacheRequeries?: boolean
}

/** 内存版 SQLite transport：restoreDb 前空库，restoreDb 后变成备份内容 */
function install(opts: MockOptions = {}) {
  const restoredStates = opts.restoredStates ?? 3
  const restoredPlans = opts.restoredPlans ?? 0
  const restoredLogs = opts.restoredLogs ?? 0
  const rows = {
    states: Array.from({ length: restoredStates }, (_, i) => ({
      word_id: `w${i}`,
      deck_id: 'deck-1',
      phase: 'review',
      stability: 1,
      difficulty: 5,
      reps: i,
      lapses: 0,
      first_seen_at: null,
      last_reviewed_at: null,
      due_at: null,
      next_interval_days: 1,
      retrievability: 0,
      last_rating: null,
      same_day_count: 0,
      same_day_date: '',
      meaning_stats_json: '{}',
      same_day_requeued: 0,
      created_at: 1,
      updated_at: 10 + i,
    })),
    plans: Array.from({ length: restoredPlans }, (_, i) => ({
      id: `plan-${i}`,
      date: '2026-11-28',
      deck_id: 'deck-1',
      word_ids_json: '[]',
      idx: 0,
      sources_json: '{}',
      goals_json: '{"dailyGoal":0,"dueCount":0,"newBudget":0,"extraCount":0}',
      ratings_json: '[]',
      completed_at: null,
      created_at: 1,
      updated_at: 1,
    })),
    settings: [] as Array<Record<string, unknown>>,
    review_logs: Array.from({ length: restoredLogs }, (_, i) => ({
      id: 100 + i,
      word_id: `w${i}`,
      deck_id: 'deck-1',
      rating: 'good',
      reviewed_at: 1000 + i,
      stability_before: 1,
      difficulty_before: 5,
      stability_after: 2,
      difficulty_after: 5,
      elapsed_days: 0,
      next_interval_days: 1,
      long_term_update: 0,
      corrected: 0,
    })),
  }
  const state = {
    restored: false,
    deleted: [] as string[],
    /** states 表被查询次数（区分 cache-rebuild 的首次读取 / 重写前重查） */
    stateQueries: 0,
  }
  const live = () => (state.restored ? rows : { states: [] as Array<Record<string, unknown>>, plans: [] as Array<Record<string, unknown>>, settings: [] as Array<Record<string, unknown>>, review_logs: [] as Array<Record<string, unknown>> })
  const counts = () => {
    const table = live()
    return { states: table.states.length, plans: table.plans.length, settings: table.settings.length, review_logs: table.review_logs.length }
  }
  let seq = 0
  setSqliteTransport({
    sqliteCall(json: string) {
      const req = JSON.parse(json) as {
        id: string
        method: string
        payload?: { table?: string; offset?: number; limit?: number; name?: string; path?: string }
      }
      const id = `${req.id}-r${++seq}`
      setTimeout(() => {
        const cb = (globalThis as unknown as { __momoSqliteResult?: (id: string, payload: string) => void }).__momoSqliteResult
        const reply = (payload: Record<string, unknown>) => cb?.(id, JSON.stringify(payload))
        if (req.method === 'health') {
          reply({ ok: true, userVersion: SQLITE_SCHEMA_VERSION, counts: counts(), readOnly: false, integrityOk: true, wal: true, synchronous: 'FULL', sizeBytes: 4096 })
          return
        }
        if (req.method === 'backup') {
          // 内部安全快照：名字固定为 safety 前缀，便于断言清理
          reply({ ok: true, name: 'sqlite-safety-mock.db', path: '/p/sqlite-safety-mock.db', bytes: 4096, checksum: 'x', integrityOk: true })
          return
        }
        if (req.method === 'restoreDb') {
          state.restored = true
          reply({ ok: true })
          return
        }
        if (req.method === 'integrity') {
          reply({ ok: true, integrityOk: true })
          return
        }
        if (req.method === 'deleteBackup') {
          state.deleted.push(String(req.payload?.name ?? ''))
          reply({ ok: true })
          return
        }
        if (req.method === 'query') {
          const table = String(req.payload?.table ?? '')
          if (table === 'states') {
            state.stateQueries += 1
            if (opts.failCacheRequeries && state.stateQueries > 1) {
              reply({ ok: false, message: 'mock requery boom' })
              return
            }
          }
          const all = (live() as Record<string, Array<Record<string, unknown>>>)[table] ?? []
          const offset = Number(req.payload?.offset ?? 0)
          const limit = Number(req.payload?.limit ?? all.length)
          reply({ ok: true, rows: all.slice(offset, offset + limit), nextCursor: null })
          return
        }
        reply({ ok: true, rows: [] })
      }, 0)
      return JSON.stringify({ requestId: id })
    },
  })
  return state
}

const manifest = (states: number, logs = 0): SqliteBackupManifest => ({
  format: 'momo-sqlite-backup-manifest',
  formatVersion: 1,
  name: 'sqlite-backup-target.db',
  path: '/p/sqlite-backup-target.db',
  bytes: 4096,
  createdAt: 1,
  userVersion: SQLITE_SCHEMA_VERSION,
  dataEpoch: 0,
  counts: { states, plans: 0, settings: 0, reviewLogs: logs },
  integrityOk: true,
})

const STALE_KEY = 'contentKvStale'

describe('task-343 §1 force 分支在空 IDB 场景可达（A/B 对照）', () => {
  it('空 IDB + force → 以 SQLite 为准全量重写（旧实现此处落 delta 门禁）', async () => {
    await resetDatabase()
    const mock = install({ restoredStates: 3 })
    // 先把 mock 切到「库已有 3 条」：模拟 restoreDb 已完成
    mock.restored = true
    const result = await rebuildIdbCacheFromSqlite({
      unsafe: true,
      force: true,
      preBackup: async () => ({ ok: true }),
    })
    expect(result.ok).toBe(true)
    expect(result.cacheCounts?.states).toBe(3)
    expect(await getDb().states.count()).toBe(3)
  })

  it('对照：同一个空 IDB 不传 force → 仍然拒绝（不得放宽门禁）', async () => {
    await resetDatabase()
    const mock = install({ restoredStates: 3 })
    mock.restored = true
    const result = await rebuildIdbCacheFromSqlite({ unsafe: true, skipWriteLock: true })
    expect(result.ok).toBe(false)
    expect(String(result.error)).toContain('counts')
    expect(await getDb().states.count()).toBe(0)
  })

  it('有 conflict 的分支仍然可达（force 不被门禁提前 return 掉）', async () => {
    await resetDatabase()
    const mock = install({ restoredStates: 1 })
    mock.restored = true
    // IDB 里放一条比 SQLite 更新的 state → 分叉冲突
    await getDb().states.put({
      wordId: 'w0',
      deckId: 'deck-1',
      phase: 'learning',
      stability: 1,
      difficulty: 5,
      reps: 99,
      lapses: 0,
      firstSeenAt: null,
      lastReviewedAt: null,
      dueAt: null,
      nextIntervalDays: 1,
      retrievability: 0,
      lastRating: null,
      sameDayCount: 0,
      sameDayDate: '',
      meaningStats: {},
      sameDayRequeued: 0,
      createdAt: 1,
      updatedAt: 999,
    } as never)
    const result = await rebuildIdbCacheFromSqlite({ unsafe: true, force: true, preBackup: async () => ({ ok: true }) })
    expect(result.ok).toBe(true)
    // 以 SQLite 为准：IDB 被重写成 SQLite 的版本
    expect((await getDb().states.get('w0'))?.reps).toBe(0)
  })
})

describe('task-343 §1 清空后恢复（阻断场景）', () => {
  it('清空 → 恢复：ok:true + IDB 有数据 + 不标 stale + 写源 sqlite + 安全快照被清理', async () => {
    await resetDatabase()
    // 模拟「清空数据」后的状态：IDB facts 全空、写源 sqlite、content_kv 曾被标 stale 过又清掉
    await persistLearningWriteSource('sqlite')
    await getDb().meta.put({ key: STALE_KEY, value: { at: 1, reason: 'leftover' }, updatedAt: 1 })
    const mock = install({ restoredStates: 3, restoredLogs: 2 })

    const result = await restoreSqliteFactsBackup({ path: '/p/target.db', manifest: manifest(3, 2) }, { preBackup: async () => ({ ok: true }) })

    expect(result.ok).toBe(true)
    expect(result.restoredDb).toBe(true)
    expect(result.counts?.states).toBe(3)
    // IDB cache 真的被重建（不是空 cache 却报成功）
    expect(await getDb().states.count()).toBe(3)
    expect(await getDb().reviewLogs.count()).toBe(2)
    // 写源回到 sqlite（不能因 cache 失败回 idb 造成双源分叉）
    expect(getLearningWriteSource()).toBe('sqlite')
    // 恢复后 kv 可信 → stale 必须被清除（否则内容备份永久死锁）
    expect(await getDb().meta.get(STALE_KEY)).toBeUndefined()
    // 内部安全快照已清理，不留在备份目录
    expect(mock.deleted).toContain('sqlite-safety-mock.db')
  })

  it('库已换成功但 cache 重建失败：ok:false 但 restoredDb:true，且写源/stale 修复照常执行', async () => {
    await resetDatabase()
    await persistLearningWriteSource('idb')
    await getDb().meta.put({ key: STALE_KEY, value: { at: 1 }, updatedAt: 1 })
    const mock = install({ restoredStates: 3, failCacheRequeries: true })

    const result = await restoreSqliteFactsBackup({ path: '/p/target.db', manifest: manifest(3) }, { preBackup: async () => ({ ok: true }) })

    // 诚实报告：cache 没重建成功
    expect(result.ok).toBe(false)
    // 但数据已经回到备份 → 必须有 restoredDb=true，调用方据此不把恢复当失败
    expect(result.restoredDb).toBe(true)
    expect(String(result.error)).toMatch(/cache|写源/)
    // 关键修复点：写源仍然被修好（旧实现整块跳过 → idb 双源分叉）
    expect(getLearningWriteSource()).toBe('sqlite')
    // stale 清除也不被 cache 失败阻断（旧实现会导致内容死锁）
    expect(await getDb().meta.get(STALE_KEY)).toBeUndefined()
    // 回滚点已不需要（库已换成功），快照应清理
    expect(mock.deleted).toContain('sqlite-safety-mock.db')
  })

  it('restoreDb 失败：ok:false + restoredDb:false（调用方可报失败并保留 stale 语义）', async () => {
    await resetDatabase()
    await persistLearningWriteSource('idb')
    await getDb().meta.put({ key: STALE_KEY, value: { at: 1 }, updatedAt: 1 })
    let seq = 0
    const deleted: string[] = []
    setSqliteTransport({
      sqliteCall(json: string) {
        const req = JSON.parse(json) as { id: string; method: string; payload?: { name?: string } }
        const id = `${req.id}-r${++seq}`
        setTimeout(() => {
          const cb = (globalThis as unknown as { __momoSqliteResult?: (id: string, payload: string) => void }).__momoSqliteResult
          const reply = (payload: Record<string, unknown>) => cb?.(id, JSON.stringify(payload))
          if (req.method === 'health') reply({ ok: true, userVersion: SQLITE_SCHEMA_VERSION, counts: { states: 3, plans: 0, settings: 0, review_logs: 0 }, readOnly: false, integrityOk: true })
          else if (req.method === 'backup') reply({ ok: true, name: 'sqlite-safety-mock.db', path: '/p/safety.db', bytes: 4096, integrityOk: true })
          else if (req.method === 'restoreDb') reply({ ok: false, message: 'mock restore fail' })
          else if (req.method === 'deleteBackup') { deleted.push(String(req.payload?.name ?? '')); reply({ ok: true }) }
          else if (req.method === 'integrity') reply({ ok: true, integrityOk: true })
          else reply({ ok: true, rows: [] })
        }, 0)
        return JSON.stringify({ requestId: id })
      },
    })

    const result = await restoreSqliteFactsBackup({ path: '/p/target.db', manifest: manifest(3) }, { preBackup: async () => ({ ok: true }) })
    expect(result.ok).toBe(false)
    expect(result.restoredDb).toBe(false)
    // 明确失败时不得擅自清 stale（内容是否可信交给上层按 restoredDb 判定）
    expect(await getDb().meta.get(STALE_KEY)).toBeTruthy()
    // 回滚也失败（mock 对 restoreDb 一律失败）→ safety 快照是唯一数据副本，必须保留给手动恢复
    expect(deleted).not.toContain('sqlite-safety-mock.db')
  })

  it('restoreDb 失败但回滚成功：安全快照可清理', async () => {
    await resetDatabase()
    let seq = 0
    const deleted: string[] = []
    const restorePaths: string[] = []
    setSqliteTransport({
      sqliteCall(json: string) {
        const req = JSON.parse(json) as { id: string; method: string; payload?: { name?: string; path?: string } }
        const id = `${req.id}-r${++seq}`
        setTimeout(() => {
          const cb = (globalThis as unknown as { __momoSqliteResult?: (id: string, payload: string) => void }).__momoSqliteResult
          const reply = (payload: Record<string, unknown>) => cb?.(id, JSON.stringify(payload))
          if (req.method === 'health') reply({ ok: true, userVersion: SQLITE_SCHEMA_VERSION, counts: { states: 3, plans: 0, settings: 0, review_logs: 0 }, readOnly: false, integrityOk: true })
          else if (req.method === 'backup') reply({ ok: true, name: 'sqlite-safety-mock.db', path: '/p/safety.db', bytes: 4096, integrityOk: true })
          else if (req.method === 'restoreDb') {
            const path = String(req.payload?.path ?? '')
            restorePaths.push(path)
            // 目标备份失败，回滚到 safety 成功
            reply(path === '/p/safety.db' ? { ok: true } : { ok: false, message: 'mock restore fail' })
          } else if (req.method === 'deleteBackup') { deleted.push(String(req.payload?.name ?? '')); reply({ ok: true }) }
          else if (req.method === 'integrity') reply({ ok: true, integrityOk: true })
          else reply({ ok: true, rows: [] })
        }, 0)
        return JSON.stringify({ requestId: id })
      },
    })

    const result = await restoreSqliteFactsBackup({ path: '/p/target.db', manifest: manifest(3) }, { preBackup: async () => ({ ok: true }) })
    expect(result.ok).toBe(false)
    expect(result.restoredDb).toBe(false)
    expect(restorePaths).toEqual(['/p/target.db', '/p/safety.db'])
    // 已回滚到快照 → 快照本身可清理
    expect(deleted).toContain('sqlite-safety-mock.db')
  })
})

describe('task-343 §1 重启后 readonly 可自愈（同一 force 分支）', () => {
  it('meta=readonly + IDB 空 + SQLite 有数据 → restoreLearningWriteSource 恢复 sqlite', async () => {
    await resetDatabase()
    await persistLearningWriteSource('readonly')
    const mock = install({ restoredStates: 3 })
    mock.restored = true
    const { restoreLearningWriteSource } = await import('../../src/data')
    const source = await restoreLearningWriteSource()
    expect(source).toBe('sqlite')
    expect(await getDb().states.count()).toBe(3)
  })

  it('diagnoseAndRecoverSqliteSource 同样能在空 IDB 场景重建（Debug 自愈按钮路径）', async () => {
    await resetDatabase()
    await persistLearningWriteSource('readonly')
    const mock = install({ restoredStates: 2 })
    mock.restored = true
    const { diagnoseAndRecoverSqliteSource } = await import('../../src/data')
    const diag = await diagnoseAndRecoverSqliteSource()
    expect(diag.recovered).toBe(true)
    expect(diag.rebuilt).toBe(true)
    expect(getLearningWriteSource()).toBe('sqlite')
    expect(await getDb().states.count()).toBe(2)
  })
})

describe('task-343 §3 skipCacheRebuild 只跳 cache', () => {
  it('跳过 cache 重建时，写源修复与 stale 清除仍执行（ok 语义不变）', async () => {
    await resetDatabase()
    await persistLearningWriteSource('idb')
    await getDb().meta.put({ key: STALE_KEY, value: { at: 1 }, updatedAt: 1 })
    const mock = install({ restoredStates: 2 })

    const result = await restoreSqliteFactsBackup(
      { path: '/p/target.db', manifest: manifest(2) },
      { preBackup: async () => ({ ok: true }), skipPostRestoreCacheRebuild: true },
    )
    expect(result.ok).toBe(true)
    expect(result.restoredDb).toBe(true)
    expect(await getDb().states.count()).toBe(0) // cache 确实被跳过
    expect(getLearningWriteSource()).toBe('sqlite') // 写源不再被一起跳过
    expect(await getDb().meta.get(STALE_KEY)).toBeUndefined() // stale 清除也不再被跳过
    expect(mock.deleted).toContain('sqlite-safety-mock.db')
  })
})

describe('task-343 §2 safety 快照不进候选', () => {
  it('候选列表（UI/手动恢复）不含 sqlite-safety-*', async () => {
    await resetDatabase()
    let seq = 0
    const safetyManifest = JSON.stringify({ ...manifest(5), name: 'sqlite-safety-1.db' })
    const autoManifest = JSON.stringify({ ...manifest(5), name: 'sqlite-auto-backup-1.db' })
    setSqliteTransport({
      sqliteCall(json: string) {
        const req = JSON.parse(json) as { id: string; method: string; payload?: { name?: string } }
        const id = `${req.id}-r${++seq}`
        setTimeout(() => {
          const cb = (globalThis as unknown as { __momoSqliteResult?: (id: string, payload: string) => void }).__momoSqliteResult
          const reply = (payload: Record<string, unknown>) => cb?.(id, JSON.stringify(payload))
          if (req.method === 'listBackups') {
            reply({
              ok: true,
              backups: [
                { name: 'sqlite-safety-1.db', path: '/p/s', size: 4096, mtime: 30, manifest: true },
                { name: 'sqlite-auto-backup-1.db', path: '/p/a', size: 4096, mtime: 20, manifest: true },
                { name: 'sqlite-backup-1.db', path: '/p/m', size: 4096, mtime: 10, manifest: true },
              ],
            })
            return
          }
          if (req.method === 'readBackupManifest') {
            const name = String(req.payload?.name ?? '')
            reply({ ok: true, manifest: name.startsWith('sqlite-safety') ? safetyManifest : autoManifest })
            return
          }
          reply({ ok: true, rows: [] })
        }, 0)
        return JSON.stringify({ requestId: id })
      },
    })
    const files = await listValidSqliteBackupFiles()
    expect(files.map((file) => file.name)).toEqual(['sqlite-backup-1.db'])

    const { listValidatedAutoBackupsForUi } = await import('../../src/app/utils/auto-backup-service')
    const candidates = await listValidatedAutoBackupsForUi()
    expect(candidates.some((entry) => entry.name.startsWith('sqlite-safety-'))).toBe(false)
    // 用户备份/自动备份仍可见
    expect(candidates.map((entry) => entry.name)).toContain('sqlite-auto-backup-1.db')
  })
})

describe('task-343 §2 safety 不占自动备份配额', () => {
  it('自动备份裁剪只数 auto 文件；safety 走独立配额，不会挤掉真实备份', async () => {
    await resetDatabase()
    await persistLearningWriteSource('sqlite')
    const files = new Map<string, { size: number; mtime: number }>()
    const deleted: string[] = []
    // 9 份自动备份 + 3 份很旧的内部 safety 快照
    for (let i = 0; i < 9; i += 1) files.set(`sqlite-auto-backup-${i}.db`, { size: 4096, mtime: 1000 + i })
    for (let i = 0; i < 3; i += 1) files.set(`sqlite-safety-${i}.db`, { size: 4096, mtime: i + 1 })
    const bridge: AutoBackupBridge = {
      isAvailable: () => true,
      save: () => ({ ok: true, mode: 'native' as const }),
      list: (): AutoBackupEntry[] => [...files.entries()].map(([name, file]) => ({ name, size: file.size, mtime: file.mtime, path: `/p/${name}` })),
      read: () => null,
      delete: (name: string) => { deleted.push(name); return files.delete(name) },
      prune: () => 0,
      getFlag: () => '',
      setFlag: () => true,
      appendDiagLog: () => undefined,
    }
    let seq = 0
    setSqliteTransport({
      sqliteCall(json: string) {
        const req = JSON.parse(json) as { id: string; method: string; payload?: { name?: string } }
        const id = `${req.id}-r${++seq}`
        setTimeout(() => {
          const cb = (globalThis as unknown as { __momoSqliteResult?: (id: string, payload: string) => void }).__momoSqliteResult
          const reply = (payload: Record<string, unknown>) => cb?.(id, JSON.stringify(payload))
          if (req.method === 'health') reply({ ok: true, userVersion: SQLITE_SCHEMA_VERSION, counts: { states: 3, plans: 0, settings: 0, review_logs: 0 }, readOnly: false, integrityOk: true })
          else if (req.method === 'backup') {
            const name = String(req.payload?.name ?? '')
            files.set(name, { size: 4096, mtime: 5000 })
            reply({ ok: true, name, path: `/p/${name}`, bytes: 4096, integrityOk: true })
          } else if (req.method === 'listBackups') reply({ ok: true, backups: [...files.entries()].map(([name, file]) => ({ name, path: `/p/${name}`, size: file.size, mtime: file.mtime, manifest: true })) })
          else if (req.method === 'deleteBackup') { deleted.push(String(req.payload?.name ?? '')); files.delete(String(req.payload?.name ?? '')); reply({ ok: true }) }
          else reply({ ok: true, rows: [] })
        }, 0)
        return JSON.stringify({ requestId: id })
      },
    })

    const result = await runAutoBackup(bridge, { force: true })
    expect(result.mode).toBe('backed-up')
    const autoLeft = [...files.keys()].filter((name) => name.startsWith('sqlite-auto-backup-')).length
    // 10 份 auto（9 旧 + 1 新）→ 保留 7；safety 不参与这个配额
    expect(autoLeft).toBe(AUTO_BACKUP_KEEP)
    // safety 按独立配额/保护期清理（旧的被裁剪），至少不会影响 auto 数量
    const safetyLeft = [...files.keys()].filter((name) => name.startsWith('sqlite-safety-')).length
    expect(safetyLeft).toBeLessThanOrEqual(2)
  })
})

describe('task-343 发布门禁：清空 → 从备份恢复 → logs 恢复（真实 clearAllData）', () => {
  it('整条链路：clearAllData 清空后从 facts 备份恢复，states/plans/logs 精确回来且写源 sqlite', async () => {
    const { installMemorySqlite } = await import('./helpers/sqlite-memory')
    const { buildInitialState, createDeck, clearAllData, createSqliteFactsBackup, updateSettings } = await import('../../src/data')
    await resetDatabase()
    const db = getDb()
    // 1) 造一份「真实进度」：2 词 2 state + 1 条 reviewLog + 1 条 plan
    const deck = await createDeck({
      name: 'gate-343',
      words: [{ headword: 'alpha', meanings: [{ cn: '甲' }] }, { headword: 'beta', meanings: [{ cn: '乙' }] }],
    })
    await updateSettings({ 'data.selectedDeckId': deck.id })
    const words = await db.words.where('deckId').equals(deck.id).toArray()
    const states = words.map((word, i) => ({ ...buildInitialState(word, 100 + i), phase: 'review' as const, reps: i + 1 }))
    await db.states.bulkPut(states as never)
    await db.reviewLogs.put({
      id: 1,
      wordId: words[0]!.id,
      deckId: deck.id,
      rating: 'good',
      reviewedAt: 1000,
      stabilityBefore: 1,
      difficultyBefore: 5,
      stabilityAfter: 2,
      difficultyAfter: 5,
      elapsedDays: 0,
      nextIntervalDays: 1,
      longTermUpdate: false,
      corrected: false,
    } as never)
    await db.plans.put({
      id: 'plan-gate-343',
      date: '2026-11-28',
      deckId: deck.id,
      wordIds: words.map((word) => word.id),
      index: 1,
      sources: {},
      goals: { dailyGoal: 2, dueCount: 2, newBudget: 0, extraCount: 0 },
      ratings: [],
      createdAt: 1,
      updatedAt: 1,
      completedAt: null,
    } as never)

    // 2) 内存 SQLite 与 IDB 一致（模拟已在 sqlite 写源运行中的设备）
    const mock = installMemorySqlite()
    mock.setRows('states', states.map((state) => ({
      word_id: state.wordId,
      deck_id: state.deckId,
      phase: state.phase,
      stability: state.stability,
      difficulty: state.difficulty,
      reps: state.reps,
      lapses: state.lapses,
      first_seen_at: state.firstSeenAt ?? null,
      last_reviewed_at: state.lastReviewedAt ?? null,
      due_at: state.dueAt ?? null,
      next_interval_days: state.nextIntervalDays,
      retrievability: state.retrievability,
      last_rating: state.lastRating ?? null,
      same_day_count: state.sameDayCount,
      same_day_date: state.sameDayDate,
      meaning_stats_json: JSON.stringify(state.meaningStats ?? {}),
      same_day_requeued: state.sameDayRequeued,
      created_at: state.createdAt,
      updated_at: state.updatedAt,
    })))
    mock.setRows('plans', [{
      id: 'plan-gate-343',
      date: '2026-11-28',
      deck_id: deck.id,
      word_ids_json: JSON.stringify(words.map((word) => word.id)),
      idx: 1,
      sources_json: '{}',
      goals_json: '{"dailyGoal":2,"dueCount":2,"newBudget":0,"extraCount":0}',
      ratings_json: '[]',
      completed_at: null,
      created_at: 1,
      updated_at: 1,
    }])
    mock.setRows('settings', [])
    mock.setRows('review_logs', [{
      id: 1,
      word_id: words[0]!.id,
      deck_id: deck.id,
      rating: 'good',
      reviewed_at: 1000,
      stability_before: 1,
      difficulty_before: 5,
      stability_after: 2,
      difficulty_after: 5,
      elapsed_days: 0,
      next_interval_days: 1,
      long_term_update: 0,
      corrected: 0,
    }])
    await persistLearningWriteSource('sqlite')

    // 3) 拍一份 facts 备份（发布门禁里的「自动备份」）
    const backup = await createSqliteFactsBackup('sqlite-auto-backup-gate.db')
    expect(backup.ok).toBe(true)
    const manifest = backup.manifest!
    expect(manifest.counts.states).toBe(2)
    expect(manifest.counts.reviewLogs).toBe(1)

    // 4) 清空全部数据（真实路径：清 SQLite facts + 清 IDB）
    await clearAllData({ preBackup: async () => ({ ok: true }), unsafe: true })
    expect(await db.states.count()).toBe(0)
    expect(await db.reviewLogs.count()).toBe(0)
    expect(mock.rows('states').length).toBe(0)
    expect(mock.rows('review_logs').length).toBe(0)

    // 5) 从备份恢复 —— 这就是之前阻断的场景：IDB facts 全空
    const restored = await restoreSqliteFactsBackup(
      { path: manifest.path, manifest },
      { preBackup: async () => ({ ok: true }), allowEmptyCurrent: true },
    )

    expect(restored.ok).toBe(true)
    expect(restored.restoredDb).toBe(true)
    // IDB cache 真的被重建（不是空 cache 却报成功）
    expect(await db.states.count()).toBe(2)
    expect(await db.plans.count()).toBe(1)
    expect(await db.reviewLogs.count()).toBe(1)
    // logs 内容也是备份时刻的（不只是条数）
    expect((await db.reviewLogs.get(1))?.rating).toBe('good')
    // 写源回到 sqlite，且没被标 stale
    expect(getLearningWriteSource()).toBe('sqlite')
    expect(await db.meta.get(STALE_KEY)).toBeUndefined()
  }, 60_000)
})
