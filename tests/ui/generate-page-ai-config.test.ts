/**
 * 生成前页可直接设置模型名与思考强度（2026-12-08 用户需求）
 *
 * 背景：用户在词库高级筛选页发起「统一生成」，但如果模型配错/不支持思考，
 * 只能回设置页改，且不知道当前用的是哪个模型。
 */
import { describe, expect, it } from 'vitest'
// @ts-expect-error 项目未装 @types/node；仅测试 node 环境读取源码
import { readFileSync } from 'node:fs'

const page = readFileSync('src/ui/decks/GeneratePage.tsx', 'utf8')

describe('生成页 AI 配置入口', () => {
  it('提供模型覆盖输入（空=跟随设置）', () => {
    expect(page).toContain('模型（空=跟随设置）')
    expect(page).toContain('modelOverride')
  })

  it('提供思考强度选择，默认跟随设置', () => {
    expect(page).toContain('思考强度')
    expect(page).toContain('跟随设置')
    for (const v of ['high', 'max', 'low', 'off']) {
      expect(page).toContain(`value="${v}"`)
    }
  })

  it("'default' 不传 thinking 参数（回退旧行为，避免再触发 P0）", () => {
    expect(page).toContain("thinkingOverride !== 'default' ? { thinking: thinkingOverride } : {}")
  })

  it('覆盖值真正作用到本次运行配置', () => {
    expect(page).toContain('const effectiveConfig = {')
    expect(page).toContain('config: effectiveConfig')
  })

  it('提示说明「模型不支持时会自动忽略」', () => {
    expect(page).toContain('当前模型不支持时会自动忽略')
  })

  it('载入全局设置用于展示当前值', () => {
    expect(page).toContain('setGlobalAi(')
  })
})
