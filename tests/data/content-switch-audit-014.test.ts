import './test-utils'
import { primeIdbCacheReady } from './test-utils'
import { afterEach, describe, expect, it } from 'vitest'
import { resetDatabase, setSqliteTransport } from '../../src/data'
import { persistContentWriteSource } from '../../src/data/content-write-source'
afterEach(async () => { setSqliteTransport(null); await persistContentWriteSource('idb') })
import { rebuildContentCacheFromSqlite } from '../../src/data'
import { getIdbCacheMeta } from '../../src/data/idb-cache'
describe('audit-switch remaining', () => {
  it('cache 重建 contentList 失败 → dirty+diag', async () => {
    await resetDatabase(); await primeIdbCacheReady(); await persistContentWriteSource('sqlite')
    const db = (await import('../../src/data')).getDb()
    let seq = 0
    setSqliteTransport({ sqliteCall(json: string) { const req = JSON.parse(json) as { id: string; method: string }; const id = `${req.id}-r${++seq}`; setTimeout(() => { const cb = (globalThis as unknown as { __momoSqliteResult?: (id: string, j: string) => void }).__momoSqliteResult; if (req.method === 'contentCounts') cb?.(id, JSON.stringify({ ok: true, total: 2, revision: 5 })); else cb?.(id, JSON.stringify({ ok: false, message: 'mock list fail' })) }, 0); return JSON.stringify({ requestId: id }) } })
    const result = await rebuildContentCacheFromSqlite()
    expect(result.ok).toBe(false)
    expect((await getIdbCacheMeta())?.dirty).toBe(true)
    expect((await db.meta.get('contentCacheRebuild.diag'))?.value).toMatchObject({ ok: false })
  })
})
