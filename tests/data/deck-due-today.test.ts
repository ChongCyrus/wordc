/**
 * 词库到期数口径修复（2026-12-08 用户报障）
 *
 * 现象：今日复习全部完成，词库卡片仍显示「今天到期 45 个」。
 * 根因：dueCount 用 isDue(state, now)，包含今天已复习过的词
 *      （当天非首次反馈不改 dueAt，或 dueAt 仍是今天早些时候）。
 * 修复：新增 dueTodayCount（排除今天已复习），UI 改用它。
 */
import { describe, expect, it } from 'vitest'
// @ts-expect-error 项目未装 @types/node；仅测试 node 环境读取源码
import { readFileSync } from 'node:fs'

const repo = readFileSync('src/data/decks.repo.ts', 'utf8')

describe('getDeckProgress 到期口径', () => {
  it('保留物理到期数 dueCount', () => {
    expect(repo).toContain('dueCount,')
  })

  it('新增 dueTodayCount 且排除今日已复习', () => {
    expect(repo).toContain('dueTodayCount')
    expect(repo).toContain('reviewedTodayIds')
    // 2026-12-08 性能优化后：reviewedTodayIds 可能为 null（无到期词时不查日志）
    expect(repo).toContain('if (!reviewedTodayIds || !reviewedTodayIds.has(state.wordId)) dueTodayCount += 1')
  })

  it('用 reviewLogs 统计今日已复习集合（含 longTermUpdate 与 corrected 过滤）', () => {
    expect(repo).toContain('startOfLocalDay(now)')
    // 性能：无到期词时不查日志
    expect(repo).toContain('if (dueCount0 > 0)')
    expect(repo).toContain('log.longTermUpdate')
    expect(repo).toContain('corrected')
  })

  it('接口声明了新字段', () => {
    expect(repo).toContain('dueTodayCount: number')
  })
})

describe('UI 改用今日口径', () => {
  const home = readFileSync('src/ui/home/HomePage.tsx', 'utf8')
  const decks = readFileSync('src/ui/decks/DecksPage.tsx', 'utf8')

  it('首页词库卡片不再直接展示 dueCount', () => {
    expect(home).toContain('dueTodayCount')
    expect(home).not.toContain('今天到期 {study.progress?.dueCount')
  })

  it('今日复习完显示「已完成」而不是剩余数', () => {
    expect(home).toContain('今日复习已完成')
  })

  it('词库列表也改用 dueTodayCount', () => {
    expect(decks).toContain('dueTodayCount')
    expect(decks).toContain('今日还能复习')
  })
})
