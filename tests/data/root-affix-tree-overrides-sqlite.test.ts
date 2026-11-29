/**
 * 0.20.0/task-349：词根缀「含义覆盖」存储在 **sqlite 写源**下的端到端验证。
 *
 * 覆盖（现有 `root-affix-tree-overrides.test.ts` 只测 idb 写源）：
 * 1) save（sqlite）→ contentWrite 写 `meta:rootAffixOverride:<type>:<text>`（kind=meta）+ IDB meta cache 同步 + load 读回一致；
 * 2) delete（sqlite）→ content_kv tombstone 行 + IDB meta 删除；
 * 3) contentWrite 失败 → fail-closed（不写 IDB meta，不领先事实源）；
 * 4) 内容快照口径：content_kv 的 meta 行进入 `buildContentSnapshot`（type=meta）；
 * 5) 基线备份 → 丢失 → `restoreContentBaseline` 后 override 仍在（content_kv + IDB meta）；
 * 6) store key 与 `buildRootAffixTree` 节点 key 对齐（load 出的 map 直接应用命中节点）。
 */
import './test-utils'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  buildContentBaselineFile,
  buildContentSnapshot,
  exportContentEntities,
  getDb,
  resetDatabase,
  restoreContentBaseline,
  setSqliteTransport,
} from '../../src/data'
import { persistContentWriteSource } from '../../src/data/content-write-source'
import {
  deleteRootAffixTreeOverrides,
  loadRootAffixTreeOverrides,
  rootAffixOverrideKey,
  saveRootAffixTreeOverrides,
} from '../../src/data/root-affix-tree-overrides'
import { applyRootAffixTreeOverrides, buildRootAffixTree } from '../../src/data/root-affix-tree'

type Row = { key: string; kind: string; json: string; updated_at: number; revision: number; deleted: number }

function markNativeRuntime(): void {
  ;(globalThis as unknown as { MomoBridge?: { isNativeApp?: () => string } }).MomoBridge = { isNativeApp: () => 'momo-apk' }
}

/**
 * 贴近 native 契约的 content_kv mock（与 content-backup-revision-014 同口径）：
 * contentList 只返回 live 行、fromRevision 为 `>=`、支持 offset/limit/hasMore；
 * contentWrite 逐条 upsert / tombstone，并记录每次写请求供断言。
 */
function installContentKvStore(initial: Row[] = [], opts: { failWrite?: boolean } = {}) {
  const rows = new Map<string, Row>(initial.map((row) => [row.key, { ...row }]))
  let revision = initial.reduce((max, row) => Math.max(max, row.revision), 0)
  let seq = 0
  const writes: Array<{ entries: Array<{ key: string; kind: string; json: string; updated_at: number }>; deletes: string[] }> = []
  setSqliteTransport({
    sqliteCall(requestJson: string) {
      const request = JSON.parse(requestJson) as { id: string; method: string; payload?: Record<string, unknown> }
      const id = `${request.id}-r${++seq}`
      setTimeout(() => {
        const callback = (globalThis as unknown as { __momoSqliteResult?: (id: string, json: string) => void }).__momoSqliteResult
        const respond = (value: unknown) => callback?.(id, JSON.stringify(value))
        if (request.method === 'contentCounts') {
          const live = [...rows.values()].filter((row) => row.deleted === 0)
          respond({ ok: true, total: live.length, deleted: rows.size - live.length, byKind: {}, revision })
          return
        }
        if (request.method === 'contentList') {
          const fromRevision = Number(request.payload?.fromRevision ?? 0)
          const limit = Math.max(1, Math.min(Number(request.payload?.limit ?? 500), 1000))
          const offset = Number(request.payload?.offset ?? 0)
          const active = [...rows.values()]
            .filter((row) => row.revision >= fromRevision && row.deleted === 0)
            .sort((a, b) => a.revision - b.revision || a.key.localeCompare(b.key))
          const page = active.slice(offset, offset + limit)
          respond({ ok: true, revision, rows: page, hasMore: offset + page.length < active.length })
          return
        }
        if (request.method === 'contentGet') {
          const keys = (request.payload?.keys as string[]) ?? []
          respond({ ok: true, rows: keys.map((key) => rows.get(key)).filter(Boolean) })
          return
        }
        if (request.method === 'contentWrite') {
          const payload = request.payload as {
            entries?: Array<{ key: string; kind: string; json: string; updated_at: number }>
            deletes?: string[]
          }
          writes.push({ entries: payload.entries ?? [], deletes: payload.deletes ?? [] })
          if (opts.failWrite) {
            respond({ ok: false, code: 'E_IO', message: 'mock content write fail' })
            return
          }
          revision += 1
          for (const entry of payload.entries ?? []) {
            rows.set(entry.key, {
              key: entry.key,
              kind: entry.kind,
              json: entry.json,
              updated_at: entry.updated_at,
              revision,
              deleted: 0,
            })
          }
          for (const key of payload.deletes ?? []) {
            const previous = rows.get(key)
            rows.set(key, {
              key,
              kind: previous?.kind ?? 'meta',
              json: 'null',
              updated_at: Date.now(),
              revision,
              deleted: 1,
            })
          }
          respond({ ok: true, revision })
          return
        }
        respond({ ok: true })
      }, 0)
      return JSON.stringify({ requestId: id })
    },
  })
  return { rows, writes }
}

describe('0.20.0 · 词根缀含义覆盖存储（sqlite 写源）', () => {
  beforeEach(async () => {
    await resetDatabase()
    markNativeRuntime()
  })
  afterEach(async () => {
    delete (globalThis as unknown as { MomoBridge?: unknown }).MomoBridge
    setSqliteTransport(null)
    await persistContentWriteSource('idb').catch(() => undefined)
  })

  it('save：contentWrite 写 meta 行（kind=meta）+ IDB meta 同步 + load 读回一致', async () => {
    const store = installContentKvStore()
    const key = rootAffixOverrideKey('prefix', 'Em-')
    expect(key).toBe('prefix:em')
    const override = { meanings: ['进入', '使进入'], at: 111, source: 'ai' as const, model: 'deepseek-chat' }

    const saved = await saveRootAffixTreeOverrides({ [key]: override })
    expect(saved.ok, saved.error ?? '').toBe(true)
    expect(saved.written).toBe(1)
    expect(saved.revision).toBe(1)

    // 1) content_kv：key=meta:rootAffixOverride:prefix:em、kind=meta、json=规范化后的 override
    expect(store.writes).toHaveLength(1)
    const entry = store.writes[0]!.entries[0]!
    expect(entry.key).toBe('meta:rootAffixOverride:prefix:em')
    expect(entry.kind).toBe('meta')
    expect(JSON.parse(entry.json)).toEqual(override)
    expect(store.rows.get('meta:rootAffixOverride:prefix:em')).toMatchObject({ kind: 'meta', deleted: 0 })

    // 2) IDB meta cache（key 无 meta: 前缀，value 为结构化 override）
    const cached = await getDb().meta.get('rootAffixOverride:prefix:em')
    expect(cached?.value).toEqual(override)

    // 3) load 读回一致
    const loaded = await loadRootAffixTreeOverrides()
    expect(loaded.invalid).toBe(0)
    expect(loaded.overrides[key]).toEqual(override)
  })

  it('多条一次写入：单次 contentWrite，revision 只 +1', async () => {
    const store = installContentKvStore()
    const saved = await saveRootAffixTreeOverrides({
      [rootAffixOverrideKey('prefix', 'em-')]: { meanings: ['进入'], at: 1, source: 'ai' },
      [rootAffixOverrideKey('suffix', '-able')]: { meanings: ['能…的'], at: 2, source: 'user' },
    })
    expect(saved.ok, saved.error ?? '').toBe(true)
    expect(saved.written).toBe(2)
    expect(saved.revision).toBe(1)
    expect(store.writes).toHaveLength(1)
    expect(store.writes[0]!.entries.map((item) => item.key).sort()).toEqual([
      'meta:rootAffixOverride:prefix:em',
      'meta:rootAffixOverride:suffix:able',
    ])
    const loaded = await loadRootAffixTreeOverrides()
    expect(Object.keys(loaded.overrides).sort()).toEqual(['prefix:em', 'suffix:able'])
  })

  it('delete：content_kv tombstone 行 + IDB meta 删除 + load 读不到', async () => {
    const store = installContentKvStore()
    const key = rootAffixOverrideKey('suffix', '-able')
    await saveRootAffixTreeOverrides({ [key]: { meanings: ['能…的'], at: 1, source: 'user' } })

    const deleted = await deleteRootAffixTreeOverrides([key])
    expect(deleted.ok, deleted.error ?? '').toBe(true)
    expect(deleted.written).toBe(1)

    const deleteWrite = store.writes.at(-1)!
    expect(deleteWrite.entries).toEqual([])
    expect(deleteWrite.deletes).toEqual(['meta:rootAffixOverride:suffix:able'])
    const row = store.rows.get('meta:rootAffixOverride:suffix:able')!
    expect(row.deleted).toBe(1)
    expect(row.json).toBe('null')

    expect(await getDb().meta.get('rootAffixOverride:suffix:able')).toBeUndefined()
    expect((await loadRootAffixTreeOverrides()).overrides[key]).toBeUndefined()
  })

  it('contentWrite 失败：save ok:false 且不写 IDB meta（fail-closed，cache 不领先事实源）', async () => {
    const store = installContentKvStore([], { failWrite: true })
    const key = rootAffixOverrideKey('prefix', 'un-')
    const saved = await saveRootAffixTreeOverrides({ [key]: { meanings: ['不'], at: 1, source: 'ai' } })
    expect(saved.ok).toBe(false)
    expect(saved.error).toBeTruthy()
    expect(store.rows.size).toBe(0)
    expect(await getDb().meta.get('rootAffixOverride:prefix:un')).toBeUndefined()
    expect((await loadRootAffixTreeOverrides()).overrides).toEqual({})
  })

  it('sqlite 分支下非法 key 直接拒绝，不产生 contentWrite', async () => {
    const store = installContentKvStore()
    const bad = await saveRootAffixTreeOverrides({ nocolon: { meanings: ['义'], at: 1, source: 'ai' } })
    expect(bad.ok).toBe(false)
    // 混合（合法 + 非法）整批拒绝
    const mixed = await saveRootAffixTreeOverrides({
      [rootAffixOverrideKey('prefix', 'em-')]: { meanings: ['进入'], at: 1, source: 'ai' },
      'prefix:': { meanings: ['空文本'], at: 1, source: 'ai' },
    })
    expect(mixed.ok).toBe(false)
    expect(store.writes).toHaveLength(0)
    expect((await loadRootAffixTreeOverrides()).overrides).toEqual({})
  })

  it('内容快照（sqlite 口径）：content_kv 的 rootAffixOverride meta 行进入快照，且以 kv 为准而非 IDB cache', async () => {
    installContentKvStore()
    await saveRootAffixTreeOverrides({
      [rootAffixOverrideKey('prefix', 'em-')]: { meanings: ['进入'], at: 1, source: 'ai' },
      [rootAffixOverrideKey('suffix', '-able')]: { meanings: ['能…的'], at: 2, source: 'user' },
    })
    // 诱饵：IDB cache 里放一条 kv 中不存在的 override，sqlite 事实源下它不得进入快照
    await getDb().meta.put({
      key: 'rootAffixOverride:prefix:stale',
      value: { meanings: ['仅存在于 IDB cache'], at: 3, source: 'user' },
      updatedAt: 3,
    })

    const snapshot = await buildContentSnapshot({ revision: 7 })
    expect(snapshot.counts).toEqual({ meta: 2 })
    expect(snapshot.entries.map((entry) => `${entry.type}:${entry.key}`).sort()).toEqual([
      'meta:rootAffixOverride:prefix:em',
      'meta:rootAffixOverride:suffix:able',
    ])
    // 正文从 content_kv 读取（不是 IDB cache）
    const entities = await exportContentEntities(snapshot.entries)
    expect(entities.map((entity) => entity.data)).toEqual([
      { meanings: ['进入'], at: 1, source: 'ai' },
      { meanings: ['能…的'], at: 2, source: 'user' },
    ])
  })

  it('基线备份 → 丢失 → restoreContentBaseline 后 override 仍在（content_kv + IDB meta）', async () => {
    const store = installContentKvStore()
    const key = rootAffixOverrideKey('prefix', 'em-')
    const override = { meanings: ['进入', '使进入'], at: 111, source: 'ai' as const, model: 'deepseek-chat' }
    await saveRootAffixTreeOverrides({ [key]: override })

    const snapshot = await buildContentSnapshot({ revision: 3 })
    const baseline = await buildContentBaselineFile(snapshot)
    expect(baseline.entities).toHaveLength(1)

    // 模拟丢失：删除后 content_kv tombstone、IDB meta 清空
    await deleteRootAffixTreeOverrides([key])
    expect((await loadRootAffixTreeOverrides()).overrides).toEqual({})

    const restored = await restoreContentBaseline(baseline)
    expect(restored.ok, restored.error ?? '').toBe(true)
    expect(restored.counts).toEqual({ meta: 1 })

    const row = store.rows.get('meta:rootAffixOverride:prefix:em')!
    expect(row.deleted).toBe(0)
    expect(JSON.parse(row.json)).toEqual(override)
    expect((await getDb().meta.get('rootAffixOverride:prefix:em'))?.value).toEqual(override)
    expect((await loadRootAffixTreeOverrides()).overrides[key]).toEqual(override)
  })

  it('store key 与树节点对齐：load 出的 override map 应用到 buildRootAffixTree 命中节点', async () => {
    installContentKvStore()
    await saveRootAffixTreeOverrides({
      [rootAffixOverrideKey('prefix', 'Em-')]: { meanings: ['使…进入'], at: 9, source: 'ai', model: 'm' },
    })
    const { overrides } = await loadRootAffixTreeOverrides()
    const tree = buildRootAffixTree([
      {
        wordId: 'w1',
        headword: 'embrace',
        rootEtymology: { parts: [{ type: 'prefix', text: 'em-', meaning: '进入' }] },
      },
      {
        wordId: 'w2',
        headword: 'enable',
        rootEtymology: { parts: [{ type: 'prefix', text: 'em-', meaning: '使进入' }] },
      },
    ])
    const applied = applyRootAffixTreeOverrides(tree, overrides)
    const node = applied.groups[0]?.nodes[0]!
    expect(node).toMatchObject({ type: 'prefix', text: 'em', wordCount: 2 })
    expect(node.override?.meanings).toEqual(['使…进入'])
    // 原始 meanings 保留作辅助信息
    expect(node.meanings.map((meaning) => meaning.text)).toEqual(['进入', '使进入'])
  })
})
