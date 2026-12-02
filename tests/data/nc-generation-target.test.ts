/** 0.23.0：高级筛选 AI 生成支持 nc 类型（目标构建 + 适配器写回 + runner 落库） */
import './test-utils'
import { describe, expect, it } from 'vitest'
import {
  buildGenerationTargets,
  createDeck,
  getDb,
  getNcMeaningIds,
  resetDatabase,
  saveDerivationMap,
} from '../../src/data'
import { appendNcMeaningIdsByIndexes, ncMeaningIdsFromIndexes } from '../../src/data/nc'

async function seedDeck() {
  const deck = await createDeck({
    name: 'nc-test',
    words: [
      { headword: 'detach', meanings: [{ cn: '撕下' }, { cn: '超然' }, { cn: '派遣' }] },
    ],
  })
  const word = (await getDb().words.where('deckId').equals(deck.id).toArray())[0]!
  return { deck, word }
}

describe('0.23.0 · nc 作为生成类型', () => {
  it('GENERATION_TARGET_KINDS 含 nc；buildGenerationTargets 生成词级目标', async () => {
    await resetDatabase()
    const { deck, word } = await seedDeck()
    const built = await buildGenerationTargets({ kind: 'nc', wordIds: [word.id], deckId: deck.id })
    expect(built.targets).toHaveLength(1)
    expect(built.targets[0]!.targetKey).toBe(`nc:${word.id}`)
  })

  it('appendNcMeaningIdsByIndexes：按原始序号写回、与已有 nc 取并集', async () => {
    await resetDatabase()
    const { word } = await seedDeck()
    const meanings = word.meanings
    expect(ncMeaningIdsFromIndexes(meanings, [2])).toEqual([meanings[1]!.id])
    const first = await appendNcMeaningIdsByIndexes(word.id, [2])
    expect(first).toEqual([meanings[1]!.id])
    const second = await appendNcMeaningIdsByIndexes(word.id, [3, 9])
    expect(second).toEqual([meanings[1]!.id, meanings[2]!.id])
    expect(await getNcMeaningIds(word.id)).toEqual(second)
  })

  it('越界/非整数序号被忽略；空序号不改动', async () => {
    await resetDatabase()
    const { word } = await seedDeck()
    expect(await appendNcMeaningIdsByIndexes(word.id, [0, -1, 99, 1.5])).toEqual([])
    expect(await appendNcMeaningIdsByIndexes(word.id, [])).toEqual([])
  })

  it('有引申图的词才能标（ncRootSourceOf 作为前提）', async () => {
    await resetDatabase()
    const { word } = await seedDeck()
    const { ncRootSourceOf } = await import('../../src/data/nc')
    expect(ncRootSourceOf(word.derivationMap)).toBeNull()
    await saveDerivationMap(word.id, { rootLabel: '分开', text: '本义/核心义：de-（去掉）+ tach（钉）→ 去掉钉子' })
    const after = (await getDb().words.get(word.id))!
    expect(ncRootSourceOf(after.derivationMap)?.rootLabel).toBe('分开')
  })
})
