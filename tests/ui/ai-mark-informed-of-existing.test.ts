/**
 * AI 标记不常考时必须知道「哪些义项已被标记」（2026-12-12 用户指出）
 *
 * 用户推演的风险：
 *   若 AI 不知道哪些已标记，它在「去冗余、选代表保留」时，
 *   可能恰好把**已被标记（已隐藏）**的那个当代表保留 → 写回取并集后
 *   该等价组全被标记、一个可见代表都不剩。
 */
import { describe, expect, it } from 'vitest'
// @ts-expect-error 项目未装 @types/node
import { readFileSync } from 'node:fs'
import { buildRareMeaningsUserPrompt } from '../../src/data/ai/prompts'

const page = readFileSync('src/ui/study/StudyPage.tsx', 'utf8')

describe('提示词把 marked 状态告诉 AI', () => {
  it('已标记义项在输入里带 marked:true，未标记的不带', () => {
    const text = buildRareMeaningsUserPrompt({
      word: 'anger',
      meanings: [
        { index: 1, cn: '愤怒' },
        { index: 2, cn: '义愤', marked: true },
      ],
    })
    expect(text).toContain('"marked":true')
    // 找出提示词里那段 JSON 数组行（以 [ 开头、包含 "index"）
    const line = text.split('\n').find((l) => l.trim().startsWith('[') && l.includes('"index"'))!
    const rows = JSON.parse(line) as Array<Record<string, unknown>>
    const marked = rows.filter((r) => r.marked === true)
    expect(marked).toHaveLength(1)
    expect(marked[0]!.index).toBe(2)
  })

  it('没有任何已标记时，不注入 marked 说明（避免噪声）', () => {
    const text = buildRareMeaningsUserPrompt({
      word: 'anger',
      meanings: [{ index: 1, cn: '愤怒' }],
    })
    expect(text).not.toContain('"marked":true')
    expect(text).not.toContain('当前已被标为不常考')
  })

  it('有已标记时，明确要求每组保留未标记代表', () => {
    const text = buildRareMeaningsUserPrompt({
      word: 'anger',
      meanings: [
        { index: 1, cn: '愤怒', marked: true },
        { index: 2, cn: '义愤' },
      ],
    })
    expect(text).toContain('当前已被标为不常考')
    expect(text).toContain('必须把该组一个未 marked 的义项留作可见代表')
  })
})

describe('调用点确实传入 marked', () => {
  it('StudyPage 用现有 rareMeaningIds 构造 markedIdSet', () => {
    expect(page).toContain('const markedIdSet = new Set(rareMeaningIds)')
    expect(page).toContain('markedIdSet.has(meaning.meaningId)')
  })
})

describe('硬兜底：不得把整词含义全部标记', () => {
  it('有防止全标的检查与回退', () => {
    expect(page).toContain('markedAfter.size >= totalMeanings')
    expect(page).toContain('已避免「')
    expect(page).toContain('保留第 ${keepIndex} 条可见')
  })
})
