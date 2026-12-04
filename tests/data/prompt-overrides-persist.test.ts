/**
 * 提示词覆盖的持久化与缓存注入（2026-12-04）
 *
 * 锁：用户改了提示词后，无需重启，下一次 build*SystemPrompt 就能用到新值。
 * 路径：updateSettings → getSettings（唯一读取出口）→ setPromptOverridesCache → promptSlot
 */
import './test-utils'
import { beforeEach, describe, expect, it } from 'vitest'
import { getSettings, updateSettings } from '../../src/data/settings.repo'
import { getPromptOverridesCache, setPromptOverridesCache, slotStorageKey } from '../../src/data/ai/prompt-slots'
import { buildSystemPrompt } from '../../src/data/ai/prompts'

beforeEach(() => setPromptOverridesCache('{}'))

describe('提示词覆盖：设置写入后缓存即时生效', () => {
  it('updateSettings 后，缓存与 prompt 都反映新值', async () => {
    const key = slotStorageKey('basic', 'role')
    await updateSettings({ 'ai.promptOverrides': JSON.stringify({ [key]: '你是我的专属编辑。' }) })

    // 缓存已被 getSettings 刷新
    expect(getPromptOverridesCache()[key]).toBe('你是我的专属编辑。')
    // prompt 实际内容已变
    expect(buildSystemPrompt()).toContain('你是我的专属编辑。')
  })

  it('清空 overrides 后回退默认', async () => {
    const key = slotStorageKey('basic', 'role')
    await updateSettings({ 'ai.promptOverrides': JSON.stringify({ [key]: '临时改动' }) })
    expect(buildSystemPrompt()).toContain('临时改动')

    await updateSettings({ 'ai.promptOverrides': '{}' })
    expect(buildSystemPrompt()).not.toContain('临时改动')
    expect(buildSystemPrompt()).toContain('你是英语学习内容编辑')
  })

  it('非法 JSON 不会让 prompt 崩，回退默认', async () => {
    await updateSettings({ 'ai.promptOverrides': 'not-json' })
    const settings = await getSettings()
    expect(settings['ai.promptOverrides']).toBe('not-json')
    // 缓存解析失败 → 空对象 → 用默认
    expect(getPromptOverridesCache()).toEqual({})
    expect(buildSystemPrompt()).toContain('你是英语学习内容编辑')
  })
})
