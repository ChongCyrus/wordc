/**
 * 高级筛选「不常考状态」必须能查到 AI 应用过的词（2026-12-09 用户报障）
 *
 * 现象：筛选条件里选「未标记 / 已标记」都查不到刚被 AI 标记的词。
 * 根因：rare-meanings 适配器的 applyItem 直接写 rareMeaningIds，
 * **绕过了 applyRareMarkResults**，因此从未写 rareMarkCheckedAt/Version；
 * rareMarkStatusOf() 永远返回 'unchecked'，与筛选值对不上。
 */
import './test-utils'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  applyRareMarkResults,
  createDeck,
  getDb,
  rareMarkStatusOf,
  resetDatabase,
} from '../../src/data'
import { MULTI_OBJECT_ADAPTERS } from '../../src/data/ai/multi-object-adapters'

async function seedWord(meanings = 3) {
  const deck = await createDeck({ name: 'D', source: 'builtin' } as never)
  const wordId = 'w-status-1'
  await getDb().words.put({
    id: wordId,
    deckId: (deck as { id: string }).id,
    headword: 'constituent',
    headwordLower: 'constituent',
    meanings: Array.from({ length: meanings }, (_, i) => ({
      id: `${wordId}-m${i + 1}`,
      cn: `义${i + 1}`,
      pos: 'n',
    })),
    examples: [],
    phrases: [],
    mnemonics: [],
  } as never)
  return wordId
}

describe('rareMarkStatusOf 与筛选状态一致', () => {
  beforeEach(async () => {
    await resetDatabase()
  })

  it('从未处理过的词 = unchecked', async () => {
    const wordId = await seedWord()
    const word = await getDb().words.get(wordId)
    expect(rareMarkStatusOf(word!)).toBe('unchecked')
  })

  it('applyRareMarkResults 处理后写 checkedAt，状态变 marked', async () => {
    const wordId = await seedWord()
    await applyRareMarkResults([{ wordId, rareMeaningIndexes: [1] }])
    const word = await getDb().words.get(wordId)
    expect(word!.rareMarkCheckedAt).toBeTruthy()
    expect(rareMarkStatusOf(word!)).toBe('marked')
  })

  it('已检查但无任何标记 = unmarked（筛选「未标记」应命中）', async () => {
    const wordId = await seedWord()
    await applyRareMarkResults([{ wordId, rareMeaningIndexes: [] }])
    const word = await getDb().words.get(wordId)
    expect(word!.rareMarkCheckedAt).toBeTruthy()
    expect(rareMarkStatusOf(word!)).toBe('unmarked')
  })

  it('适配器 applyItem 必须写 checkedAt（本次报障的核心）', async () => {
    const wordId = await seedWord()
    const adapter = MULTI_OBJECT_ADAPTERS['rare-meanings']
    await adapter.applyItem!({ wordId, headword: 'constituent', targetKey: `rare-meanings:${wordId}` }, {
      rareMeaningIndexes: [1, 3],
    } as never)
    const word = await getDb().words.get(wordId)
    // 关键断言：不能只是写入 rareMeaningIds，必须 stamp 检查时间
    expect(word!.rareMarkCheckedAt).toBeTruthy()
    expect(rareMarkStatusOf(word!)).toBe('marked')
    expect(word!.rareMeaningIds?.length).toBe(2)
  })

  it('applyItem 合并而非覆盖既有标记', async () => {
    const wordId = await seedWord()
    const adapter = MULTI_OBJECT_ADAPTERS['rare-meanings']
    await adapter.applyItem!({ wordId, headword: 'x', targetKey: 'k' }, { rareMeaningIndexes: [1] } as never)
    await adapter.applyItem!({ wordId, headword: 'x', targetKey: 'k' }, { rareMeaningIndexes: [3] } as never)
    const word = await getDb().words.get(wordId)
    expect(word!.rareMeaningIds?.length).toBe(2)
  })
})

describe('实际筛选查询端到端', () => {
  beforeEach(async () => {
    await resetDatabase()
  })

  it('选「未检查」能查到从未处理过的词', async () => {
    const { queryAdvancedFilter } = await import('../../src/data')
    const wordId = await seedWord()
    const deckId = (await getDb().words.get(wordId))!.deckId
    const res = await queryAdvancedFilter({
      deckId,
      filter: {
        match: 'and',
        groups: [
          {
            match: 'or',
            conditions: [{ field: 'rare', op: 'in', value: ['unchecked'] }],
          },
        ],
      },
    })
    expect(res.total).toBe(1)
  })

  it('AI 应用后，选「已标记」能查到', async () => {
    const { queryAdvancedFilter } = await import('../../src/data')
    const wordId = await seedWord()
    const deckId = (await getDb().words.get(wordId))!.deckId
    const adapter = MULTI_OBJECT_ADAPTERS['rare-meanings']
    await adapter.applyItem!({ wordId, headword: 'x', targetKey: 'k' }, { rareMeaningIndexes: [1] } as never)

    const marked = await queryAdvancedFilter({
      deckId,
      filter: {
        match: 'and',
        groups: [{ match: 'or', conditions: [{ field: 'rare', op: 'in', value: ['marked'] }] }],
      },
    })
    expect(marked.total).toBe(1)

    // 且不再出现在「未检查」里
    const unchecked = await queryAdvancedFilter({
      deckId,
      filter: {
        match: 'and',
        groups: [{ match: 'or', conditions: [{ field: 'rare', op: 'in', value: ['unchecked'] }] }],
      },
    })
    expect(unchecked.total).toBe(0)
  })

  it('AI 应用但全判常考 → 「未标记」能查到', async () => {
    const { queryAdvancedFilter } = await import('../../src/data')
    const wordId = await seedWord()
    const deckId = (await getDb().words.get(wordId))!.deckId
    const adapter = MULTI_OBJECT_ADAPTERS['rare-meanings']
    await adapter.applyItem!({ wordId, headword: 'x', targetKey: 'k' }, { rareMeaningIndexes: [] } as never)

    const unmarked = await queryAdvancedFilter({
      deckId,
      filter: {
        match: 'and',
        groups: [{ match: 'or', conditions: [{ field: 'rare', op: 'in', value: ['unmarked'] }] }],
      },
    })
    expect(unmarked.total).toBe(1)
  })
})
