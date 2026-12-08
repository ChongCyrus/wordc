/**
 * 切换页面不应取消正在运行的生成任务（2026-12-08 用户报障）
 *
 * 现象：在词库高级筛选后的生成页切到「我的」，正在跑的任务被取消。
 * 根因：GeneratePage 卸载时无条件 abortRef.abort()，
 *      runner 捕获 abort 后把任务写成 'canceled'（不可续跑）。
 * 修复：卸载时先 pauseGenerationJob(id) 再 abort；
 *      runner 已有逻辑——job 状态为 paused 时 abort 后置 paused 而非 canceled。
 */
import { describe, expect, it } from 'vitest'
// @ts-expect-error 项目未装 @types/node；仅测试 node 环境读取源码
import { readFileSync } from 'node:fs'

const page = readFileSync('src/ui/decks/GeneratePage.tsx', 'utf8')
const runner = readFileSync('src/data/ai/generation-runner.ts', 'utf8')

describe('生成页卸载 → 暂停而非取消', () => {
  it('卸载副作用里先标记暂停', () => {
    const i = page.indexOf('2026-12-08 用户报障：在生成页切到')
    expect(i).toBeGreaterThan(-1)
    const block = page.slice(i, i + 800)
    expect(block).toContain('pauseGenerationJob(id)')
    expect(block).toContain('ctrl.abort()')
  })

  it('不再存在无条件 abort 的旧写法', () => {
    expect(page).not.toContain('useEffect(() => () => abortRef.current?.abort(), [])')
  })

  it('runner 保持「已 paused 时 abort 记为 paused」语义', () => {
    expect(runner).toContain("const pausedNow = latest?.status === 'paused'")
    expect(runner).toContain("pausedNow ? 'paused'")
  })

  it('pauseGenerationJob 从 data 层导出', async () => {
    const index = readFileSync('src/data/index.ts', 'utf8')
    expect(index).toContain('pauseGenerationJob')
  })
})
