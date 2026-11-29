/** 0.20.0：词根缀树含义集覆盖持久化（content_kv meta + IDB meta cache） */
import './test-utils'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  deleteRootAffixTreeOverrides,
  loadRootAffixTreeOverrides,
  normalizeRootAffixTreeOverride,
  rootAffixOverrideKey,
  saveRootAffixTreeOverrides,
} from '../../src/data/root-affix-tree-overrides'
import { getDb, resetDatabase } from '../../src/data'

describe('0.20.0 · 词根缀含义覆盖存储', () => {
  beforeEach(async () => {
    await resetDatabase()
  })

  it('key 归一化：type 兜底 other、词根缀去首尾连字符/空白/小写', () => {
    expect(rootAffixOverrideKey('prefix', ' Em- ')).toBe('prefix:em')
    expect(rootAffixOverrideKey('suffix', '-able')).toBe('suffix:able')
    expect(rootAffixOverrideKey('weird', ' port ')).toBe('other:port')
  })

  it('校验：合法值规范化；无 meanings/空/非字符串/超长/超条数 都返回 null', () => {
    expect(normalizeRootAffixTreeOverride({ meanings: ['进入', ' 进入 ', '使进入'], at: 5, source: 'ai' })).toEqual({
      meanings: ['进入', '使进入'],
      at: 5,
      source: 'ai',
    })
    expect(normalizeRootAffixTreeOverride({ meanings: [] })).toBeNull()
    expect(normalizeRootAffixTreeOverride({ meanings: 'x' })).toBeNull()
    expect(normalizeRootAffixTreeOverride({ meanings: [1] })).toBeNull()
    expect(normalizeRootAffixTreeOverride({ meanings: ['x'.repeat(200)] })).toBeNull()
    expect(normalizeRootAffixTreeOverride({ meanings: Array.from({ length: 9 }, (_, i) => `义${i}`) })).toBeNull()
    // source 兜底 ai，at 兜底当前时间
    const fallback = normalizeRootAffixTreeOverride({ meanings: ['义'] })!
    expect(fallback.source).toBe('ai')
    expect(typeof fallback.at).toBe('number')
  })

  it('保存/读取/删除 roundtrip（idb 写源）', async () => {
    const key = rootAffixOverrideKey('prefix', 'em-')
    const saved = await saveRootAffixTreeOverrides({
      [key]: { meanings: ['进入（使进入、在内）'], at: 111, source: 'ai', model: 'deepseek-chat' },
    })
    expect(saved.ok, saved.error ?? '').toBe(true)
    expect(saved.written).toBe(1)

    const loaded = await loadRootAffixTreeOverrides()
    expect(loaded.invalid).toBe(0)
    expect(loaded.overrides[key]).toMatchObject({
      meanings: ['进入（使进入、在内）'],
      at: 111,
      source: 'ai',
      model: 'deepseek-chat',
    })

    // 覆盖写入（整条替换）
    await saveRootAffixTreeOverrides({ [key]: { meanings: ['进入'], at: 222, source: 'user' } })
    expect((await loadRootAffixTreeOverrides()).overrides[key]).toMatchObject({ meanings: ['进入'], source: 'user' })

    const deleted = await deleteRootAffixTreeOverrides([key])
    expect(deleted.ok).toBe(true)
    expect((await loadRootAffixTreeOverrides()).overrides[key]).toBeUndefined()
  })

  it('非法 key/值拒绝写入，不污染存储', async () => {
    const badKey = await saveRootAffixTreeOverrides({ 'nocolon': { meanings: ['义'], at: 1, source: 'ai' } })
    expect(badKey.ok).toBe(false)
    const badValue = await saveRootAffixTreeOverrides({ 'prefix:em': { meanings: [], at: 1, source: 'ai' } })
    expect(badValue.ok).toBe(false)
    expect((await loadRootAffixTreeOverrides()).overrides).toEqual({})
  })

  it('读取时损坏行计入 invalid 且不影响其它行；只读取本前缀', async () => {
    const db = getDb()
    await db.meta.put({ key: 'rootAffixOverride:prefix:em', value: { meanings: ['进入'], at: 1, source: 'ai' }, updatedAt: 1 } as never)
    await db.meta.put({ key: 'rootAffixOverride:prefix:bad', value: { meanings: 'oops' }, updatedAt: 1 } as never)
    await db.meta.put({ key: 'rootAffixOverride:nocolon', value: { meanings: ['x'], at: 1, source: 'ai' }, updatedAt: 1 } as never)
    await db.meta.put({ key: 'derivationMap:x', value: { text: 'y' }, updatedAt: 1 } as never)
    const loaded = await loadRootAffixTreeOverrides()
    expect(Object.keys(loaded.overrides)).toEqual(['prefix:em'])
    expect(loaded.invalid).toBe(2)
  })
})
