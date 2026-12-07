/**
 * 「AI 标记不常考」判定原则文本（2026-12-07 用户指定，要求一字不落）
 */
import { describe, expect, it } from 'vitest'
import { PROMPT_SCENES, setPromptOverridesCache } from '../../src/data/ai/prompt-slots'

const EXPECTED =
  '1) **没有就不标，不要为标而标**；全部常用/正式/教材常考 → 对应数组输出空。\n' +
  '2) 只按下述来标记，**一定要自己想好了、想全了再标记（重要），尤其是仔细检查，确保未标记的含义们中不存在语义重复/语义冗余/语义几乎等价/语义几乎可平替的两个含义（例如不要同时存在 “义愤，愤慨，愤愤不平”，不要同时存在“必要，不可缺少”，......，只保留一个即可）！！！**：\n' +
  '- 标记考研阅读中几乎不会出现的意思。（重点）\n' +
  '- **标记所给意思中冗余的、含义非常接近/等价（即几乎可以平替）的意思**。（重点）\n' +
  '\n' +
  '使得对于应对考研，我只记忆你不标记的那些即可。'


function principleDefault(sceneKey: string): string {
  const scene = PROMPT_SCENES.find((s) => s.key === sceneKey)
  const slot = scene?.slots.find((s) => s.key === 'principle')
  return slot?.defaultValue ?? ''
}

describe('rareMeanings 判定原则：用户指定原文', () => {
  it('「AI 标记不常考（只标含义）」逐字一致', () => {
    setPromptOverridesCache('{}')
    expect(principleDefault('rareMeanings')).toBe(EXPECTED)
  })

  it('「AI 标记不常考（含义 + 本义）」逐字一致', () => {
    setPromptOverridesCache('{}')
    expect(principleDefault('rareMeaningsCore')).toBe(EXPECTED)
  })

  it('包含两条重点与收尾句（防漏行）', () => {
    const t = principleDefault('rareMeanings')
    expect(t).toContain('标记考研阅读中几乎不会出现的意思。（重点）')
    expect(t).toContain('几乎可以平替')
    expect(t).toContain('我只记忆你不标记的那些即可')
    // 旧的「不要标/可标」三段式必须已被替换
    expect(t).not.toContain('3) 可标：')
  })
})
