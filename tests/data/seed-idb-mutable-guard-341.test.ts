/**
 * 0.19 H-2（审计A task-336 高危缺口）：seed 前必须确认 IDB 没有不可再生的用户内容。
 *
 * 旧 v15 有守卫 E_V15_LEGACY_KV_EMPTY：content_kv 空但 IDB 仍有可变内容 → 拒绝当空库。
 * 删除 v15 时该守卫丢失，导致：kv 空 + IDB 有自定义内容 → seed 灌入 → cache 重建清表 →
 * 用户内容永久删除且备份救不回。
 *
 * 本测试覆盖：
 * - 全新空库（IDB 也空）→ 探测为 0，允许 seed（不误拦正常新装）
 * - 自定义 deck / 自定义词 / 用户 overlay / 用户内容包 / contentReject → 探测 > 0，拦 seed
 * - seed 库自带的可再生内容（内置 deck 正文、seed 的 pack/pack-item/overlay）不计入用户内容
 */
import './test-utils'
import { beforeEach, describe, expect, it } from 'vitest'
import { countIdbMutableContent, getDb, resetDatabase, setSqliteTransport } from '../../src/data'
import { DECK_SOURCES } from '../../src/data/builtin/deck-sources'

const BUILTIN_DECK_ID = DECK_SOURCES[0]!.deckId

function deck(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    name: id,
    source: 'custom',
    wordCount: 0,
    version: 1,
    isDefault: false,
    createdAt: 1,
    updatedAt: 1,
    ...extra,
  } as never
}

function word(id: string, deckId: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    deckId,
    headword: id,
    headwordLower: id,
    meanings: [{ id: `${id}:m`, cn: '义' }],
    examples: [],
    mnemonics: [],
    phrases: [],
    tags: [],
    order: 1,
    createdAt: 1,
    updatedAt: 1,
    ...extra,
  } as never
}

beforeEach(async () => {
  await resetDatabase()
})

describe('0.19 H-2 · 全新空库必须允许 seed（不误拦）', () => {
  it('IDB 完全空 → total 0', async () => {
    const counts = await countIdbMutableContent()
    expect(counts).toMatchObject({ customDecks: 0, customWords: 0, userOverlays: 0, packs: 0, packItems: 0, rejects: 0, total: 0 })
  })

  it('只有内置 deck + 内置正文词 → 不算用户内容', async () => {
    const db = getDb()
    await db.decks.put(deck(BUILTIN_DECK_ID, { source: 'builtin', builtinKey: 'dagang-2025' }))
    await db.words.put(word(`${BUILTIN_DECK_ID}:embrace`, BUILTIN_DECK_ID))
    const counts = await countIdbMutableContent()
    expect(counts.total).toBe(0)
  })

  it('seed 库自带的可再生 overlay（rootEtymology/derivationMap/senseMnemonics）不算用户内容', async () => {
    const db = getDb()
    await db.decks.put(deck(BUILTIN_DECK_ID, { source: 'builtin', builtinKey: 'dagang-2025' }))
    await db.words.put(word(`${BUILTIN_DECK_ID}:embrace`, BUILTIN_DECK_ID, {
      rootEtymology: { parts: [{ type: 'root', text: 'brace' }] },
      derivationMap: { nodes: [] },
      senseMnemonics: [{ coreSenseIndex: 1, label: '核心', text: 'AI 生成' }],
    }))
    const counts = await countIdbMutableContent()
    expect(counts.total).toBe(0)
  })

  it('seed 库自带的语义 pack + pack-item 不算用户内容', async () => {
    const db = getDb()
    await db.packs.put({ id: 'dagang-semantics-full-5528-seed', name: 'seed', kind: 'semantics', status: 'applied', itemCount: 1, appliedCount: 1, createdAt: 1, updatedAt: 1 } as never)
    await db.packItems.put({ id: 'dagang-semantics-full-5528-seed:1', packId: 'dagang-semantics-full-5528-seed', status: 'applied', headwordLower: 'embrace', createdAt: 1, updatedAt: 1 } as never)
    const counts = await countIdbMutableContent()
    expect(counts).toMatchObject({ packs: 0, packItems: 0, total: 0 })
  })
})

describe('0.19 H-2 · IDB 有用户内容必须拦 seed', () => {
  it('自定义 deck → total > 0', async () => {
    await getDb().decks.put(deck('my-deck'))
    const counts = await countIdbMutableContent()
    expect(counts.customDecks).toBe(1)
    expect(counts.total).toBeGreaterThan(0)
  })

  it('自定义 word（非内置 deck）→ total > 0', async () => {
    const db = getDb()
    await db.decks.put(deck('my-deck'))
    await db.words.put(word('my-deck:w', 'my-deck'))
    const counts = await countIdbMutableContent()
    expect(counts.customWords).toBeGreaterThan(0)
    expect(counts.total).toBeGreaterThan(0)
  })

  it('内置 deck 上 custom===true 的词 → 算用户内容', async () => {
    const db = getDb()
    await db.decks.put(deck(BUILTIN_DECK_ID, { source: 'builtin', builtinKey: 'dagang-2025' }))
    await db.words.put(word(`${BUILTIN_DECK_ID}:extra`, BUILTIN_DECK_ID, { custom: true }))
    const counts = await countIdbMutableContent()
    expect(counts.customWords).toBe(1)
    expect(counts.total).toBeGreaterThan(0)
  })

  it('用户笔记 overlay（userNotes）→ 算用户内容', async () => {
    const db = getDb()
    await db.decks.put(deck(BUILTIN_DECK_ID, { source: 'builtin', builtinKey: 'dagang-2025' }))
    await db.words.put(word(`${BUILTIN_DECK_ID}:embrace`, BUILTIN_DECK_ID, { userNotes: '我的笔记' }))
    const counts = await countIdbMutableContent()
    expect(counts.userOverlays).toBe(1)
    expect(counts.total).toBeGreaterThan(0)
  })

  it('用户助记 overlay（userMnemonics）→ 算用户内容', async () => {
    const db = getDb()
    await db.decks.put(deck(BUILTIN_DECK_ID, { source: 'builtin', builtinKey: 'dagang-2025' }))
    await db.words.put(word(`${BUILTIN_DECK_ID}:embrace`, BUILTIN_DECK_ID, { userMnemonics: [{ text: '手写助记' }] }))
    const counts = await countIdbMutableContent()
    expect(counts.userOverlays).toBe(1)
  })

  it('用户内容包（非 seed 来源）→ 算用户内容', async () => {
    const db = getDb()
    await db.packs.put({ id: 'my-pack', name: '我的包', kind: 'custom', status: 'applied', itemCount: 1, appliedCount: 1, createdAt: 1, updatedAt: 1 } as never)
    await db.packItems.put({ id: 'my-pack:1', packId: 'my-pack', status: 'applied', headwordLower: 'x', createdAt: 1, updatedAt: 1 } as never)
    const counts = await countIdbMutableContent()
    expect(counts.packs).toBe(1)
    expect(counts.packItems).toBe(1)
    expect(counts.total).toBeGreaterThan(0)
  })

  it('contentReject → 算用户内容', async () => {
    await getDb().contentRejects.put({ id: 'r1', kind: 'examples', headwordLower: 'x', hash: 'h', rejectedAt: 1 } as never)
    const counts = await countIdbMutableContent()
    expect(counts.rejects).toBe(1)
    expect(counts.total).toBeGreaterThan(0)
  })
})

describe('0.19 H-2 · applyContentKvToIdbCacheLight 只补缺不覆盖用户编辑', () => {
  it('用户改过的 rootEtymology 不被 seed 值覆盖；seed 独有字段仍补齐', async () => {
    const db = getDb()
    await db.decks.put(deck(BUILTIN_DECK_ID, { source: 'builtin', builtinKey: 'dagang-2025' }))
    // IDB：用户手改过 rootEtymology，且没有 seed 的 senseMnemonics
    await db.words.put(word(`${BUILTIN_DECK_ID}:embrace`, BUILTIN_DECK_ID, {
      rootEtymology: { etymology: '用户手改的词源', parts: [{ type: 'root', text: 'USER' }] },
    }))
    const seedOverlay = {
      key: `word-overlay:${BUILTIN_DECK_ID}:embrace`,
      kind: 'word-overlay',
      json: JSON.stringify({
        rootEtymology: { etymology: 'seed 生成的词源', parts: [{ type: 'root', text: 'SEED' }] },
        senseMnemonics: [{ coreSenseIndex: 1, label: '核心', text: 'seed 助记' }],
      }),
      updated_at: 1,
      revision: 1,
      deleted: 0,
    }
    setSqliteTransport({
      sqliteCall(json: string) {
        const req = JSON.parse(json) as { id: string; method: string }
        const id = `${req.id}-r`
        setTimeout(() => {
          const cb = (globalThis as unknown as { __momoSqliteResult?: (id: string, j: string) => void }).__momoSqliteResult
          if (req.method === 'contentCounts') cb?.(id, JSON.stringify({ ok: true, total: 1, deleted: 0, byKind: {}, revision: 1 }))
          else if (req.method === 'contentList') cb?.(id, JSON.stringify({ ok: true, revision: 1, rows: [seedOverlay], hasMore: false }))
          else cb?.(id, JSON.stringify({ ok: true }))
        }, 0)
        return JSON.stringify({ requestId: id })
      },
    })
    const { applyContentKvToIdbCacheLight } = await import('../../src/data')
    const result = await applyContentKvToIdbCacheLight()
    expect(result.ok, result.error ?? '').toBe(true)
    const after = await db.words.get(`${BUILTIN_DECK_ID}:embrace`)
    // 用户编辑保留
    expect(after?.rootEtymology?.etymology).toBe('用户手改的词源')
    // seed 独有字段补齐
    expect(after?.senseMnemonics).toEqual([{ coreSenseIndex: 1, label: '核心', text: 'seed 助记' }])
  }, 30_000)
})

describe('0.19 H-2 · 真实启动链：ensureBuiltinDecks 之后必须仍可 seed（不误拦新装）', () => {
  it('ensureBuiltinDecks 灌入内置 deck+5528 词后，IDB 可变内容探测仍为 0', async () => {
    const { ensureBuiltinDecks } = await import('../../src/data')
    await ensureBuiltinDecks()
    const db = getDb()
    expect(await db.words.count()).toBeGreaterThan(0)
    const counts = await countIdbMutableContent()
    // 关键：内置词库正文属于可再生产内容，不能算作用户内容，否则全新安装会被自己拦下
    expect(counts.total).toBe(0)
  }, 120_000)
})
