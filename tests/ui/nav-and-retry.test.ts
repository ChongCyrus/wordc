/**
 * 2026-12-08 用户报障四项：
 *  ① 失败项可重试
 *  ② AI 超时可设置
 *  ③ 高级筛选页切导航后能恢复
 *  ④ 子页返回键回上一层而非「我的」首页
 */
import { describe, expect, it } from 'vitest'
// @ts-expect-error 项目未装 @types/node；仅测试 node 环境读取源码
import { readFileSync } from 'node:fs'

describe('① 失败项重试', () => {
  const jobs = readFileSync('src/data/generation-jobs.ts', 'utf8')
  const detail = readFileSync('src/ui/me/GenerationJobDetail.tsx', 'utf8')

  it('提供 prepareRetryFailedGenerationJob：在原任务内重试（不新建任务）', () => {
    // 2026-12-08 用户要求：重试回到原任务，不再新建
    expect(jobs).toContain('export async function prepareRetryFailedGenerationJob')
    expect(jobs).toContain('failedWordIds')
    expect(jobs).not.toContain('export async function retryFailedGenerationJob')
  })

  it('没有失败项时报错而不是建空任务', () => {
    expect(jobs).toContain("throw new Error('该任务没有失败项')")
  })

  it('旧任务缺目标快照时给出可操作提示', () => {
    expect(jobs).toContain('该任务缺少目标快照')
  })

  it('详情页有「重试失败」按钮，且仅在失败数 > 0 时显示', () => {
    expect(detail).toContain('重试失败')
    expect(detail).toContain('counts.failed > 0')
  })
})

describe('② AI 超时可设置', () => {
  const repo = readFileSync('src/data/settings.repo.ts', 'utf8')
  const settings = readFileSync('src/data/ai/settings.ts', 'utf8')
  const ui = readFileSync('src/ui/me/AiSettingsSection.tsx', 'utf8')

  it('设置项存在且有范围限制（10s–600s）', () => {
    expect(repo).toContain("'ai.timeoutMs'")
    expect(repo).toContain('min: 10_000, max: 600_000')
  })

  it('读取时不再硬编码 60_000', () => {
    expect(settings).toContain("pickNumber(s['ai.timeoutMs'], 60_000, 10_000, 600_000)")
  })

  it('保存时持久化该字段', () => {
    expect(settings).toContain("next['ai.timeoutMs'] = cfg.timeoutMs")
  })

  it('设置页有「请求超时」输入（按秒展示）', () => {
    expect(ui).toContain('请求超时')
    expect(ui).toContain('timeoutMs')
  })
})

describe('③ 高级筛选页切导航后恢复', () => {
  const page = readFileSync('src/ui/decks/AdvancedFilterPage.tsx', 'utf8')

  it('存在自动草稿 key（与既有 action stash 分开）', () => {
    expect(page).toContain('momo:filterPageDraft:')
    expect(page).toContain('draftKey')
  })

  it('条件变化即写草稿', () => {
    expect(page).toContain('window.sessionStorage.setItem(\n        draftKey,')
  })

  it('进入页面时静默恢复（不依赖 ?restore=1）', () => {
    expect(page).toContain('draftRestoredRef')
    expect(page).toContain("if (searchParams.get('restore') === '1') return")
  })
})

describe('④ 子页返回键按设计层级回上一层', () => {
  const shell = readFileSync('src/ui/components/PageShell.tsx', 'utf8')

  it('用 parentPathOf 推导设计父级，不再用 navigate(-1)', () => {
    expect(shell).toContain('parentPathOf(location.pathname)')
    // 剥掉注释后断言代码里没有时间回退
    const code = shell.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    expect(code).not.toContain('navigate(-1)')
  })

  it('推导不出时才回落 backTo', () => {
    expect(shell).toContain('const target = parent ?? backTo')
  })
})
