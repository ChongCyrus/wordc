/**
 * AI 思考强度（2026-12-08 用户需求）
 *
 * 背景：用户反馈「标记不常考」总是漏标近义冗余含义。
 * 查到两处原因：①prompt 缺少「仔细检查语义重复」的指令；
 * ②请求体完全没有 thinking/reasoning_effort 参数。
 */
import { describe, expect, it } from 'vitest'
// @ts-expect-error 项目未装 @types/node；仅测试 node 环境读取源码
import { readFileSync } from 'node:fs'
import { createLlmProvider } from '../../src/data/ai/provider'
import type { AiConfig } from '../../src/data/ai/types'
import { buildRareMeaningsSystemPrompt } from '../../src/data/ai/prompts'
import { PROMPT_SCENES, setPromptOverridesCache } from '../../src/data/ai/prompt-slots'

const baseCfg: AiConfig = {
  provider: 'deepseek',
  baseUrl: 'https://api.deepseek.com',
  model: 'deepseek-v4-pro',
  apiKey: 'sk-test',
  transport: 'auto',
  batchSize: 20,
  maxCostPerRun: 3,
}

/** 跑一次 chat，捕获实际请求体 */
async function capturePayload(cfg: Partial<AiConfig>): Promise<Record<string, unknown>> {
  let captured: Record<string, unknown> = {}
  const http = {
    async send(req: { body?: string }) {
      captured = JSON.parse(req.body ?? '{}') as Record<string, unknown>
      return {
        status: 200,
        text: JSON.stringify({
          choices: [{ message: { content: '{"rareMeaningIndexes":[]}' } }],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        }),
      }
    },
  }
  const provider = createLlmProvider({ http: http as never })
  await provider.chat(
    { messages: [{ role: 'user', content: 'x' }] },
    { ...baseCfg, ...cfg },
    new AbortController().signal,
  )
  return captured
}

describe('思考强度参数', () => {
  it('thinking=high 时发 thinking.enabled + reasoning_effort=high', async () => {
    const p = await capturePayload({ thinking: 'high' })
    expect(p.thinking).toEqual({ type: 'enabled' })
    expect(p.reasoning_effort).toBe('high')
  })

  it('thinking=off 时发 disabled + none，并保留 temperature', async () => {
    const p = await capturePayload({ thinking: 'off' })
    expect(p.thinking).toEqual({ type: 'disabled' })
    expect(p.reasoning_effort).toBe('none')
    expect(p.temperature).toBeDefined()
  })

  it('思考开启时剥离 temperature（避免与思考模式冲突）', async () => {
    const p = await capturePayload({ thinking: 'max' })
    expect(p.temperature).toBeUndefined()
    expect(p.reasoning_effort).toBe('max')
  })

  it('未设置 thinking 时不发任何思考参数（由服务端默认）', async () => {
    const p = await capturePayload({})
    expect(p.thinking).toBeUndefined()
    expect(p.reasoning_effort).toBeUndefined()
    expect(p.temperature).toBeDefined()
  })

  it('仍保留 model / messages / stream / response_format', async () => {
    const p = await capturePayload({ thinking: 'low' })
    expect(p.model).toBe('deepseek-v4-pro')
    expect(p.stream).toBe(false)
    expect(p.response_format).toEqual({ type: 'json_object' })
  })
})

describe('判定原则文本包含「仔细检查语义重复」要求', () => {
  it('两个场景都含用户新加的检查指令', () => {
    setPromptOverridesCache('{}')
    for (const key of ['rareMeanings', 'rareMeaningsCore']) {
      const scene = PROMPT_SCENES.find((s) => s.key === key)
      const text = scene?.slots.find((s) => s.key === 'principle')?.defaultValue ?? ''
      expect(text, `${key} 缺少检查指令`).toContain('尤其是仔细检查')
      expect(text).toContain('语义重复/语义冗余/语义几乎等价/语义几乎可平替')
      expect(text).toContain('义愤，愤慨，愤愤不平')
      expect(text).toContain('必要，不可缺少')
      expect(text).toContain('只保留一个即可')
    }
  })

  it('产物 prompt 里也能看到该指令', () => {
    setPromptOverridesCache('{}')
    expect(buildRareMeaningsSystemPrompt(false)).toContain('尤其是仔细检查')
    expect(buildRareMeaningsSystemPrompt(true)).toContain('尤其是仔细检查')
  })
})

describe('P0 回归：thinking 参数必须按模型能力发送（2026-12-08 事故）', () => {
  /*
   * 事故经过：默认 ai.thinking='high' 并无条件发送 thinking 参数，
   * 而默认模型 deepseek-chat 不支持 → 所有 AI 请求失败（AI_UNKNOWN）。
   * 修复：provider 按 modelSupportsThinking 白名单决定是否发送。
   */
  it('deepseek-chat（不支持）即使设了 high 也不发送 thinking', async () => {
    const p = await capturePayload({ model: 'deepseek-chat', thinking: 'high' })
    expect(p.thinking).toBeUndefined()
    expect(p.reasoning_effort).toBeUndefined()
    // 且应保留 temperature（非思考模式）
    expect(p.temperature).toBeDefined()
  })

  it('deepseek-v4-pro（支持）设 high 时正常发送', async () => {
    const p = await capturePayload({ model: 'deepseek-v4-pro', thinking: 'high' })
    expect(p.thinking).toEqual({ type: 'enabled' })
    expect(p.reasoning_effort).toBe('high')
  })

  it('deepseek-flash（支持）设 max 时正常发送', async () => {
    const p = await capturePayload({ model: 'deepseek-flash', thinking: 'max' })
    expect(p.thinking).toEqual({ type: 'enabled' })
    expect(p.reasoning_effort).toBe('max')
  })

  it('默认设置值为 default（不发送任何思考参数）', () => {
    const repo = readFileSync('src/data/settings.repo.ts', 'utf8')
    expect(repo).toContain("'ai.thinking': 'default'")
  })

  it('modelSupportsThinking 覆盖关键模型', async () => {
    const { modelSupportsThinking } = await import('../../src/data/ai/provider')
    expect(modelSupportsThinking('deepseek-chat')).toBe(false)
    expect(modelSupportsThinking('deepseek-v4-pro')).toBe(true)
    expect(modelSupportsThinking('deepseek-flash')).toBe(true)
    expect(modelSupportsThinking('deepseek-reasoner')).toBe(true)
    expect(modelSupportsThinking('')).toBe(false)
  })
})
