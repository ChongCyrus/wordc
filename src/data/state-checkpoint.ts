/** 0.10.0/P0：学习状态检查点（states/plans/settings，不含 words，体积小、可频繁写） */
import { computeChecksum, stableStringify } from './checksum'
import { getDb } from './db'
import { withDataWriteLock } from './write-lock'
import type { DailyPlan } from './plan.types'
import type { WordState } from '../core/types'
import type { SettingRecord } from '../core'
import type { AutoBackupBridge } from './auto-backup'
import { isStudyRoute } from '../app/utils/route-path'

export const STATE_CHECKPOINT_FORMAT = 'momo-state-checkpoint'
export const STATE_CHECKPOINT_VERSION = 1
export const STATE_CHECKPOINT_LATEST = 'checkpoint-latest.state.json'
export const STATE_CHECKPOINT_KEEP = 3
export const STATE_CHECKPOINT_META_KEY = 'checkpoint.lastState'

export interface StateCheckpointCounts {
  states: number
  plans: number
  settings: number
}

export interface StateCheckpoint {
  format: typeof STATE_CHECKPOINT_FORMAT
  formatVersion: typeof STATE_CHECKPOINT_VERSION
  createdAt: number
  counts: StateCheckpointCounts
  states: WordState[]
  plans: DailyPlan[]
  settings: SettingRecord[]
  checksum?: string
}

export interface StateCheckpointStatus {
  state: 'idle' | 'saved' | 'failed' | 'restored'
  skipped?: boolean
  /** 0.10.0：states>0 但少于检查点时，仅提示可合并，不自动恢复 */
  mergeHint?: { availableStates: number; currentStates: number; createdAt: number }
  at?: number
  counts?: StateCheckpointCounts
  error?: string
  restored?: { states: number; plans: number; settings: number }
}

function checkpointBase(name: string): string {
  return name.replace(/^auto-backup-/, '').replace(/\.gz$/, '')
}

function isCheckpointName(name: string): boolean {
  return /^checkpoint-(latest|\d+)\.state\.json$/.test(checkpointBase(name))
}

function checkpointNames(bridge: AutoBackupBridge): string[] {
  return bridge.list().map((entry) => entry.name).filter(isCheckpointName)
}

function actualCheckpointName(bridge: AutoBackupBridge, base: string): string | undefined {
  return checkpointNames(bridge).find((name) => checkpointBase(name) === base)
}

/** 删除所有检查点文件（清空数据/恢复后使用） */
export async function deleteStateCheckpointFiles(bridge: AutoBackupBridge): Promise<number> {
  let deleted = 0
  for (const name of checkpointNames(bridge)) {
    if (bridge.delete(name)) deleted += 1
  }
  return deleted
}

async function writeStatus(status: StateCheckpointStatus): Promise<void> {
  await getDb().meta.put({ key: STATE_CHECKPOINT_META_KEY, value: status, updatedAt: Date.now() })
}

export async function getStateCheckpointStatus(): Promise<StateCheckpointStatus> {
  const row = await getDb().meta.get(STATE_CHECKPOINT_META_KEY)
  return (row?.value as StateCheckpointStatus | undefined) ?? { state: 'idle' }
}

/** 生成检查点（只读 DB states/plans/settings；不含 words） */
export async function buildStateCheckpoint(now = Date.now()): Promise<{ text: string; checkpoint: StateCheckpoint }> {
  const db = getDb()
  const [states, plans, settings] = await Promise.all([
    db.states.toArray(),
    db.plans.toArray(),
    db.settings.toArray(),
  ])
  const payload = {
    format: STATE_CHECKPOINT_FORMAT,
    formatVersion: STATE_CHECKPOINT_VERSION,
    createdAt: now,
    counts: { states: states.length, plans: plans.length, settings: settings.length },
    states,
    plans,
    settings,
  } satisfies Omit<StateCheckpoint, 'checksum'>
  /*
   * 2026-12-03 perf：原先这里 `stableStringify(payload)` 算 checksum 后，
   * 又 `stableStringify(checkpoint)` **再序列化一遍**（checksum 只多了一个字段），
   * 5528 states 时两次各 ~135ms，白扔 135ms 主线程时间。
   * 现在只序列化一次：checksum 按 key 字母序恒定排在最前，
   * 直接在 payloadText 前插 `"checksum":...,` 即可得到完全等价的结果（有单测锁定）。
   */
  const payloadText = stableStringify(payload)
  const checksum = await computeChecksum(payloadText)
  const text = `{"checksum":${JSON.stringify(checksum.hex)},${payloadText.slice(1)}`
  const checkpoint: StateCheckpoint = { ...payload, checksum: checksum.hex }
  return { text, checkpoint }
}

/** 保存检查点：latest 轮换，保留 3 份；返回状态（失败不抛） */
export async function saveStateCheckpoint(
  bridge: AutoBackupBridge,
  now = Date.now(),
): Promise<StateCheckpointStatus> {
  try {
    if (!bridge.isAvailable()) return { state: 'failed', error: '当前环境不支持检查点' }
    const { text, checkpoint } = await buildStateCheckpoint(now)
    const names = checkpointNames(bridge)
    const latestActual = actualCheckpointName(bridge, STATE_CHECKPOINT_LATEST)
    const oldContents: Array<{ base: string; text: string }> = []
    for (const name of names) {
      const base = checkpointBase(name)
      const textContent = bridge.read(name)
      if (textContent) oldContents.push({ base, text: textContent })
    }
    // 删除旧检查点（实际名含 auto-backup- 前缀/.gz），用实际内容重建轮换，避免命名失配
    for (const name of names) bridge.delete(name)
    const sortedOld = oldContents.filter((item) => item.base !== STATE_CHECKPOINT_LATEST).sort((a, b) => a.base.localeCompare(b.base))
    let index = STATE_CHECKPOINT_KEEP
    for (const item of sortedOld.slice(0, STATE_CHECKPOINT_KEEP - 1)) {
      const savedOld = await bridge.save(item.text, `checkpoint-${index}.state.json`)
      if (!savedOld.ok) { void savedOld; }
      index -= 1
    }
    const latestOld = oldContents.find((item) => item.base === STATE_CHECKPOINT_LATEST)
    if (latestOld?.text) await bridge.save(latestOld.text, 'checkpoint-1.state.json')
    const saved = await bridge.save(text, STATE_CHECKPOINT_LATEST)
    if (!saved.ok) {
      await writeStatus({ state: 'failed', at: now, error: saved.error ?? '保存检查点失败' })
      return { state: 'failed', at: now, error: saved.error ?? '保存检查点失败' }
    }
    const savedLatest = actualCheckpointName(bridge, STATE_CHECKPOINT_LATEST) ?? STATE_CHECKPOINT_LATEST
    const keepNames = new Set([savedLatest, ...Array.from({ length: STATE_CHECKPOINT_KEEP }, (_, i) => actualCheckpointName(bridge, `checkpoint-${i + 1}.state.json`)).filter(Boolean)])
    for (const name of checkpointNames(bridge)) if (!keepNames.has(name)) bridge.delete(name)
    void latestActual
    const status: StateCheckpointStatus = { state: 'saved', at: now, counts: checkpoint.counts }
    await writeStatus(status)
    return status
  } catch (error) {
    const status: StateCheckpointStatus = {
      state: 'failed',
      at: now,
      error: error instanceof Error ? error.message : String(error),
    }
    await writeStatus(status).catch(() => undefined)
    return status
  }
}

// ---- 2s debounce + flush（评分成功后调用；失败不阻塞） ----
let checkpointTimer: ReturnType<typeof setTimeout> | null = null
let checkpointBridge: AutoBackupBridge | null = null

/**
 * 2026-12-03 perf：SQLite 写源下，IDB 检查点可以「降频」，但不能停写。
 *
 * 动机：`restoreStateCheckpointIfEmptyInner` 在 `getLearningWriteSource() === 'sqlite'` 时
 * 直接 `skipped`（「SQLite 写源已启用：旧 IDB 检查点恢复已禁用」），
 * 而每次评分后仍会跑全量写入：全表读 + 序列化 + SHA-256，
 * 外加**同步** JS bridge 把 4 份检查点读出/删除/重写
 * （实测 3000 states ≈ 731ms、5528 states ≈ 1616ms，写盘占 ~77%）。
 *
 * ⚠️ 为什么不能直接停写：`readonly` 状态（SQLite 桥不可用 / schema 校验失败 / 用户进只读）
 * 下，恢复逻辑**会**读这些 IDB 检查点。停写会让只读态拿到过期数据 → 数据安全降级。
 *
 * 折中（本实现）：SQLite 写源下把写入**降频到 MIN_INTERVAL_MS**（默认 5 分钟），
 * 既把评分热路径上的重复全量写几乎清零，又保证只读态最多丢 5 分钟进度
 * （且 SQLite checkpoint + 自动备份仍在，检点是第三道防线）。
 * 非 sqlite 写源（idb）保持原行为，每次照常写。
 */
const IDB_CHECKPOINT_SQLITE_MIN_INTERVAL_MS = 5 * 60_000
let lastIdbCheckpointAt = 0

/** 本轮是否应当真正写盘（SQLite 写源下降频；其它写源恒 true） */
export async function shouldRunIdbCheckpoint(now = Date.now()): Promise<boolean> {
  try {
    const { getLearningWriteSource } = await import('./learning-write-source')
    if (getLearningWriteSource() !== 'sqlite') return true
    if (now - lastIdbCheckpointAt < IDB_CHECKPOINT_SQLITE_MIN_INTERVAL_MS) return false
    lastIdbCheckpointAt = now
    return true
  } catch {
    // 读不到写源时保守放行（宁可多写一次，不可漏保护）
    return true
  }
}

/** 测试用：重置降频计时 */
export function __resetIdbCheckpointThrottleForTest(): void {
  lastIdbCheckpointAt = 0
}

export function scheduleStateCheckpoint(bridge: AutoBackupBridge, delayMs = 8000): void {
  // 学习页内不频繁做全量检查点；等离开/空闲后再写，避免与三键抢主线程。
  // 2026-12-03 修复：原判断用 pathname === '/study'，在 HashRouter（#/study）下恒假 → 保护失效。
  if (typeof window !== 'undefined' && isStudyRoute()) delayMs = Math.max(delayMs, 30000)
  checkpointBridge = bridge
  if (checkpointTimer) clearTimeout(checkpointTimer)
  checkpointTimer = setTimeout(() => {
    checkpointTimer = null
    const target = checkpointBridge
    if (!target) return
    void (async () => {
      if (!(await shouldRunIdbCheckpoint())) return
      await saveStateCheckpoint(target).catch(() => undefined)
    })()
  }, Math.max(0, delayMs))
}

/** 页面隐藏/退出立即 flush */
/**
 * 页面隐藏/退出立即 flush。
 * @param opts.force 用户主动操作（如「我的 → 立即保存进度」）时绕过降频，
 *   否则用户点了保存却因 5 分钟窗口被跳过，UI 会显示旧状态。
 */
export async function flushStateCheckpoint(
  bridge?: AutoBackupBridge,
  opts: { force?: boolean } = {},
): Promise<void> {
  if (checkpointTimer) {
    clearTimeout(checkpointTimer)
    checkpointTimer = null
  }
  const target = bridge ?? checkpointBridge
  if (!target) return
  if (!opts.force && !(await shouldRunIdbCheckpoint())) return
  if (opts.force) lastIdbCheckpointAt = Date.now()
  await saveStateCheckpoint(target).catch(() => undefined)
}

function parseCheckpoint(text: string): StateCheckpoint {
  const parsed = JSON.parse(text) as StateCheckpoint
  if (!parsed || parsed.format !== STATE_CHECKPOINT_FORMAT) throw new Error('不是状态检查点')
  if (parsed.formatVersion !== STATE_CHECKPOINT_VERSION) throw new Error('检查点版本不支持')
  if (!Array.isArray(parsed.states) || !Array.isArray(parsed.plans) || !Array.isArray(parsed.settings)) {
    throw new Error('检查点结构不完整')
  }
  return parsed
}

/** 启动自动恢复：仅当 states=0 且 latest 检查点有效时合并 states/plans/settings（不写 words） */
export function restoreStateCheckpointIfEmpty(
  bridge: AutoBackupBridge,
): Promise<StateCheckpointStatus & { skipped?: boolean }> {
  return withDataWriteLock(() => restoreStateCheckpointIfEmptyInner(bridge))
}

async function restoreStateCheckpointIfEmptyInner(
  bridge: AutoBackupBridge,
): Promise<StateCheckpointStatus & { skipped?: boolean }> {
  try {
    if (!bridge.isAvailable()) return { state: 'idle', skipped: true }
    const { getLearningWriteSource } = await import('./learning-write-source')
    if (getLearningWriteSource() === 'sqlite') {
      const status: StateCheckpointStatus = { state: 'idle', skipped: true, error: 'SQLite 写源已启用：旧 IDB 检查点恢复已禁用，请使用 SQLite checkpoint' }
      await writeStatus(status)
      return status
    }
    const db = getDb()
    const clearedAtRow = await db.meta.get('data.clearedAt')
    const clearedAt = Number((clearedAtRow?.value as { at?: number } | undefined)?.at ?? clearedAtRow?.value ?? 0)
    const currentStates = await db.states.count()
    const candidates = [STATE_CHECKPOINT_LATEST, ...Array.from({ length: STATE_CHECKPOINT_KEEP }, (_, i) => `checkpoint-${i + 1}.state.json`)]
    let checkpoint: StateCheckpoint | null = null
    let error: string | undefined
    for (const name of candidates) {
      const text = bridge.read(name)
      if (!text) continue
      try {
        const parsed = JSON.parse(text) as StateCheckpoint
        if (parsed.format !== STATE_CHECKPOINT_FORMAT || parsed.formatVersion !== STATE_CHECKPOINT_VERSION) continue
        if (parsed.counts?.states > 0 && Array.isArray(parsed.states)) {
          checkpoint = parseCheckpoint(text)
          break
        }
      } catch (err) {
        error = err instanceof Error ? err.message : String(err)
      }
    }
    if (!checkpoint) {
      const status: StateCheckpointStatus = { state: 'idle', skipped: true, ...(error ? { error } : {}) }
      return status
    }
    if (clearedAt > 0 && checkpoint.createdAt < clearedAt) {
      // 清空数据后：旧检查点必须删除，绝不能复活
      await deleteStateCheckpointFiles(bridge)
      const status: StateCheckpointStatus = { state: 'idle', skipped: true, error: '检查点早于清空时间，已忽略' }
      await writeStatus(status)
      return status
    }
    if (currentStates > 0) {
      const available = checkpoint.counts?.states ?? checkpoint.states.length
      const status: StateCheckpointStatus = {
        state: 'idle',
        skipped: true,
        ...(available > currentStates
          ? { mergeHint: { availableStates: available, currentStates, createdAt: checkpoint.createdAt } }
          : {}),
      }
      return status
    }
    // 0.10.0：words 可能也被 IndexedDB 回收；先补内置词表再合并 states/plans
    if ((await db.words.count()) === 0) {
      const { ensureBuiltinDecks } = await import('./builtin')
      await ensureBuiltinDecks().catch(() => undefined)
    }
    if (checkpoint.checksum) {
      const checksum = await computeChecksum(
        stableStringify({
          format: checkpoint.format,
          formatVersion: checkpoint.formatVersion,
          createdAt: checkpoint.createdAt,
          counts: checkpoint.counts,
          states: checkpoint.states,
          plans: checkpoint.plans,
          settings: checkpoint.settings,
        }),
      )
      if (checksum.hex !== checkpoint.checksum) {
        const status: StateCheckpointStatus = { state: 'failed', error: '检查点 checksum 不匹配' }
        await writeStatus(status)
        return status
      }
    }
    await db.transaction('rw', db.states, db.plans, db.settings, db.meta, async () => {
      if (checkpoint.states.length > 0) await db.states.bulkPut(checkpoint.states)
      if (checkpoint.plans.length > 0) await db.plans.bulkPut(checkpoint.plans)
      for (const setting of checkpoint.settings) {
        const existing = await db.settings.get(setting.key)
        if (!existing) await db.settings.put(setting)
      }
    })
    const status: StateCheckpointStatus = {
      state: 'restored',
      at: Date.now(),
      counts: checkpoint.counts,
      restored: {
        states: checkpoint.states.length,
        plans: checkpoint.plans.length,
        settings: checkpoint.settings.length,
      },
    }
    await writeStatus(status)
    return status
  } catch (error) {
    const status: StateCheckpointStatus = {
      state: 'failed',
      error: error instanceof Error ? error.message : String(error),
    }
    await writeStatus(status).catch(() => undefined)
    return status
  }
}



