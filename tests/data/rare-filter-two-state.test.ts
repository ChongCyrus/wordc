/**
 * 不常考筛选改为两态（2026-12-09 用户要求）
 *
 * 用户：不要「未检查」这个第三选择，自主筛「已标记 / 未标记」。
 * 语义：
 *   - 已标记 = 有任何 rareMeaningIds 或 rareCoreSenses
 *   - 未标记 = 两者都为空（含「AI 判全常考」与「没跑过 AI」）
 * 关键：**不依赖 rareMarkCheckedAt**。
 */
import './test-utils'
import { beforeEach, describe, expect, it } from 'vitest'
import { createDeck, getDb, queryAdvancedFilter, resetDatabase } from '../../src/data'

async function seed(words: Array<{ id: string; marks?: string[] }>) {
  const deck = await createDeck({ name: 'D', source: 'builtin' } as never)
  const deckId = (deck as { id: string }).id
  for (const w of words) {
    await getDb().words.put({
      id: w.id,
      deckId,
      headword: w.id,
      headwordLower: w.id,
      meanings: [{ id: `${w.id}-m1`, cn: '义', pos: 'n' }],
      examples: [],
      phrases: [],
      mnemonics: [],
      ...(w.marks && w.marks.length > 0 ? { rareMeaningIds: w.marks } : {}),
    } as never)
  }
  return deckId
}

const filterWith = (values: string[]) => ({
  match: 'and' as const,
  groups: [
    { match: 'or' as const, conditions: [{ field: 'rare' as const, op: 'in' as const, value: values }] },
  ],
})

describe('不常考筛选两态', () => {
  beforeEach(async () => {
    await resetDatabase()
  })

  it('已标记：能查到有标记的词', async () => {
    const deckId = await seed([{ id: 'w1', marks: ['w1-m1'] }])
    const res = await queryAdvancedFilter({ deckId, filter: filterWith(['marked']) })
    expect(res.total).toBe(1)
    expect(res.words[0]?.word.id).toBe('w1')
  })

  it('未标记：包含「从没跑过 AI」的词（不依赖 checkedAt）', async () => {
    const deckId = await seed([{ id: 'w2' }])
    const res = await queryAdvancedFilter({ deckId, filter: filterWith(['unmarked']) })
    expect(res.total).toBe(1)
  })

  it('未标记：也包含「有 checkedAt 但无标记」的词', async () => {
    const deckId = await seed([{ id: 'w3' }])
    // 模拟 AI 跑过、判定全常考
    const word = await getDb().words.get('w3')
    await getDb().words.put({ ...word!, rareMarkCheckedAt: Date.now() } as never)
    const res = await queryAdvancedFilter({ deckId, filter: filterWith(['unmarked']) })
    expect(res.total).toBe(1)
  })

  it('两态互斥且覆盖全部：marked + unmarked = 总数', async () => {
    const deckId = await seed([
      { id: 'a', marks: ['a-m1'] },
      { id: 'b' },
      { id: 'c', marks: ['c-m1'] },
    ])
    const marked = await queryAdvancedFilter({ deckId, filter: filterWith(['marked']) })
    const unmarked = await queryAdvancedFilter({ deckId, filter: filterWith(['unmarked']) })
    expect(marked.total + unmarked.total).toBe(3)
    expect(marked.total).toBe(2)
    expect(unmarked.total).toBe(1)
  })

  it('向后兼容：旧筛选里的 unchecked 归一化为 unmarked', async () => {
    const deckId = await seed([{ id: 'w4' }])
    // 旧草稿里可能存 unchecked
    const res = await queryAdvancedFilter({ deckId, filter: filterWith(['unchecked']) })
    expect(res.total).toBe(1)
  })
})
