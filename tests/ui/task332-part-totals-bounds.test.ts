/**
 * task-332：只记词根缀模式的加权次数必须跟随设置里的 min/max/k。
 *
 * bug：`RootAffixStage` 原来把上界硬编码成 10，设置 max=20 也不生效。
 *
 * 覆盖：
 *   A. clampPartTotal 真值表（默认 {1,10} 兼容；max=20/5 生效；base 越界收敛）
 *   B. 真实 data 层：getPartTotals(..., weightedSettingsFromSettings(settings)) 的
 *      f=1（最不熟）part 在 max=20 时能到 20、max=5 时上限 5
 *   C. 渲染：RootAffixStage 输出 x/N 的 N 跟随传入边界
 */
import 'fake-indexeddb/auto'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  DEFAULT_WEIGHTED_MEMORY_SETTINGS,
  weightedSettingsFromSettings,
} from '../../src/core'
import {
  buildRootAffixMappings,
  createDeck,
  getDb,
  getPartTotals,
  recordPartClick,
  recordPartEncounters,
  resetDatabase,
  saveRootEtymology,
  updateSettings,
} from '../../src/data'
import {
  DEFAULT_WEIGHTED_BOUNDS,
  RootAffixStage,
  clampPartTotal,
} from '../../src/ui/study/components/RootAffixStage'

const PARTS = [
  { type: 'prefix' as const, text: 'pan-', meaning: '全部' },
  { type: 'root' as const, text: 'orama', meaning: '景象' },
]

describe('task-332 · clampPartTotal（纯函数）', () => {
  it('默认边界 1–10，保持旧行为', () => {
    expect(DEFAULT_WEIGHTED_BOUNDS).toEqual({ min: 1, max: 10 })
    expect(clampPartTotal(20, 3)).toBe(10)
    expect(clampPartTotal(10, 3)).toBe(10)
    expect(clampPartTotal(3, 3)).toBe(3)
    expect(clampPartTotal(0, 3)).toBe(1)
  })

  it('max=20 时能到 20；max=5 时上限 5', () => {
    expect(clampPartTotal(20, 3, { min: 1, max: 20 })).toBe(20)
    expect(clampPartTotal(99, 3, { min: 1, max: 20 })).toBe(20)
    expect(clampPartTotal(99, 3, { min: 1, max: 5 })).toBe(5)
    expect(clampPartTotal(5, 3, { min: 1, max: 5 })).toBe(5)
    // min 也生效
    expect(clampPartTotal(0, 3, { min: 2, max: 20 })).toBe(2)
  })

  it('缺失/非法值回退 baseTotal，再按边界收敛', () => {
    expect(clampPartTotal(undefined, 3, { min: 1, max: 20 })).toBe(3)
    expect(clampPartTotal(Number.NaN, 3, { min: 1, max: 20 })).toBe(3)
    expect(clampPartTotal(undefined, 30, { min: 1, max: 20 })).toBe(20)
    // 非法 bounds 回退默认
    expect(clampPartTotal(99, 3, { min: Number.NaN, max: Number.NaN })).toBe(10)
  })
})

describe('task-332 · 真实 data 层：part 加权次数跟随设置', () => {
  beforeEach(async () => {
    await resetDatabase()
  })

  async function setupWord() {
    const deck = await createDeck({
      name: 'part-totals',
      words: [{ headword: 'panorama', meanings: [{ cn: '全景' }] }],
    })
    await updateSettings({ 'data.selectedDeckId': deck.id })
    const word = (await getDb().words.where('deckId').equals(deck.id).toArray())[0]!
    await saveRootEtymology(word.id, { parts: PARTS, composition: 'pan + orama' }, { source: 'manual' })
    return word
  }

  /** 把某 part 做成 f=1（最不熟）：先记 encounter，再点满 clicks */
  async function makeFullyUnfamiliar(wordId: string, part: (typeof PARTS)[number]) {
    await recordPartEncounters(wordId, [part])
    await recordPartClick(wordId, part)
  }

  it('max=20：最不熟 part 能到 20（不再被硬编码 10 截断）', async () => {
    const word = await setupWord()
    await makeFullyUnfamiliar(word.id, PARTS[0]!)
    const settings = { 'memory.weightedMin': 1, 'memory.weightedMax': 20, 'memory.weightedK': 1 }
    const totals = await getPartTotals(word.id, 3, weightedSettingsFromSettings(settings))
    expect(totals['prefix:pan']).toBe(20)
    // 另一个 part（无 clicks，f=0）落到下界
    expect(totals['root:orama']).toBe(1)
  })

  it('max=5：同一条最不熟 part 上限变 5', async () => {
    const word = await setupWord()
    await makeFullyUnfamiliar(word.id, PARTS[0]!)
    const settings = { 'memory.weightedMin': 1, 'memory.weightedMax': 5, 'memory.weightedK': 1 }
    const totals = await getPartTotals(word.id, 3, weightedSettingsFromSettings(settings))
    expect(totals['prefix:pan']).toBe(5)
  })

  it('默认设置仍是 1–10（不回归）', async () => {
    const word = await setupWord()
    await makeFullyUnfamiliar(word.id, PARTS[0]!)
    const totals = await getPartTotals(word.id, 3, DEFAULT_WEIGHTED_MEMORY_SETTINGS)
    expect(totals['prefix:pan']).toBe(10)
    // 不传 settings 时与显式默认一致
    expect(await getPartTotals(word.id, 3)).toEqual(totals)
  })

  it('渲染：RootAffixStage 的 N 跟随传入 weightedBounds', async () => {
    const word = await setupWord()
    await makeFullyUnfamiliar(word.id, PARTS[0]!)
    const settings = { 'memory.weightedMin': 1, 'memory.weightedMax': 20, 'memory.weightedK': 1 }
    const normalized = weightedSettingsFromSettings(settings)
    const totals = await getPartTotals(word.id, 3, normalized)
    // 必须重新读词：saveRootEtymology 只更新库里的 word overlay
    const fresh = (await getDb().words.get(word.id))!
    expect(fresh.rootEtymology?.parts?.length).toBe(2)
    const mapping = buildRootAffixMappings(
      { headword: fresh.headword, rootEtymology: fresh.rootEtymology },
      { deckWords: [], limit: 3 },
    )
    expect(mapping?.ok).toBe(true)

    const unfam = { 'prefix:pan': 1, 'root:orama': 0 }
    const htmlWithBounds = renderToStaticMarkup(
      createElement(RootAffixStage, {
        mapping: mapping!,
        partTotals: totals,
        baseTotal: 3,
        partUnfamiliarity: unfam,
        weightedBounds: { min: normalized.minRepeats, max: normalized.maxRepeats },
        threeTapRecall: false,
      }),
    )
    // 第一张卡 = 最不熟 prefix，total=20（进度 0/20 + 20 个点）
    expect(htmlWithBounds).toContain('0 / 20')
    expect(htmlWithBounds.match(/class="wc-dot"/g)?.length).toBe(20)

    const htmlDefault = renderToStaticMarkup(
      createElement(RootAffixStage, {
        mapping: mapping!,
        partTotals: totals,
        baseTotal: 3,
        partUnfamiliarity: unfam,
        threeTapRecall: false,
      }),
    )
    // 不传 bounds → 回退 1–10
    expect(htmlDefault).toContain('0 / 10')
    expect(htmlDefault.match(/class="wc-dot"/g)?.length).toBe(10)
  })
})
