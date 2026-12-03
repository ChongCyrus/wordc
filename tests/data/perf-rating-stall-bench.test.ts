/**
 * perf-probe（2026-12-03）：评分后卡顿量化基准（模拟，但用真实模块 + 真实数据形状）。
 *
 * 关键：本机 Node 与 WebView 跑在**同一颗 arm64 CPU** 上，所以纯 JS 侧耗时
 * （stableStringify / UTF-8 编码 / base64）的量级是可比的；Java 侧（gzip/fsync）是模拟。
 *
 * 数据来源：真机导出备份 `下载/daily-0.18.5-2026-11-27-pre-0.18.6.backup.json`
 * 里的 255 条真实 states（平均 946B/条），按唯一 wordId 复制放大到目标档位。
 *
 * 运行：npx vitest run tests/data/perf-rating-stall-bench.test.ts
 */
import './test-utils'
// @ts-expect-error 项目未装 @types/node（仅测试用）
import { readFileSync } from 'node:fs'
// @ts-expect-error 项目未装 @types/node（仅测试用）
import { gzipSync, gunzipSync } from 'node:zlib'
import { describe, it } from 'vitest'
import {
  buildInitialState,
  createDeck,
  getDb,
  resetDatabase,
  saveStateCheckpoint,
  type AutoBackupBridge,
  type AutoBackupEntry,
} from '../../src/data'
import { buildStateCheckpoint } from '../../src/data/state-checkpoint'
import { stableStringify, computeChecksum } from '../../src/data/checksum'

const REAL_BACKUP = '下载/daily-0.18.5-2026-11-27-pre-0.18.6.backup.json'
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

let REAL_STATES: Array<Record<string, unknown>> = []
let REAL_PLANS: unknown[] = []
let REAL_SETTINGS: unknown[] = []
try {
  const raw = JSON.parse(readFileSync(REAL_BACKUP, 'utf8')) as {
    data: { states: Array<Record<string, unknown>>; plans: unknown[]; settings: unknown[] }
  }
  REAL_STATES = raw.data.states
  REAL_PLANS = raw.data.plans
  REAL_SETTINGS = raw.data.settings
} catch {
  // 没有真机备份时退回最小形状（仍能跑，但字节数会偏小）
}

/** 按真实形状放大到 n 条（wordId 唯一，其余字段/统计对象结构保持真机形态） */
function synthStates(n: number): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = []
  for (let i = 0; i < n; i += 1) {
    // 深拷贝真实样本，只换主键与时间，保持 meaningStats/coreSenseStats/partStats 的真实规模
    const base = REAL_STATES.length ? REAL_STATES[i % REAL_STATES.length]! : { wordId: `w${i}` }
    out.push({ ...structuredClone(base), wordId: `w${i}` })
  }
  return out
}

/** 模拟 Android 同步 JSBridge 的计算量：TextEncoder→base64→(原生)decode→gzip→fsync→逐字节回读 */
function androidSaveCost(text: string): number {
  const bytes = new TextEncoder().encode(text)
  const base64 = NodeBuffer.from(bytes).toString('base64')
  const decoded = NodeBuffer.from(base64, 'base64')
  const gz = gzipSync(decoded)
  const written = NodeBuffer.from(gz)
  let bad = 0
  for (let i = 0; i < written.length; i += 1) if (written[i] !== gz[i]) bad += 1
  if (bad !== 0) throw new Error('readback mismatch')
  return gz.length
}

class SyncNativeCostBridge implements AutoBackupBridge {
  files = new Map<string, NodeBufferLike>()
  seq = 0
  saveMs = 0
  saveCount = 0
  isAvailable() {
    return true
  }
  save(text: string, name: string) {
    const t0 = performance.now()
    const gzBytes = androidSaveCost(text)
    this.files.set(name, gzipSync(NodeBuffer.from(text, 'utf8')))
    this.seq += 1
    this.saveMs += performance.now() - t0
    this.saveCount += 1
    return { ok: true, mode: 'native' as const, name, path: `/p/${name}`, size: gzBytes }
  }
  list(): AutoBackupEntry[] {
    return [...this.files.entries()].map(([name, gz]) => ({
      name,
      size: gz.length,
      mtime: ++this.seq,
      path: `/p/${name}`,
    }))
  }
  read(name: string) {
    const gz = this.files.get(name)
    return gz ? gunzipSync(gz).toString('utf8') : null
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

interface Row {
  states: number
  dictBytesPerState: number
  textBytes: number
  ssOnceMs: number
  ssTwiceMs: number
  sha256Ms: number
  buildTotalMs: number
  saveSteadyMs: number
  saveWrites: number
  gzBytes: number
  totalMs: number
}

const rows: Row[] = []

async function seedStates(count: number): Promise<void> {
  const deck = await createDeck({ name: `perf-${count}`, words: [{ headword: 'alpha', meanings: [{ cn: '甲' }] }] })
  const db = getDb()
  const states = synthStates(count)
  await db.transaction('rw', db.states, async () => {
    const batch: unknown[] = []
    for (let i = 0; i < states.length; i += 1) {
      batch.push({ ...buildInitialState({ id: states[i]!.wordId as string, deckId: deck.id } as never, Date.now()), ...states[i] })
      if (batch.length === 500) {
        await db.states.bulkPut(batch as never[])
        batch.length = 0
      }
    }
    if (batch.length) await db.states.bulkPut(batch as never[])
  })
}

async function measure(count: number): Promise<Row> {
  await resetDatabase()
  await seedStates(count)

  const db = getDb()
  const states = await db.states.toArray()
  const plans = REAL_PLANS
  const settings = REAL_SETTINGS

  // ---- 拆解：payload → ss once → ss twice → sha256 ----
  const payload = {
    format: 'momo-state-checkpoint',
    formatVersion: 1,
    createdAt: Date.now(),
    counts: { states: states.length, plans: plans.length, settings: settings.length },
    states,
    plans,
    settings,
  }
  const tA = performance.now()
  const once = stableStringify(payload)
  const tB = performance.now()
  const checkpoint = { ...payload, checksum: 'a'.repeat(64) }
  const twice = stableStringify(checkpoint)
  const tC = performance.now()
  await computeChecksum(once)
  const tD = performance.now()

  // ---- 真实模块 buildStateCheckpoint 总耗时 ----
  const tE = performance.now()
  const built = await buildStateCheckpoint(Date.now())
  const buildTotalMs = performance.now() - tE
  const textBytes = new TextEncoder().encode(built.text).length

  // ---- 真实模块 saveStateCheckpoint（先跑到稳态：latest + 3 历史） ----
  const bridge = new SyncNativeCostBridge()
  for (let i = 0; i < 4; i += 1) await saveStateCheckpoint(bridge)
  bridge.saveMs = 0
  bridge.saveCount = 0
  const tF = performance.now()
  await saveStateCheckpoint(bridge)
  const saveSteadyMs = performance.now() - tF
  const gzBytes = bridge.files.get('checkpoint-latest.state.json')?.length ?? 0

  const row: Row = {
    states: states.length,
    dictBytesPerState: Math.round(textBytes / Math.max(1, states.length)),
    textBytes,
    ssOnceMs: tB - tA,
    ssTwiceMs: tC - tB,
    sha256Ms: tD - tC,
    buildTotalMs,
    saveSteadyMs,
    saveWrites: bridge.saveCount,
    gzBytes,
    totalMs: buildTotalMs + saveSteadyMs,
  }
  rows.push(row)
  // eslint-disable-next-line no-console
  console.log(
    `states=${row.states} text=${KB(row.textBytes)} (${row.dictBytesPerState}B/state) ` +
      `ss1=${row.ssOnceMs.toFixed(1)} ss2=${row.ssTwiceMs.toFixed(1)} sha256=${row.sha256Ms.toFixed(1)} ` +
      `build总=${row.buildTotalMs.toFixed(1)} save稳态(${row.saveWrites}写,${KB(row.gzBytes)}gz)=${row.saveSteadyMs.toFixed(1)} ` +
      `→ 单次阻塞≈${row.totalMs.toFixed(0)}ms`,
  )
  void twice
  return row
}

describe('perf: 评分后 checkpoint 阻塞量化（真实模块 + 真机数据形状）', () => {
  it('真实体量 255 / 1000 / 3000 / 5528 states', async () => {
    // eslint-disable-next-line no-console
    console.log(
      `真实数据源：${REAL_BACKUP} → ${REAL_STATES.length} states / ${REAL_PLANS.length} plans / ${REAL_SETTINGS.length} settings`,
    )
    for (const n of [255, 1000, 3000, 5528]) await measure(n)
    // eslint-disable-next-line no-console
    console.log('\n| states | checkpoint text | ss×1 | ss×2 | sha256 | build总 | save稳态 | 单次阻塞合计 |')
    // eslint-disable-next-line no-console
    console.log('|---|---|---|---|---|---|---|---|')
    for (const r of rows) {
      // eslint-disable-next-line no-console
      console.log(
        `| ${r.states} | ${KB(r.textBytes)} | ${r.ssOnceMs.toFixed(0)}ms | ${r.ssTwiceMs.toFixed(0)}ms | ${r.sha256Ms.toFixed(0)}ms | ${r.buildTotalMs.toFixed(0)}ms | ${r.saveSteadyMs.toFixed(0)}ms | **${r.totalMs.toFixed(0)}ms** |`,
      )
    }
  }, 900_000)
})
