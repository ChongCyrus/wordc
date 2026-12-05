/**
 * 一键完整流程「覆盖已有引申图」开关（2026-12-06 用户需求）
 *
 * 背景：用户发现设置里的「本义模式」对已有引申图的词不生效——
 * 因为一键流程第②步遇到已有内容会跳过（保护手工编辑）。
 * 用户要求：设置里可选是否覆盖。
 */
import { describe, expect, it } from 'vitest'
// @ts-expect-error 项目未装 @types/node；仅测试 node 环境读取源码
import { readFileSync } from 'node:fs'

const src = readFileSync('src/ui/study/StudyPage.tsx', 'utf8')

describe('一键流程覆盖开关', () => {
  it('跳过条件包含 overwrite 判断（不是无条件跳过）', () => {
    // 必须是 hasContent && !overwrite 才跳过
    expect(src).toContain('const overwrite = appSettings?.[\'derivation.pipelineOverwrite\'] === true')
    expect(src).toContain('if (hasContent && !overwrite)')
  })

  it('不允许再出现无条件 hasContent 跳过（防回归）', () => {
    expect(src).not.toMatch(/if \(hasContent\) \{\s*\n\s*generatedRootRef\.current = ncRootSourceOf/)
  })

  it('跳过提示里告知用户可在设置里允许覆盖', () => {
    expect(src).toContain('可在设置里允许覆盖')
  })

  it('默认值 false（保持旧行为，保护手工编辑）', async () => {
    const repo = readFileSync('src/data/settings.repo.ts', 'utf8')
    expect(repo).toContain("'derivation.pipelineOverwrite': false")
  })

  it('设置页有对应开关', () => {
    const page = readFileSync('src/ui/me/SettingsPage.tsx', 'utf8')
    expect(page).toContain('一键流程覆盖已有引申图')
    expect(page).toContain("'derivation.pipelineOverwrite'")
  })
})
