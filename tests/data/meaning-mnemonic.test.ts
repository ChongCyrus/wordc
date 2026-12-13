/**
 * AI 含义助记（2026-12-13 用户需求）
 *
 * 用户明确要求：
 * 1) 主要方法是谐音等「奇技淫巧」；
 * 2) 必须能「单词 → 助记锚点 → 含义」两段联想；
 * 3) 不要拉丁/希腊、词源助记；
 * 4) 提示词关键片段要能在「我的 → 设置」里改。
 */
import './test-utils'
import { describe, expect, it } from 'vitest'
import {
  buildMeaningMnemonicSystemPrompt,
  buildMeaningMnemonicUserPrompt,
  generateMeaningMnemonic,
  looksEtymological,
} from '../../src/data'
import { PROMPT_SCENES, parsePromptOverrides, slotStorageKey } from '../../src/data/ai/prompt-slots'

describe('提示词约束（用户硬性要求）', () => {
  const sys = buildMeaningMnemonicSystemPrompt()

  it('要求两段联想链：单词→锚点、锚点→含义', () => {
    expect(sys).toContain('第 1 段')
    expect(sys).toContain('第 2 段')
    expect(sys).toContain('锚点')
  })

  it('明确禁止词源/拉丁/希腊', () => {
    expect(sys).toContain('禁止使用拉丁语/希腊语')
    expect(sys).toContain('词源')
  })

  it('要求宁可返回空也不要硬凑', () => {
    expect(sys).toContain('返回空字符串')
  })

  it('要求只输出 JSON', () => {
    expect(sys).toContain('{"mnemonic":"string"}')
  })

  it('把目标含义与其它含义分开传，避免串义', () => {
    const user = buildMeaningMnemonicUserPrompt({
      word: 'clip',
      meaningCn: '剪、修剪',
      pos: 'v',
      otherMeanings: ['夹子', '片段'],
    })
    expect(user).toContain('clip')
    expect(user).toContain('剪、修剪')
    expect(user).toContain('夹子')
    expect(user).toContain('只针对「目标含义」')
  })
})

describe('词源式助记拦截', () => {
  it('命中拉丁/希腊/词源等措辞', () => {
    expect(looksEtymological('源自拉丁语 clippa，本义为剪')).toBe(true)
    expect(looksEtymological('来自古英语 clyppan')).toBe(true)
    expect(looksEtymological('词源是 clip')).toBe(true)
  })

  it('纯谐音/联想不误伤', () => {
    expect(looksEtymological('clip 读作「克立普」，想象用剪刀「克」一下把纸剪立')).toBe(false)
    expect(looksEtymological('把 clip 想成夹子夹住纸张')).toBe(false)
  })
})

describe('AI 生成（假 provider）', () => {
  const config = {
    provider: 'deepseek',
    baseUrl: 'https://example.invalid',
    model: 'deepseek-chat',
    apiKey: 'k',
    maxCostPerRun: 0,
    jsonMode: true,
  } as never

  function fakeProvider(text: string) {
    return {
      id: 'deepseek',
      async chat() {
        return { text, usage: { inputTokens: 10, outputTokens: 10 } } as never
      },
    } as never
  }

  it('正常返回助记文本', async () => {
    const r = await generateMeaningMnemonic(
      { word: 'clip', meaningCn: '剪、修剪' },
      config,
      { provider: fakeProvider('{"mnemonic":"clip 听起来像「克利普」，想象剪刀「克利」一声把纸剪下"}') },
    )
    expect(r.mnemonic).toContain('剪')
    expect(r.promptVersion).toBe('v1.0-meaning-mnemonic')
  })

  it('模型返回空助记是合法结果（不报错）', async () => {
    const r = await generateMeaningMnemonic({ word: 'x', meaningCn: 'y' }, config, {
      provider: fakeProvider('{"mnemonic":""}'),
    })
    expect(r.mnemonic).toBe('')
  })

  it('非 JSON 抛 AI_FORMAT', async () => {
    await expect(
      generateMeaningMnemonic({ word: 'x', meaningCn: 'y' }, config, {
        provider: fakeProvider('not json'),
      }),
    ).rejects.toThrow()
  })

  it('超长助记被拒', async () => {
    await expect(
      generateMeaningMnemonic({ word: 'x', meaningCn: 'y' }, config, {
        provider: fakeProvider(JSON.stringify({ mnemonic: 'a'.repeat(300) })),
      }),
    ).rejects.toThrow()
  })
})

describe('提示词可在设置里自定义', () => {
  it('已注册 meaningMnemonic 场景，含 role/principle 两段', () => {
    const scene = (PROMPT_SCENES as Array<{ key: string; slots: Array<{ key: string }> }>).find(
      (s) => s.key === 'meaningMnemonic',
    )
    expect(scene).toBeTruthy()
    expect(scene!.slots.map((s) => s.key)).toEqual(['role', 'principle'])
  })

  it('override 存到 <scene>.<slot> 键，可被 promptSlot 读取', () => {
    expect(slotStorageKey('meaningMnemonic', 'role')).toBe('meaningMnemonic.role')
    const overrides = parsePromptOverrides(
      JSON.stringify({ 'meaningMnemonic.role': '自定义角色段', 'meaningMnemonic.principle': '自定义原则段' }),
    )
    expect(overrides['meaningMnemonic.role']).toBe('自定义角色段')
  })
})
