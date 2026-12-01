/**
 * 0.22.0：引申图 AI 生成默认排除「不常考」含义（设置 derivation.excludeRareMeanings）。
 * 关键约束：剔除后 index 仍保留**原始 1 起序号**，避免 meaningIndexes 错位。
 */
import './test-utils'

import { beforeEach, describe, expect, it } from 'vitest'
import { resetDatabase } from '../../src/data'
import { derivationMeaningsOf } from '../../src/data/derivation-map'
import { getSettings, updateSettings } from '../../src/data/settings.repo'

const WORD = {
  meanings: [
    { id: 'm1', cn: '边缘', pos: 'n.' },
    { id: 'm2', cn: '利润', pos: 'n.' },
    { id: 'm3', cn: '余地', pos: 'n.' },
  ],
  rareMeaningIds: ['m2'],
}

describe('0.22.0 · derivationMeaningsOf', () => {
  it('默认（excludeRare 未开）返回全部含义，index 为原始序号', () => {
    const result = derivationMeaningsOf(WORD)
    expect(result.meanings.map((meaning) => [meaning.index, meaning.cn])).toEqual([
      [1, '边缘'],
      [2, '利润'],
      [3, '余地'],
    ])
    expect(result.excluded).toBe(0)
    expect(result.fallbackAll).toBe(false)
  })

  it('excludeRare=true 剔除 rareMeaningIds，但 index 保留原始序号（不重排）', () => {
    const result = derivationMeaningsOf(WORD, { excludeRare: true })
    expect(result.meanings.map((meaning) => [meaning.index, meaning.cn])).toEqual([
      [1, '边缘'],
      [3, '余地'],
    ])
    expect(result.excluded).toBe(1)
    expect(result.fallbackAll).toBe(false)
  })

  it('全部含义都被标为不常考 → 回退为全部（fallbackAll=true）', () => {
    const result = derivationMeaningsOf(
      { meanings: WORD.meanings, rareMeaningIds: ['m1', 'm2', 'm3'] },
      { excludeRare: true },
    )
    expect(result.meanings).toHaveLength(3)
    expect(result.fallbackAll).toBe(true)
    expect(result.excluded).toBe(0)
  })

  it('没有 rareMeaningIds / 空数组 / 非法 id → 原样返回', () => {
    expect(derivationMeaningsOf({ meanings: WORD.meanings }).meanings).toHaveLength(3)
    expect(derivationMeaningsOf({ meanings: WORD.meanings, rareMeaningIds: [] }).meanings).toHaveLength(3)
    expect(
      derivationMeaningsOf({ meanings: WORD.meanings, rareMeaningIds: ['nope'] }, { excludeRare: true }).meanings,
    ).toHaveLength(3)
  })

  it('兼容 SessionWordMeaning（meaningId 而不是 id）', () => {
    const result = derivationMeaningsOf(
      {
        meanings: [
          { meaningId: 'a', cn: '甲' },
          { meaningId: 'b', cn: '乙' },
        ],
        rareMeaningIds: ['a'],
      },
      { excludeRare: true },
    )
    expect(result.meanings).toEqual([{ index: 2, cn: '乙' }])
  })

  it('空/缺省 word 不抛错', () => {
    expect(derivationMeaningsOf(null).meanings).toEqual([])
    expect(derivationMeaningsOf(undefined).meanings).toEqual([])
    expect(derivationMeaningsOf({ meanings: null }).meanings).toEqual([])
  })
})

describe('0.22.0 · 设置项默认值', () => {
  beforeEach(async () => {
    await resetDatabase()
  })

  it('derivation.excludeRareMeanings 默认 true，且可写 false 后读回', async () => {
    const before = await getSettings()
    expect(before['derivation.excludeRareMeanings']).toBe(true)
    await updateSettings({ 'derivation.excludeRareMeanings': false })
    expect((await getSettings())['derivation.excludeRareMeanings']).toBe(false)
    await updateSettings({ 'derivation.excludeRareMeanings': true })
    expect((await getSettings())['derivation.excludeRareMeanings']).toBe(true)
  })
})
