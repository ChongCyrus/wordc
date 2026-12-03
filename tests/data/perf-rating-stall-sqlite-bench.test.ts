/**
 * perf-probe（2026-12-03）：评分后 **2s** 那条路径（SQLite facts checkpoint）的阻塞量化。
 *
 * 调用链（真实模块）：
 *   submitRating → notifySqliteFactsChanged(2000) → scheduleSqliteFactsCheckpoint(bridge, 2000)
 *   → setTimeout → saveSqliteFactsCheckpoint(bridge)
 *      → buildSqliteFactsCheckpoint(): sqliteHealth + 分页 queryAll(states/plans/settings)
 *      → JSON.stringify(checkpoint)                ← 同步，O(全量 states)
 *      → bridge.read × 4（旧 checkpoint，含 gunzip → String）
 *      → bridge.save × 4（同步 JSBridge：base64 + gzip + fsync + 逐字节回读）
 *
 * 量化重点：JS 主线程上真正同步跑的部分 = JSON.stringify + bridge.read 的 decode +
 * save 的 base64/gzip 前置。sqlite 查询本身是异步回调（不直接阻塞主线程），
 * 但会把结果（整表 states）一次性 post 回 JS，序列化/解析成本照样落在主线程。
 *
 * 运行：npx vitest run tests/data/perf-rating-stall-sqlite-bench.test.ts
 */
import './test-utils'
// @ts-expect-error 项目未装 @types/node（仅测试用）
import { readFileSync } from 'node:fs'
// @ts-expect-error 项目未装 @types/node（仅测试用）
import { gzipSync, gunzipSync } from 'node:zlib'
import { describe, it } from 'vitest'
import {
  saveSqliteFactsCheckpoint,
  setSqliteTransport,
  type AutoBackupBridge,
  type AutoBackupEntry,
} from '../../src/data'

/**
 * Node 的 Buffer 最小类型（项目未装 @types/node，仅测试用）。
 * 通过 globalThis 取，避免 `declare const Buffer` 与运行时值冲突。
 */
interface NodeBufferLike {
  length: number
  [index: number]: number
  toString(encoding: string): string
}
const NodeBuffer = (globalThis as unknown as {
  Buffer: { from(input: string | Uint8Array, encoding?: string): NodeBufferLike }
}).Buffer

const KB = (n: number) => `${(n / 1024).toFixed(0)}KB`
const REAL_BACKUP = '下载/daily-0.18.5-2026-11-27-pre-0.18.6.backup.json'

let SAMPLE: Array<Record<string, unknown>> = []
try {
  const raw = JSON.parse(readFileSync(REAL_BACKUP, 'utf8')) as { data: { states: Array<Record<string, unknown>> } }
  SAMPLE = raw.data.states
} catch {
  /* 无真机样本时用最小形状 */
}

/** 真机状态下 SQLite 行形状（snake_case 列），按真实 state 字段展开 */
function toSqliteRow(state: Record<string, unknown>, i: number): Record<string, unknown> {
  const row: Record<string, unknown> = {
    word_id: `w${i}`,
    deck_id: state.deckId ?? 'd',
    phase: state.phase ?? 'review',
    stability: state.stability ?? 1,
    difficulty: state.difficulty ?? 5,
    reps: state.reps ?? 0,
    lapses: state.lapses ?? 0,
    first_seen_at: state.firstSeenAt ?? null,
    last_reviewed_at: state.lastReviewedAt ?? null,
    due_at: state.dueAt ?? null,
    next_interval_days: state.nextIntervalDays ?? 1,
    retrievability: state.retrievability ?? 0.5,
    last_rating: state.lastRating ?? null,
    same_day_count: state.sameDayCount ?? 0,
    same_day_date: state.sameDayDate ?? '2026-12-03',
    same_day_requeued: state.sameDayRequeued ?? 0,
    today_progress: state.todayProgress ?? null,
    today_progress_level: state.todayProgressLevel ?? null,
    can_finish_today: state.canFinishToday ?? null,
    meaning_stats_json: JSON.stringify(state.meaningStats ?? {}),
    core_sense_stats_json: JSON.stringify(state.coreSenseStats ?? {}),
    part_stats_json: JSON.stringify(state.partStats ?? {}),
    created_at: state.createdAt ?? 1,
    updated_at: state.updatedAt ?? 1,
  }
  return row
}

function synthRows(n: number): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = []
  for (let i = 0; i < n; i += 1) {
    out.push(toSqliteRow(SAMPLE.length ? SAMPLE[i % SAMPLE.length]! : {}, i))
  }
  return out
}

/** 模拟 Android 同步 JSBridge（与 auto-backup.ts saveAutoBackup 同计算量） */
function androidSaveCost(text: string): number {
  const bytes = new TextEncoder().encode(text)
  const base64 = NodeBuffer.from(bytes).toString('base64')
  const decoded = NodeBuffer.from(base64, 'base64')
  const gz = gzipSync(decoded)
  let bad = 0
  for (let i = 0; i < gz.length; i += 1) if (gz[i] !== gz[i]) bad += 1
  if (bad !== 0) throw new Error('mismatch')
  return gz.length
}

class SyncNativeCostBridge implements AutoBackupBridge {
  files = new Map<string, NodeBufferLike>()
  seq = 0
  saveMs = 0
  saveCount = 0
  readMs = 0
  isAvailable() {
    return true
  }
  save(text: string, name: string) {
    const t0 = performance.now()
    androidSaveCost(text)
    this.files.set(name, gzipSync(NodeBuffer.from(text, 'utf8')))
    this.seq += 1
    this.saveMs += performance.now() - t0
    this.saveCount += 1
    return { ok: true, mode: 'native' as const, name, path: `/p/${name}` }
  }
  list(): AutoBackupEntry[] {
    return [...this.files.entries()].map(([name, gz]) => ({ name, size: gz.length, mtime: ++this.seq, path: `/p/${name}` }))
  }
  read(name: string) {
    const t0 = performance.now()
    const gz = this.files.get(name)
    const out = gz ? gunzipSync(gz).toString('utf8') : null
    this.readMs += performance.now() - t0
    return out
  }
  delete(name: string) {
    return this.files.delete(name)
  }
  prune() {
    return 0
  }
  getFlag() {
    return ''
  }
  setFlag() {
    return true
  }
  appendDiagLog() {
    return undefined
  }
}

/** 安装一个分页返回 n 条 states 的 sqlite transport（模拟真机 500/页 分页） */
function installTransport(stateCount: number): void {
  const rows = synthRows(stateCount)
  let seq = 0
  setSqliteTransport({
    sqliteCall(json: string) {
      const req = JSON.parse(json) as {
        id: string
        method: string
        payload?: { table?: string; limit?: number; offset?: number }
      }
      const id = `${req.id}-r${++seq}`
      setTimeout(() => {
        const cb = (globalThis as unknown as { __momoSqliteResult?: (id: string, j: string) => void }).__momoSqliteResult
        if (req.method === 'health') {
          cb?.(id, JSON.stringify({ ok: true, userVersion: 3, counts: { states: stateCount, plans: 1, settings: 12 }, integrityOk: true, readOnly: false }))
          return
        }
        if (req.payload?.table === 'states') {
          const limit = req.payload.limit ?? 500
          const offset = req.payload.offset ?? 0
          cb?.(id, JSON.stringify({ ok: true, rows: rows.slice(offset, offset + limit) }))
          return
        }
        if (req.payload?.table === 'settings') {
          cb?.(id, JSON.stringify({ ok: true, rows: [{ key: 'study.dailyGoal', value_json: '30', updated_at: 1 }] }))
          return
        }
        cb?.(id, JSON.stringify({ ok: true, rows: [] }))
      }, 0)
      return JSON.stringify({ requestId: id })
    },
  })
}

interface Row {
  states: number
  stringifyMs: number
  textBytes: number
  readMs: number
  saveMs: number
  saveWrites: number
  totalMs: number
}

const rows: Row[] = []

async function measure(n: number): Promise<Row> {
  installTransport(n)
  const bridge = new SyncNativeCostBridge()
  // 稳态：先写满 latest + 3 历史
  for (let i = 0; i < 4; i += 1) await saveSqliteFactsCheckpoint(bridge)
  bridge.saveMs = 0
  bridge.readMs = 0
  bridge.saveCount = 0

  // 单独量 JSON.stringify 的同步成本（checkpoint 对象的序列化就是主线程同步）
  const probe = synthRows(n)
  const tS = performance.now()
  const text = JSON.stringify({ format: 'momo-sqlite-checkpoint', formatVersion: 1, createdAt: 1, dataEpoch: 0, userVersion: 3, counts: { states: n, plans: 1, settings: 12 }, states: probe, plans: [], settings: [] })
  const stringifyMs = performance.now() - tS

  const t0 = performance.now()
  await saveSqliteFactsCheckpoint(bridge)
  const totalMs = performance.now() - t0

  const row: Row = {
    states: n,
    stringifyMs,
    textBytes: new TextEncoder().encode(text).length,
    readMs: bridge.readMs,
    saveMs: bridge.saveMs,
    saveWrites: bridge.saveCount,
    totalMs,
  }
  rows.push(row)
  // eslint-disable-next-line no-console
  console.log(
    `states=${n} text=${KB(row.textBytes)} JSON.stringify=${stringifyMs.toFixed(1)}ms ` +
      `save总=${totalMs.toFixed(1)}ms(其中read=${bridge.readMs.toFixed(1)} save=${bridge.saveMs.toFixed(1)}, ${bridge.saveCount}次写)`,
  )
  return row
}

describe('perf: 评分后 2s SQLite checkpoint 阻塞量化（模拟）', () => {
  it('255 / 1000 / 3000 states', async () => {
    for (const n of [255, 1000, 3000]) await measure(n)
    // eslint-disable-next-line no-console
    console.log('\n| states | 行数据 text | JSON.stringify(同步) | bridge read+save | saveSqliteFactsCheckpoint 总 |')
    // eslint-disable-next-line no-console
    console.log('|---|---|---|---|---|')
    for (const r of rows) {
      // eslint-disable-next-line no-console
      console.log(
        `| ${r.states} | ${KB(r.textBytes)} | ${r.stringifyMs.toFixed(0)}ms | read ${r.readMs.toFixed(0)}ms + save ${r.saveMs.toFixed(0)}ms (${r.saveWrites}次) | **${r.totalMs.toFixed(0)}ms** |`,
      )
    }
    setSqliteTransport(null)
  }, 600_000)
})
