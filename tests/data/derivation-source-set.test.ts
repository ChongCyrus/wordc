/**
 * 引申图生成依据切换（2026-12-06 用户需求）
 * 设置 derivation.sourceSet: 'meanings'（默认）| 'coreSenses'
 */
import { describe, expect, it } from 'vitest'
import { buildDerivationMapUserPrompt } from '../../src/data/ai/prompts'

const MEANINGS = [
  { index: 1, cn: '分派安置', pos: 'n.' },
  { index: 2, cn: '分配', pos: 'v.' },
]
const CORES = [
  { index: 1, label: '安置', gloss: '使到某处' },
  { index: 2, label: '分派', gloss: '按份给出' },
]

describe('buildDerivationMapUserPrompt：两套输入集合', () => {
  it('默认（meanings）不发 coreSenses 段', () => {
    const p = buildDerivationMapUserPrompt({ word: 'allocate', meanings: MEANINGS })
    expect(p).toContain('word = allocate')
    expect(p).toContain('meanings（全部 c')
    expect(p).not.toContain('coreSenses（全部本义')
    expect(p).not.toContain('本次以「本义集合」')
  })

  it('coreSenses 模式：发本义 + 明确以本义为生成依据', () => {
    const p = buildDerivationMapUserPrompt({
      word: 'allocate',
      meanings: MEANINGS,
      coreSenses: CORES,
      sourceSet: 'coreSenses',
    })
    expect(p).toContain('【本次以「本义集合」为生成依据】')
    expect(p).toContain('coreSenses（全部本义；index 从 1 起）')
    expect(p).toContain('安置')
    expect(p).toContain('分派')
    // 仍要保留含义集合用于映射
    expect(p).toContain('meanings（可用于映射的中文含义 c')
    expect(p).toContain('从 coreSenses 归纳生成元')
  })

  it('coreSenses 模式要求 lines 的 index 来自 meanings 而非 coreSenses', () => {
    const p = buildDerivationMapUserPrompt({
      word: 'allocate', meanings: MEANINGS, coreSenses: CORES, sourceSet: 'coreSenses',
    })
    expect(p).toContain('索引来自上面 meanings，不是 coreSenses')
  })

  it('sourceSet=coreSenses 但没给 coreSenses 时回退含义集合', () => {
    const p = buildDerivationMapUserPrompt({ word: 'allocate', meanings: MEANINGS, sourceSet: 'coreSenses' })
    expect(p).not.toContain('本次以「本义集合」')
    expect(p).toContain('meanings（全部 c')
  })

  it('coreSenses 为空数组时也回退', () => {
    const p = buildDerivationMapUserPrompt({
      word: 'allocate', meanings: MEANINGS, coreSenses: [], sourceSet: 'coreSenses',
    })
    expect(p).not.toContain('本次以「本义集合」')
  })
})

describe('本义模式：图终点必须是本义（2026-12-06 用户反馈）', () => {
  const prompt = () =>
    buildDerivationMapUserPrompt({
      word: 'ventilate', meanings: MEANINGS, coreSenses: CORES, sourceSet: 'coreSenses',
    })

  it('明确要求叶子节点是本义，不是含义 c', () => {
    const p = prompt()
    expect(p).toContain('图的终点（叶子节点）必须是本义集合里的本义，不是中文含义 c')
    expect(p).toContain('错误结构（禁止）')
  })

  it('中间层明确为「依据」类过路节点', () => {
    const p = prompt()
    expect(p).toContain('中间层 = 区分的依据')
    expect(p).toContain('过路节点')
  })

  it('给出正确/错误结构对照（禁止把【v.】含义当叶子）', () => {
    const p = prompt()
    expect(p).toContain('【v.】使通风')
    expect(p).toContain('是含义，不是本义')
  })

  it('叶子必须能对应到 coreSenses（label 一致或「本义N」）', () => {
    const p = prompt()
    expect(p).toContain('必须能对应到 coreSenses 中的某一项')
    expect(p).toContain('本义N')
  })

  it('不可省略推不出的本义，需在父层写明阻碍', () => {
    const p = prompt()
    expect(p).toContain('不得省略')
  })

  it('mermaid 与 text 结构不必镜像（各自表达重点不同）', () => {
    const p = prompt()
    expect(p).toContain('mermaid 图与 text 结构不必逐层镜像')
  })
})
