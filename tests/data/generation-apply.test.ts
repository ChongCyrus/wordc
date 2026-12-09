/**
 * AI 生成任务「筛选后应用」（2026-12-08 用户需求）
 *
 * P0 背景：rare-meanings 适配器此前**没有 applyItem**，
 * 导致「标记不常考」批量生成的结果只进任务列表、从不落库。
 */
import { describe, expect, it } from 'vitest'
import { MULTI_OBJECT_ADAPTERS } from '../../src/data/ai/multi-object-adapters'
// @ts-expect-error 项目未装 @types/node；仅测试 node 环境读取源码
import { readFileSync } from 'node:fs'

describe('P0：rare-meanings 必须有 applyItem', () => {
  it('适配器暴露了 applyItem', () => {
    expect(typeof MULTI_OBJECT_ADAPTERS['rare-meanings'].applyItem).toBe('function')
  })

  it('nc 适配器也有（回归保护，确认没被改坏）', () => {
    expect(typeof MULTI_OBJECT_ADAPTERS.nc.applyItem).toBe('function')
  })
})

describe('两阶段：runner 默认不自动应用', () => {
  const adaptersSrc = readFileSync('src/data/ai/multi-object-adapters.ts', 'utf8')
  const runner = readFileSync('src/data/ai/generation-runner.ts', 'utf8')

  it('applyItem 默认行为按适配器声明：nc 自动写回、rare-meanings 两阶段', () => {
    // 2026-12-08：不能一律两阶段，否则会悄悄改掉 nc 自 0.23.0 起的「生成即写回」契约
    expect(runner).toContain('adapter.autoApplyByDefault === true')
    expect(runner).toContain("opts.autoApply !== undefined ? opts.autoApply")
    expect(adaptersSrc).toContain('autoApplyByDefault: true')
  })

  it('结果里保存 payload（供详情页展示与应用）', () => {
    expect(runner).toContain('payload: item.payload')
  })
})

describe('应用语义：合并 + 幂等', () => {
  const adapters = readFileSync('src/data/ai/multi-object-adapters.ts', 'utf8')
  const jobs = readFileSync('src/data/generation-jobs.ts', 'utf8')

  it('rare-meanings 走 applyRareMarkResults（它内部做 union，且会 stamp 检查时间）', () => {
    // 2026-12-09：改为复用它，避免绕过 checkedAt（否则筛选查不到）
    expect(adapters).toContain('applyRareMarkResults')
    expect(adapters).toContain('rareMeaningIndexes: meaningIndexes')
    expect(adapters).toContain('rareCoreSenseIndexes: coreIndexes')
  })

  it('不再自行写标记（避免与 checkedAt 脱节）', () => {
    expect(adapters).not.toContain('new Set<string>(word.rareMeaningIds ?? [])')
    expect(adapters).not.toContain('setRareMeaningIds(source.wordId')
  })

  it('已 applied 的结果跳过（幂等）', () => {
    expect(jobs).toContain('if (entry.applied) { skipped += 1; continue }')
  })

  it('没有 payload 的旧结果跳过，不报错', () => {
    expect(jobs).toContain('if (entry.payload === undefined) { skipped += 1; continue }')
  })

  it('单条失败只记录该条，不中断整批', () => {
    expect(jobs).toContain('failed.push({ targetKey: key')
  })
})

describe('详情页提供筛选与应用入口', () => {
  const detail = readFileSync('src/ui/me/GenerationJobDetail.tsx', 'utf8')
  const page = readFileSync('src/ui/me/GenerationJobsPage.tsx', 'utf8')

  it('四个筛选维度齐备', () => {
    for (const label of ['全部', '待应用', '已应用', '失败']) {
      expect(detail).toContain(label)
    }
  })

  it('有搜索与批量应用按钮', () => {
    expect(detail).toContain('按单词搜索')
    expect(detail).toContain('全选待应用')
    expect(detail).toContain('应用')
  })

  it('任务卡片有「查看详情」入口', () => {
    expect(page).toContain('查看详情')
    expect(page).toContain('GenerationJobDetail')
  })

  it('失败行展示具体原因（不再是黑盒计数）', () => {
    expect(detail).toContain('失败：')
    expect(detail).toContain('row.message')
  })
})
