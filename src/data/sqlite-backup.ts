/** 0.11.0 M5：SQLite facts 备份/清单/manifest（native VACUUM INTO 由 native 实现） */
import { getDataEpoch } from './data-epoch'
import { withDataWriteLock } from './write-lock'
import { sqliteCall, sqliteHealth, sqliteIntegrity } from './native-sqlite'
import { getDb } from './db'
import { extractSqliteCounts, SQLITE_SCHEMA_VERSION } from './sqlite-store'
import type { AutoBackupBridge, AutoBackupEntry } from './auto-backup'

export const SQLITE_BACKUP_PREFIX = 'sqlite-backup-'
export const SQLITE_SAFETY_PREFIX = 'sqlite-safety-'
export const SQLITE_AUTO_BACKUP_PREFIX = 'sqlite-auto-backup-'
export const SQLITE_BACKUP_MANIFEST = 'sqlite-backup-manifest.json'

export interface SqliteBackupManifest {
  format: 'momo-sqlite-backup-manifest'
  formatVersion: 1
  name: string
  path?: string
  bytes: number
  checksum?: string
  createdAt: number
  userVersion: number
  dataEpoch: number
  counts: { states: number; plans: number; settings: number; reviewLogs: number }
  integrityOk: boolean
}

export interface CreateSqliteBackupResult {
  ok: boolean
  manifest?: SqliteBackupManifest
  error?: string
}

/** 内部安全快照：独立前缀，不进用户恢复候选；成功路径应清理 */
export async function createSafetySnapshot(): Promise<CreateSqliteBackupResult> {
  return createSqliteFactsBackup(`${SQLITE_SAFETY_PREFIX}${new Date().toISOString().replace(/[:.]/g, '-')}.db`)
}

/** 清理内部安全快照文件+manifest */
export async function deleteSafetySnapshot(manifest: SqliteBackupManifest | null | undefined): Promise<void> {
  if (!manifest?.name) return
  await deleteSqliteBackupFile(manifest.name).catch(() => undefined)
  await deleteSqliteBackupManifest(manifest.name).catch(() => undefined)
}

/** 统一可恢复判据：states>0 + integrity + bytes>0 */
export function isRestorableBackup(manifest: SqliteBackupManifest | null | undefined): boolean {
  return Boolean(manifest && manifest.integrityOk === true && Number(manifest.bytes ?? 0) > 0 && Number(manifest.counts?.states ?? 0) > 0)
}

/**
 * 0.16 中危（审计B）：用户可见/可恢复的 SQLite 备份 = 手动备份或自动备份。
 * `sqlite-safety-*` 是恢复/导入/清空前拍的内部快照，**不得**出现在恢复候选里
 * （否则用户会把内部快照当备份恢复，且它们会挤占自动备份配额）。
 */
export function isUserVisibleSqliteBackup(name: string): boolean {
  return (name.startsWith(SQLITE_BACKUP_PREFIX) || name.startsWith(SQLITE_AUTO_BACKUP_PREFIX)) && !name.startsWith(SQLITE_SAFETY_PREFIX)
}

/** 备份：先写 .partial 名 → native 返回 → integrity/bytes 校验 → 返回 manifest；失败不登记 */
export async function createSqliteFactsBackup(name?: string): Promise<CreateSqliteBackupResult> {
  const now = Date.now()
  const safeName = (name ?? `${SQLITE_BACKUP_PREFIX}${new Date(now).toISOString().replace(/[:.]/g, '-')}.db`).replace(/[^A-Za-z0-9._-]/g, '-')
  const writeDiag = async (value: unknown) => {
    try { const db = await import('./db'); await db.getDb().meta.put({ key: 'sqliteBackup.createDiag', value: { at: Date.now(), ...((value as object) ?? {}) }, updatedAt: Date.now() }) } catch { /* ignore */ }
  }
  const removeBroken = async (target: string) => {
    await sqliteCall({ method: 'deleteBackup' as never, payload: { name: target }, timeoutMs: 30_000 }).catch(() => undefined)
  }
  try {
    const health = await sqliteHealth(30_000)
    if (Number(health.userVersion ?? 0) !== SQLITE_SCHEMA_VERSION) return { ok: false, error: `schema 不是 v${SQLITE_SCHEMA_VERSION}` }
    if (health.readOnly === true) return { ok: false, error: 'SQLite 只读恢复模式，拒绝备份' }
    const healthCounts = extractSqliteCounts(health as never) ?? { states: 0, plans: 0, settings: 0, reviewLogs: 0 }
    let mismatch: string | undefined
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const response = await sqliteCall({ method: 'backup', payload: { name: safeName, expectIntegrity: true }, timeoutMs: 60_000 })
      const result = response as unknown as { name?: string; path?: string; bytes?: number; checksum?: string; at?: number; createdAt?: number; integrityOk?: boolean; counts?: Record<string, unknown> } | undefined
      const actualName = result?.name ?? safeName
      const bytes = Number(result?.bytes ?? 0)
      if (bytes <= 0) { await removeBroken(actualName); return { ok: false, error: 'SQLite 备份 0KB，已拒绝登记' } }
      const integrity = result?.integrityOk === true ? { integrityOk: true } : await sqliteIntegrity(30_000)
      if (integrity.integrityOk === false) { await removeBroken(actualName); return { ok: false, error: 'SQLite 备份 integrity 校验失败' } }
      const nativeRaw = result?.counts
      const nativeCounts = nativeRaw ? {
        states: Number(nativeRaw.states ?? nativeRaw.state ?? 0),
        plans: Number(nativeRaw.plans ?? nativeRaw.plan ?? 0),
        settings: Number(nativeRaw.settings ?? nativeRaw.setting ?? 0),
        reviewLogs: Number(nativeRaw.reviewLogs ?? nativeRaw.review_logs ?? 0),
      } : null
      if (nativeCounts) {
        const differs = nativeCounts.states !== healthCounts.states || nativeCounts.plans !== healthCounts.plans || nativeCounts.settings !== healthCounts.settings || nativeCounts.reviewLogs !== healthCounts.reviewLogs
        if (differs) {
          mismatch = `native 备份 counts 与 live counts 不一致（native ${JSON.stringify(nativeCounts)} vs live ${JSON.stringify(healthCounts)}）`
          await writeDiag({ ok: false, attempt, mismatch, actualName, nativeCounts, healthCounts })
          await removeBroken(actualName)
          continue
        }
      } else {
        await writeDiag({ ok: true, warning: 'native backup 未返回 counts，回退 health counts', attempt, actualName, healthCounts })
      }
      const manifest: SqliteBackupManifest = {
        format: 'momo-sqlite-backup-manifest',
        formatVersion: 1,
        name: actualName,
        ...(result?.path ? { path: result.path } : {}),
        bytes,
        ...(result?.checksum ? { checksum: result.checksum } : {}),
        createdAt: Number(result?.createdAt ?? now),
        userVersion: Number(health.userVersion ?? 0),
        dataEpoch: await getDataEpoch(),
        counts: nativeCounts ?? healthCounts,
        integrityOk: true,
      }
      await saveSqliteBackupManifest(manifest)
      return { ok: true, manifest }
    }
    await writeDiag({ ok: false, finalMismatch: mismatch ?? 'counts 不一致' })
    return { ok: false, error: `${mismatch ?? 'SQLite 备份 counts 与 live counts 不一致'}，已删除不一致备份，拒绝登记` }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

/** M5：native sqlite-backups 目录 + manifest 的异步有效列表（UI 用） */
export async function listValidSqliteBackupFiles(): Promise<Array<SqliteBackupFileEntry & { valid: boolean; reason?: string; manifest?: SqliteBackupManifest }>> {
  const files = await listSqliteBackupFiles()
  const out: Array<SqliteBackupFileEntry & { valid: boolean; reason?: string; manifest?: SqliteBackupManifest }> = []
  for (const file of files) {
    // 内部 safety 快照/自动备份不进用户恢复候选；自动备份仅用于 prune/诊断
    if (file.name.startsWith(SQLITE_SAFETY_PREFIX) || !file.name.startsWith(SQLITE_BACKUP_PREFIX)) continue
    if (file.size <= 0) {
      out.push({ ...file, valid: false, reason: '0KB' })
      continue
    }
    const manifest = await getSqliteBackupManifest(file.name)
    if (!manifest) {
      out.push({ ...file, valid: false, reason: '缺少 manifest' })
      continue
    }
    if (manifest.integrityOk !== true) {
      out.push({ ...file, valid: false, reason: 'manifest integrity 未通过', manifest })
      continue
    }
    if (manifest.bytes <= 0 || manifest.bytes !== file.size) {
      out.push({ ...file, valid: false, reason: '大小与 manifest 不一致', manifest })
      continue
    }
    if (!isRestorableBackup(manifest)) { out.push({ ...file, valid: false, reason: '空库备份（states=0）', manifest }); continue }
    out.push({ ...file, valid: true, manifest })
  }
  return out
}

/** 旧同步 API（仅测试/兼容 auto bridge 目录；UI 应使用 listValidSqliteBackupFiles） */
export function listValidSqliteBackups(bridge: AutoBackupBridge): Array<AutoBackupEntry & { valid: boolean; reason?: string }> {
  const entries = bridge.list().filter((entry) => entry.name.startsWith(SQLITE_BACKUP_PREFIX) && !entry.name.endsWith('.partial'))
  return entries.map((entry) => {
    if (entry.size <= 0) return { ...entry, valid: false, reason: '0KB' }
    return { ...entry, valid: true }
  })
}

/** 恢复前校验 manifest 与当前 SQLite counts 是否可恢复；只读/不一致拒绝 */
export async function preflightSqliteRestore(manifest: SqliteBackupManifest, opts: { allowEmpty?: boolean } = {}): Promise<{ ok: boolean; error?: string }> {
  if (manifest.integrityOk !== true) return { ok: false, error: '备份 integrity 未通过' }
  if (manifest.userVersion != null && Number(manifest.userVersion) !== SQLITE_SCHEMA_VERSION) {
    return { ok: false, error: `备份 schema v${manifest.userVersion} 与当前 v${SQLITE_SCHEMA_VERSION} 不兼容` }
  }
  if (opts.allowEmpty !== true && Number(manifest.counts?.states ?? 0) === 0) return { ok: false, error: '该备份 states=0（空库备份，可能是清空后/启动时产生），不是有效进度备份，已拒绝恢复' }
  if (!manifest.bytes || manifest.bytes <= 0) return { ok: false, error: '备份 0KB' }
  const health = await sqliteHealth(30_000)
  if (health.readOnly === true) return { ok: false, error: 'SQLite 只读恢复模式，拒绝恢复' }
  if (Number(health.userVersion ?? 0) !== SQLITE_SCHEMA_VERSION) return { ok: false, error: 'schema 版本不一致' }
  return { ok: true }
}

/** 读取当前 SQLite facts manifest（用于自动备份/诊断） */
export async function getSqliteFactsManifest(): Promise<SqliteBackupManifest | null> {
  try {
    const health = await sqliteHealth(30_000)
    const counts = extractSqliteCounts(health as never)
    if (!counts) return null
    return {
      format: 'momo-sqlite-backup-manifest',
      formatVersion: 1,
      name: 'current',
      bytes: Number(health.sizeBytes ?? 0),
      createdAt: Date.now(),
      userVersion: Number(health.userVersion ?? 0),
      dataEpoch: await getDataEpoch(),
      counts,
      integrityOk: health.integrityOk !== false,
    }
  } catch {
    return null
  }
}

import { sqliteCall as callBackupBridge } from './native-sqlite'
import { sqliteHealth as healthForRestore, sqliteIntegrity as integrityForRestore } from './native-sqlite'

async function writeRestoreDiag(patch: Record<string, unknown>): Promise<void> {
  try {
    const { getDb } = await import('./db')
    await getDb().meta.put({ key: 'restore.diag', value: { at: Date.now(), ...patch }, updatedAt: Date.now() })
  } catch { /* ignore */ }
}

export interface RestoreSqliteBackupResult {
  /** 整条恢复链（换库 + cache 重建 + 写源修复）是否全部成功 */
  ok: boolean
  /**
   * 0.16 P0（审计B）：`restoreDb` 是否已成功把当前库替换成备份库。
   *
   * 与 `ok` 分开的理由：`restoreDb` 是**不可逆的整库替换**，一旦成功，SQLite 里已经是备份数据；
   * 后面 cache 重建/写源修复即使失败，也不能再把这个结果当成“恢复失败”——
   * 否则调用方会（a）把内容 kv 误标 stale、（b）把写源置回 idb 造成双源分叉、（c）让用户重试。
   * 调用方判断“数据是否已回到备份”必须用本字段，而不是 `ok`。
   * 只要进过 restoreDb，本字段一定是布尔值（替换成功 true / 失败或回滚 false）。
   */
  restoredDb?: boolean
  counts?: { states: number; plans: number; settings: number; reviewLogs: number }
  beforeCounts?: { states: number; plans: number; settings: number; reviewLogs: number }
  error?: string
  /** ok=false 但 restoredDb=true 时：库已替换，仅 cache 重建/写源修复失败的原因 */
  repairError?: string
}

export interface RestoreSqliteBackupOptions {
  preBackup?: () => Promise<void | { ok: boolean; error?: string }>
  skipWriteLock?: boolean
  /** 只跳过「以 SQLite 为准重建 IDB cache」；写源修复/stale 清除仍按 restoredDb 独立执行 */
  skipCacheRebuild?: boolean
  /**
   * @deprecated 语义过大（会连写源修复、stale 清除一起跳过，审计B 中危项）。
   * 保留为 `skipCacheRebuild` 的兼容别名：只跳 cache 重建。
   */
  skipPostRestoreCacheRebuild?: boolean
  allowEmptySafety?: boolean
  allowEmptyCurrent?: boolean
}

/** M5：恢复 SQLite facts 备份（native restoreDb 由 arch 实现） */
export async function restoreSqliteFactsBackup(
  input: { manifest?: SqliteBackupManifest; path?: string },
  opts: RestoreSqliteBackupOptions = {},
): Promise<RestoreSqliteBackupResult> {
  // 0.19：v15 内容迁移已删除，不再有「内容迁移进行中」需要等待（原 quiescent 前置已移除）
  if (opts.skipWriteLock) return restoreSqliteFactsBackupInner(input, opts)
  return withDataWriteLock(() => restoreSqliteFactsBackupInner(input, opts))
}

async function restoreSqliteFactsBackupInner(
  input: { manifest?: SqliteBackupManifest; path?: string },
  opts: RestoreSqliteBackupOptions = {},
): Promise<RestoreSqliteBackupResult> {
  if (!opts.preBackup) return { ok: false, error: '恢复前必须完成预备份' }
  const backup = await opts.preBackup()
  if (backup && backup.ok === false) return { ok: false, error: `预备份失败：${backup.error ?? '未知'}` }
  if (input.manifest) {
    const pre = await preflightSqliteRestore(input.manifest, { allowEmpty: opts.allowEmptySafety === true })
    if (!pre.ok) { await writeRestoreDiag({ targetManifestCounts: input.manifest.counts, error: pre.error }); return { ok: false, error: pre.error } }
  }
  const beforeHealth = await healthForRestore(10_000)
  const beforeCounts = extractSqliteCounts(beforeHealth as never) ?? undefined
  const path = input.path ?? input.manifest?.path
  if (!path) return { ok: false, error: '缺少备份路径', ...(beforeCounts ? { beforeCounts } : {}) }
  // P1-1/P0-2：restoreDb 是整库替换；安全快照失败必须拒绝 restore，否则失败时无法回滚。
  let safety: Awaited<ReturnType<typeof createSqliteFactsBackup>> | null = null
  try { safety = await createSafetySnapshot() } catch { safety = null }
  if (!safety?.ok || !safety.manifest?.path) {
    await writeRestoreDiag({ safetyCounts: safety?.manifest?.counts, preBackupMode: 'ok', error: '无法创建恢复前安全快照，已拒绝恢复' })
    return { ok: false, error: '无法创建恢复前安全快照，已拒绝恢复', ...(beforeCounts ? { beforeCounts } : {}) }
  }
  // 清空后首次恢复：当前库本来就是空的，空 safety 是正确回滚点（回滚=回到清空态），应允许；
  // 只有“当前库非空却建出空快照”才视为异常并拒绝。
  const currentIsEmpty = Number(beforeCounts?.states ?? -1) === 0
  if (opts.allowEmptySafety !== true && !currentIsEmpty && Number(safety.manifest.counts?.states ?? 0) === 0) {
    // 拒绝恢复时必须删除刚创建的空安全快照，否则它会被 UI 当成“最新有效备份”，
    // 挤掉/掩盖真正的有效备份。
    await deleteSqliteBackupFile(safety.manifest.name).catch(() => undefined)
    await deleteSqliteBackupManifest(safety.manifest.name).catch(() => undefined)
    await writeRestoreDiag({ safetyCounts: safety.manifest.counts, preBackupMode: 'ok', error: '当前 SQLite 为空，无法创建恢复前安全快照（回滚会回到空库），已拒绝恢复' })
    return { ok: false, error: '当前 SQLite 为空，无法创建恢复前安全快照（回滚会回到空库），已拒绝恢复', ...(beforeCounts ? { beforeCounts } : {}) }
  }
  const rollbackRestoredDb = async (): Promise<boolean> => {
    const safetyPath = safety?.ok ? safety.manifest?.path : undefined
    if (!safetyPath) return false
    try {
      const rolled = await callBackupBridge({ method: 'restoreDb' as never, payload: { path: safetyPath }, timeoutMs: 120_000 })
      return rolled.ok !== false
    } catch { return false }
  }
  let restoreAttempted = false
  // 0.16 P0（审计B）：「库已替换且校验通过」与「恢复链整体成功」分开记。
  // 一旦为 true，后面 cache 重建/写源修复失败也不能再当成“恢复失败”（库已经是备份数据）。
  let restoredDb = false
  // 回滚失败时 safety 快照是恢复前唯一的数据副本，绝不能清理掉。
  let keepSafetyForManualRecovery = false
  const skipCacheRebuild = opts.skipCacheRebuild === true || opts.skipPostRestoreCacheRebuild === true
  try {
    restoreAttempted = true
    const response = await callBackupBridge({
      method: 'restoreDb' as never,
      payload: { path },
      timeoutMs: 120_000,
    })
    if (response.ok === false) {
      const rolled = await rollbackRestoredDb()
      keepSafetyForManualRecovery = !rolled
      return { ok: false, restoredDb: false, error: `native restoreDb 失败${rolled ? '（已回滚）' : '；回滚失败，请立即从备份恢复'}`, ...(beforeCounts ? { beforeCounts } : {}) }
    }
    const health = await healthForRestore(10_000)
    const counts = extractSqliteCounts(health as never)
    if (Number(health.userVersion ?? 0) !== SQLITE_SCHEMA_VERSION) {
      const rolled = await rollbackRestoredDb()
      keepSafetyForManualRecovery = !rolled
      return { ok: false, restoredDb: false, error: `恢复后 schema 版本不一致${rolled ? '，已回滚' : '；回滚失败，请立即从备份恢复'}`, ...(beforeCounts ? { beforeCounts } : {}) }
    }
    const integrity = await integrityForRestore(30_000)
    if (integrity.integrityOk === false) {
      const rolled = await rollbackRestoredDb()
      keepSafetyForManualRecovery = !rolled
      return { ok: false, restoredDb: false, error: `恢复后 integrity 失败${rolled ? '，已回滚' : '；回滚失败，请立即从备份恢复'}`, ...(beforeCounts ? { beforeCounts } : {}) }
    }
    if (input.manifest && counts) {
      // 设备本地 settings（token/apiKey/autoBackup 等）可能比备份多，不能因此判定恢复失败；
      // facts 三类必须精确相等，settings 允许实际 >= 备份。
      if (
        counts.states !== input.manifest.counts.states ||
        counts.reviewLogs !== input.manifest.counts.reviewLogs
      ) {
        const rolled = await rollbackRestoredDb()
        keepSafetyForManualRecovery = !rolled
        await writeRestoreDiag({ targetManifestCounts: input.manifest.counts, actualCounts: counts, beforeCounts, rolled })
        return { ok: false, restoredDb: false, error: `恢复后 facts counts 与 manifest 不一致${rolled ? '，已回滚' : '；回滚失败，请立即从备份恢复'}（manifest states=${input.manifest.counts.states}/logs=${input.manifest.counts.reviewLogs}，实际 states=${counts.states}/logs=${counts.reviewLogs}；plans 为日期派生、settings 为设备本地，均不参与严格校验）`, counts, ...(beforeCounts ? { beforeCounts } : {}) }
      }
      if (counts.plans !== input.manifest.counts.plans) {
        await writeRestoreDiag({ targetManifestCounts: input.manifest.counts, actualCounts: counts, beforeCounts, plansDiff: counts.plans - input.manifest.counts.plans, note: 'plans 差异不阻断恢复' })
      }
    }
    // 到这里：restoreDb 已成功、schema/integrity/facts counts 全部校验通过 → 当前库就是备份数据。
    restoredDb = true
    // R3：先让旧 cache 失效（epoch + dirty），再重建；避免重建成功后被标脏
    try {
      const { bumpDataEpoch } = await import('./data-epoch')
      await bumpDataEpoch('sqlite-facts-restored')
      const { markIdbCacheDirty } = await import('./idb-cache')
      await markIdbCacheDirty('sqlite-facts-restored')
    } catch { /* 继续重建 */ }

    // ---- 1) cache 重建：可被 skipCacheRebuild 跳过 ----
    let cacheError: string | undefined
    if (!skipCacheRebuild) {
      try {
        const { rebuildIdbCacheFromSqlite } = await import('./cache-rebuild')
        // force 语义 = 以 SQLite 为准：无论 IDB 是空、分叉还是已有数据，都必须走全量重写。
        const rebuilt = await rebuildIdbCacheFromSqlite({ unsafe: true, skipWriteLock: true, force: true, preBackup: async () => ({ ok: true }) })
        if (!rebuilt.ok) cacheError = `恢复后 cache 重建失败：${rebuilt.error ?? rebuilt.conflict ?? '未知'}`
      } catch (error) {
        cacheError = `恢复后写源/cache 修复失败：${error instanceof Error ? error.message : String(error)}`
      }
    }

    // ---- 2) 写源 / stale 修复：只看 restoredDb，不被 cache 重建结果阻断 ----
    // 库已经是备份数据，写源必须回到 sqlite、content_kv 的「不可信」前提已消失；
    // 若因 cache 重建失败把这两步一起跳过，会造成 learning=idb 双源分叉 + contentKvStale 死锁（审计B）。
    let repairError: string | undefined
    try {
      const { persistLearningWriteSource } = await import('./learning-write-source')
      await persistLearningWriteSource('sqlite').catch(() => undefined)
      const { persistSettingsWriteMode } = await import('./settings.repo')
      await persistSettingsWriteMode('sqlite').catch(() => undefined)
      // 只有「cache 真的被重建过且成功」才能写 clean；skipCacheRebuild 时 cache 仍是旧数据，
      // 必须保持 dirty（fail-closed），否则读路径会信任陈旧 cache。
      if (!cacheError && !skipCacheRebuild) {
        // 重建成功即 clean（显式写回，防止并发标脏）
        const { writeIdbCacheMeta } = await import('./idb-cache')
        const { getDataEpoch } = await import('./data-epoch')
        await writeIdbCacheMeta({ generation: await getDataEpoch(), sqliteUserVersion: SQLITE_SCHEMA_VERSION, rebuiltAt: Date.now(), dirty: false, reason: 'restore-rebuilt' }).catch(() => undefined)
      }
      // 0.19 Q1：restoreDb 是整库文件替换，content_kv 也一起回滚到备份时刻的一致状态，
      // 「kv 不可信」的前提消失 → 必须清除 stale，否则用户会永久卡在「无法生成/恢复内容备份」。
      // 这是 stale 的唯一真实修复路径（原 discardStaleContentKv 在 native 恒拒绝，已删除）。
      const { CONTENT_KV_STALE_KEY } = await import('./content-store')
      await getDb().meta.delete(CONTENT_KV_STALE_KEY).catch(() => undefined)
    } catch (error) {
      repairError = `恢复后写源修复失败：${error instanceof Error ? error.message : String(error)}`
    }
    await writeRestoreDiag({ restoredDb, skippedCacheRebuild: skipCacheRebuild, cacheError, repairError, counts, beforeCounts }).catch(() => undefined)
    if (cacheError) {
      // 库已换成功、只有 cache 没重建：诚实返回 ok:false + restoredDb:true，由调用方决定降级。
      return { ok: false, restoredDb, error: cacheError, ...(repairError ? { repairError } : {}), ...(counts ? { counts } : {}), ...(beforeCounts ? { beforeCounts } : {}) }
    }
    if (repairError) {
      return { ok: false, restoredDb, error: repairError, repairError, ...(counts ? { counts } : {}), ...(beforeCounts ? { beforeCounts } : {}) }
    }
    return { ok: true, restoredDb, ...(counts ? { counts } : {}), ...(beforeCounts ? { beforeCounts } : {}) }
  } catch (error) {
    const rolled = restoreAttempted ? await rollbackRestoredDb() : false
    keepSafetyForManualRecovery = restoreAttempted && !rolled
    return { ok: false, restoredDb: false, error: `${error instanceof Error ? error.message : String(error)}${rolled ? '（已回滚）' : ''}`, ...(beforeCounts ? { beforeCounts } : {}) }
  } finally {
    // 0.16 中危（审计B）：safety 快照是内部文件，恢复结束（成功或已回滚）必须清理，
    // 否则它会残留在备份目录、混进恢复候选并挤占自动备份配额。
    // 唯一例外：回滚也失败时，它是恢复前数据的最后副本 → 保留并在 diag 里留下文件名/路径，
    // 供人工按路径恢复（内部前缀不进用户候选列表）。
    if (keepSafetyForManualRecovery) {
      // 用独立 meta key，避免覆盖 restore.diag 里已有的失败归因字段
      await getDb().meta.put({
        key: 'restore.safetyRetained',
        value: {
          at: Date.now(),
          name: safety?.manifest?.name,
          path: safety?.manifest?.path,
          counts: safety?.manifest?.counts,
          note: '回滚失败，已保留恢复前安全快照供手动恢复（内部前缀，不在恢复候选列表）',
        },
        updatedAt: Date.now(),
      }).catch(() => undefined)
    } else {
      await deleteSafetySnapshot(safety?.manifest).catch(() => undefined)
    }
  }
}


/** M5：native sqlite-backups 目录文件列表（自动备份用） */
export interface SqliteBackupFileEntry {
  name: string
  path: string
  size: number
  mtime: number
  kind: 'sqlite'
  hasManifest?: boolean
}

const MANIFEST_KEY = (name: string) => `sqliteBackup.manifest:${name}`

/**
 * M5：native sqlite-backups 目录文件列表（自动备份/UI 用）。
 *
 * 0.16 中危（审计B）：`sqlite-safety-*` 是内部安全快照，默认**不返回**——
 * 任何 UI/候选列表都不该看到它。只有 prune/诊断这类内部维护路径显式传
 * `{ includeInternal: true }` 才拿得到。
 */
export async function listSqliteBackupFiles(opts: { includeInternal?: boolean } = {}): Promise<SqliteBackupFileEntry[]> {
  try {
    const response = await sqliteCall({ method: 'listBackups' as never, timeoutMs: 30_000 })
    const rows = (response as unknown as { backups?: Array<Record<string, unknown>> }).backups ?? []
    return rows
      .map((row) => ({
        name: String(row.name ?? ''),
        path: String(row.path ?? ''),
        size: Number(row.size ?? 0),
        mtime: Number(row.mtime ?? 0),
        kind: 'sqlite' as const,
        hasManifest: row.manifest === true,
      }))
      .filter((entry) => entry.name.length > 0 && entry.size > 0 && entry.name.endsWith('.db') && !entry.name.endsWith('.partial'))
      .filter((entry) => opts.includeInternal === true || !entry.name.startsWith(SQLITE_SAFETY_PREFIX))
      .sort((a, b) => b.mtime - a.mtime)
  } catch {
    return []
  }
}

export async function deleteSqliteBackupFile(name: string): Promise<boolean> {
  try {
    const response = await sqliteCall({ method: 'deleteBackup' as never, payload: { name }, timeoutMs: 30_000 })
    return response.ok !== false
  } catch {
    return false
  }
}

export async function saveSqliteBackupManifest(manifest: SqliteBackupManifest): Promise<void> {
  const text = JSON.stringify(manifest)
  try {
    const response = await sqliteCall({ method: 'writeBackupManifest' as never, payload: { name: manifest.name, manifest: text }, timeoutMs: 30_000 })
    if (response.ok !== false) {
      // 兼容清理旧 IDB meta
      await deleteOldIdbManifest(manifest.name)
      return
    }
  } catch {
    /* fallback */
  }
  await getDb().meta.put({ key: MANIFEST_KEY(manifest.name), value: manifest, updatedAt: Date.now() })
}

async function deleteOldIdbManifest(name: string): Promise<void> {
  try { await getDb().meta.delete(MANIFEST_KEY(name)) } catch { /* ignore */ }
}

export async function getSqliteBackupManifest(name: string): Promise<SqliteBackupManifest | null> {
  try {
    const response = await sqliteCall({ method: 'readBackupManifest' as never, payload: { name }, timeoutMs: 30_000 })
    const text = (response as unknown as { manifest?: string }).manifest
    if (typeof text === 'string') {
      // native 可读但 manifest 为空：表示无 sidecar，不得回退陈旧 IDB manifest
      return text.length > 0 ? JSON.parse(text) as SqliteBackupManifest : null
    }
  } catch {
    /* native 不可用才回退 IDB legacy */
  }
  const row = await getDb().meta.get(MANIFEST_KEY(name))
  return (row?.value as SqliteBackupManifest | undefined) ?? null
}

export async function deleteSqliteBackupManifest(name: string): Promise<void> {
  await deleteOldIdbManifest(name)
}
