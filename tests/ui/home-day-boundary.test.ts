/**
 * 4 点学习日切相关的三处未同步/口径不一（2026-12-09 用户报障）
 *
 * 背景：0.20.0 起「学习日」是本地 04:00 日切（core/time.ts DAY_START_HOUR=4）。
 * 用户凌晨 00:22 观察到的三个现象：
 *  ① 学习效率显示「平均记住一个单词 1 秒」（只统计了 22 分钟日志）
 *  ② 顶部「0 待复习」但词库卡片「还能复习 4 个」（两个口径）
 *  ③ 每次进首页先闪旧数字（如 49 0）再刷新
 */
import { describe, expect, it } from 'vitest'
// @ts-expect-error 项目未装 @types/node；仅测试 node 环境读取源码
import { readFileSync } from 'node:fs'

const eff = readFileSync('src/app/hooks/useLearningEfficiency.ts', 'utf8')
const homeStudy = readFileSync('src/app/hooks/useHomeStudy.ts', 'utf8')
const homePage = readFileSync('src/ui/home/HomePage.tsx', 'utf8')
const time = readFileSync('src/core/time.ts', 'utf8')

describe('学习日边界本身', () => {
  it('core/time.ts 是 04:00 日切', () => {
    expect(time).toContain('export const DAY_START_HOUR = 4')
  })
})

describe('① 学习效率必须用学习日（4 点），不能用自然日 0 点', () => {
  it('改用 startOfLocalDay', () => {
    expect(eff).toContain('startOfLocalDay(Date.now())')
  })

  it('不再用 new Date(y, m, d) 取自然日零点', () => {
    expect(eff).not.toContain('new Date(now.getFullYear(), now.getMonth(), now.getDate())')
  })
})

describe('③ 首页不得闪旧数字', () => {
  it('useHomeStudy 有挂载时刻与新鲜度判定', () => {
    expect(homeStudy).toContain('mountTick')
    expect(homeStudy).toContain('rawData.now >= mountTick')
  })

  it('旧结果按 loading 处理（data 置空）', () => {
    expect(homeStudy).toContain('const data = isFresh ? rawData : undefined')
  })

  it('依赖里带 mountTick 强制重新查询', () => {
    expect(homeStudy).toContain('[planRevision, mountTick]')
  })

  it('HomePage 的 loading 包含首页数据加载态', () => {
    expect(homePage).toContain('homeDataLoading')
    expect(homePage).toContain('settingsLoading || study.loading || homeDataLoading')
  })
})

describe('② 词库卡片「还能复习」与顶部待复习口径一致', () => {
  it('有 plan 时用 plan 剩余（homePendingReview）', () => {
    expect(homePage).toContain('homeHasPlan\n                  ? homePendingReview')
  })

  it('无 plan 时才回退 dueTodayCount', () => {
    expect(homePage).toContain('study.progress?.dueTodayCount ?? 0')
  })
})
