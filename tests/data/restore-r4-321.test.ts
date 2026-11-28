import './test-utils'
import { afterEach, describe, expect, it } from 'vitest'
import { preflightSqliteRestore, resetDatabase, restoreSqliteFactsBackup, setSqliteTransport, SQLITE_SCHEMA_VERSION } from '../../src/data'
afterEach(() => setSqliteTransport(null))
describe('task-321 R4 gates', () => {
  it('preflight 拒绝 states=0 manifest', async () => {
    const result = await preflightSqliteRestore({ format: 'momo-sqlite-backup-manifest', formatVersion: 1, name: 'empty', bytes: 4096, createdAt: 1, userVersion: SQLITE_SCHEMA_VERSION, dataEpoch: 0, counts: { states: 0, plans: 0, settings: 0, reviewLogs: 0 }, integrityOk: true })
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/states=0|空库/)
  })
  it('当前库为空但目标备份有效 → 允许空 safety 并恢复成功', async () => {
    await resetDatabase()
    let restored = false
    let seq = 0
    setSqliteTransport({ sqliteCall(json: string) {
      const req = JSON.parse(json) as { id: string; method: string }; const id = `${req.id}-r${++seq}`
      const cb = (globalThis as unknown as { __momoSqliteResult?: (id: string, j: string) => void }).__momoSqliteResult
      setTimeout(() => {
        if (req.method === 'restoreDb') { restored = true; cb?.(id, JSON.stringify({ ok: true })); return }
        if (req.method === 'backup') { cb?.(id, JSON.stringify({ ok: true, name: 's.db', path: '/p/s.db', bytes: 4096, integrityOk: true })); return }
        if (req.method === 'integrity') { cb?.(id, JSON.stringify({ ok: true, integrityOk: true })); return }
        if (req.method === 'health') { const counts = restored ? { states: 255, plans: 1, settings: 2, review_logs: 791 } : { states: 0, plans: 0, settings: 2, review_logs: 0 }; cb?.(id, JSON.stringify({ ok: true, userVersion: SQLITE_SCHEMA_VERSION, counts, readOnly: false, integrityOk: true, wal: true, synchronous: 'FULL' })); return }
        cb?.(id, JSON.stringify({ ok: true, rows: [] }))
      }, 0); return JSON.stringify({ requestId: id })
    } })
    const manifest = { format: 'momo-sqlite-backup-manifest' as const, formatVersion: 1 as const, name: 'target', path: '/p/target.db', bytes: 4096, createdAt: 1, userVersion: SQLITE_SCHEMA_VERSION, dataEpoch: 1, counts: { states: 255, plans: 1, settings: 2, reviewLogs: 791 }, integrityOk: true }
    const result = await restoreSqliteFactsBackup({ manifest }, { preBackup: async () => ({ ok: true }), skipPostRestoreCacheRebuild: true })
    expect(result.ok).toBe(true)
    expect(restored).toBe(true)
  })
})
