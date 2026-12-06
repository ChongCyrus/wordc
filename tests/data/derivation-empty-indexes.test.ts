/**
 * 引申图 lines 允许空 meaningIndexes（2026-12-06 用户报障）
 *
 * 现象：标记不常考后，AI 生成引申图频繁报
 *   「lines[0] meaningIndexes 必须是非空数组」
 *   但用户确认未标记不常考的本义和含义都非空。
 *
 * 根因：含义集合会排除不常考 c（derivationMeaningsOf），但 index 保留原始序号；
 * 本义集合此前不排除。两套输入口径不一致，AI 对「某条 text 行对应的 c 已被排除」
 * 只能填 []，而校验把 [] 判成格式错误。
 */
import { describe, expect, it } from 'vitest'
import { validateDerivationMapDraft } from '../../src/data/ai/derivation-map'
import { buildDerivationMapUserPrompt } from '../../src/data/ai/prompts'

const base = {
  rootLabel: '按比例可算',
  text: '本义/核心义：拉丁 ratio（计算）+ -al → 按比例可算\n- 抽象层级为思想 → [adj.] 合理的',
  mermaid: 'mindmap\n  root((按比例可算))\n    思想\n      合理的',
}

describe('lines 空 meaningIndexes 合法', () => {
  it('空数组不再抛错（原报障的直接根因）', () => {
    const draft = validateDerivationMapDraft({
      ...base,
      lines: [{ text: '抽象层级为思想 → [adj.] 合理的', meaningIndexes: [] }],
    })
    expect(draft.lines).toHaveLength(1)
    expect(draft.lines![0]!.meaningIndexes).toEqual([])
  })

  it('非数组仍然报错（防放松过度）', () => {
    expect(() =>
      validateDerivationMapDraft({ ...base, lines: [{ text: 'x', meaningIndexes: '1' }] }),
    ).toThrow(/必须是数组/)
  })

  it('非法值（0 / 负数 / 小数 / 字符串）仍报错', () => {
    for (const bad of [[0], [-1], [1.5], ['1']]) {
      expect(() =>
        validateDerivationMapDraft({ ...base, lines: [{ text: 'x', meaningIndexes: bad }] }),
      ).toThrow(/正整数/)
    }
  })

  it('正常数组仍被接受并可去重', () => {
    const draft = validateDerivationMapDraft({
      ...base,
      lines: [{ text: '抽象层级为思想 → [adj.] 合理的', meaningIndexes: [2, 2, 3] }],
    })
    expect(draft.lines![0]!.meaningIndexes).toEqual([2, 3])
  })
})

describe('prompt 说明 index 可能不连续 + 允许空数组', () => {
  const prompt = () =>
    buildDerivationMapUserPrompt({
      word: 'rational',
      meanings: [{ index: 2, cn: '合理的', pos: 'adj.' }],
      coreSenses: [{ index: 1, label: '理性的' }],
      sourceSet: 'coreSenses',
    })

  it('明确告知 meanings 的 index 可能不连续', () => {
    expect(prompt()).toContain('可能不连续')
  })

  it('明确允许空数组且要求不得编造 index', () => {
    const p = prompt()
    expect(p).toContain('空数组 []')
    expect(p).toContain('不要编造 index')
  })
})
