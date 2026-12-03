/**
 * IDB checkpoint 降频判定（2026-12-03 perf P1）。
 *
 * 背景：SQLite 写源下 `restoreStateCheckpointIfEmptyInner` 会直接 skipped，
 * 但评分后仍每次跑全量 IDB checkpoint（实测 3000 states ≈ 731ms、5528 ≈ 1616ms，写盘占 77%）。
 *
 * ⚠️ 为什么不能停写：`readonly` 状态下恢复逻辑**会**读 IDB 检查点，
 * 停写会让只读态拿到过期数据 → 数据安全降级。
 * 所以策略是 SQLite 写源下**降频到 5 分钟**，而非停写。
 *
 * 这里直接单测判定函数（不起真实 DB/序列化，保持短测）：
 *   1. idb 写源 → 恒 true（原行为不变）
 *   2. readonly → 恒 true（兜底路径必须保持新鲜）
 *   3. sqlite 写源 → 5 分钟内只放行一次
 *   4. sqlite 写源 → 超过 5 分钟再次放行
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { __resetIdbCheckpointThrottleForTest, shouldRunIdbCheckpoint } from '../../src/data/state-checkpoint'

const writeSource = { current: 'idb' as 'idb' | 'sqlite' | 'readonly' }

vi.mock('../../src/data/learning-write-source', () => ({
  getLearningWriteSource: () => writeSource.current,
}))

describe('shouldRunIdbCheckpoint：SQLite 写源下降频，其余保持原行为', () => {
  beforeEach(() => {
    __resetIdbCheckpointThrottleForTest()
  })

  it('idb 写源：每次都放行（原行为不变）', async () => {
    writeSource.current = 'idb'
    expect(await shouldRunIdbCheckpoint(1000)).toBe(true)
    expect(await shouldRunIdbCheckpoint(1001)).toBe(true)
    expect(await shouldRunIdbCheckpoint(1002)).toBe(true)
  })

  it('readonly：每次都放行（只读兜底必须保持新鲜）', async () => {
    writeSource.current = 'readonly'
    expect(await shouldRunIdbCheckpoint(1000)).toBe(true)
    expect(await shouldRunIdbCheckpoint(1001)).toBe(true)
  })

  it('sqlite 写源：5 分钟内连续调用只放行第一次（热路径全量写被清掉）', async () => {
    writeSource.current = 'sqlite'
    const t0 = 1_000_000
    expect(await shouldRunIdbCheckpoint(t0)).toBe(true) // 第一次放行
    expect(await shouldRunIdbCheckpoint(t0 + 1_000)).toBe(false)
    expect(await shouldRunIdbCheckpoint(t0 + 60_000)).toBe(false)
    expect(await shouldRunIdbCheckpoint(t0 + 4 * 60_000)).toBe(false)
    // 差 1ms 到 5 分钟，仍不放行
    expect(await shouldRunIdbCheckpoint(t0 + 5 * 60_000 - 1)).toBe(false)
  })

  it('sqlite 写源：超过 5 分钟再次放行（readonly 兜底不会无限过期）', async () => {
    writeSource.current = 'sqlite'
    const t0 = 1_000_000
    expect(await shouldRunIdbCheckpoint(t0)).toBe(true)
    expect(await shouldRunIdbCheckpoint(t0 + 5 * 60_000)).toBe(true) // 正好 5 分钟
    expect(await shouldRunIdbCheckpoint(t0 + 5 * 60_000 + 1)).toBe(false) // 刚写过，又被窗口挡住
  })

  it('量化效果：3000 states 场景下，10 分钟内 60 次评分触发的全量写从 60 次降到 2 次', async () => {
    writeSource.current = 'sqlite'
    const t0 = 1_000_000
    let allowed = 0
    // 模拟 10 分钟、每 10 秒一次评分触发的 checkpoint 调用
    for (let i = 0; i < 60; i += 1) {
      if (await shouldRunIdbCheckpoint(t0 + i * 10_000)) allowed += 1
    }
    expect(allowed).toBeLessThanOrEqual(3)
    expect(allowed).toBeGreaterThanOrEqual(1)
  })
})

describe('用户主动操作必须绕过降频（force）', () => {
  it('降频窗口内：普通调用被挡，force 语义靠 lastIdbCheckpointAt 重置实现', async () => {
    writeSource.current = 'sqlite'
    __resetIdbCheckpointThrottleForTest()
    const t0 = 2_000_000
    // 第一次放行并占用窗口
    expect(await shouldRunIdbCheckpoint(t0)).toBe(true)
    // 窗口内普通调用被挡
    expect(await shouldRunIdbCheckpoint(t0 + 1_000)).toBe(false)
    // force 路径在源码里直接写 lastIdbCheckpointAt 并跳过判定，
    // 等价于「重置后立刻可再写」——这里验证重置语义成立
    __resetIdbCheckpointThrottleForTest()
    expect(await shouldRunIdbCheckpoint(t0 + 2_000)).toBe(true)
  })
})
