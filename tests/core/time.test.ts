/**
 * task-346（0.20.0 T3）：学习日边界 = 本地 04:00。
 *
 * 需求原话：「让学习规划的更新时间不是凌晨而是凌晨4点」——凌晨 0–4 点学习仍算前一个学习日。
 * 全部用 `new Date(y, m, d, h, min)` 构造**本地时间**，避免依赖运行环境时区；
 * 夏令时用进程内切换 TZ 的方式验证（Node 支持运行时改 `process.env.TZ`）。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  DAY_START_HOUR,
  DAY_MS,
  addDays,
  dayDiff,
  isSameLocalDay,
  localCalendarDateKey,
  localDateKey,
  startOfLocalDay,
} from '../../src/core'

/** 本地时间构造：month 1 起（与 Date 的 0 起月份区分） */
const local = (y: number, m: number, d: number, h = 0, min = 0, s = 0, ms = 0): number =>
  new Date(y, m - 1, d, h, min, s, ms).getTime()

/** 本地某天 04:00（学习日起点） */
const studyStart = (y: number, m: number, d: number): number => local(y, m, d, DAY_START_HOUR)

/** 局部最小 process 声明（tsconfig types 只有 vite/client，不为测试新增 @types/node） */
const nodeProcess = (globalThis as unknown as {
  process?: { env: Record<string, string | undefined> }
}).process
const ORIGINAL_TZ = nodeProcess?.env.TZ

describe('core/time · 学习日边界 = 本地 04:00（task-346）', () => {
  it('DAY_START_HOUR = 4', () => {
    expect(DAY_START_HOUR).toBe(4)
  })

  it('03:59 属于前一个学习日；04:00 属于当天', () => {
    // 2026-11-10 凌晨 03:59 → 学习日 2026-11-09
    expect(localDateKey(local(2026, 11, 10, 3, 59))).toBe('2026-11-09')
    expect(startOfLocalDay(local(2026, 11, 10, 3, 59))).toBe(studyStart(2026, 11, 9))
    // 03:59:59.999 仍是前一个学习日
    expect(localDateKey(local(2026, 11, 10, 3, 59, 59, 999))).toBe('2026-11-09')
    // 04:00:00.000 起算当天
    expect(localDateKey(local(2026, 11, 10, 4, 0))).toBe('2026-11-10')
    expect(startOfLocalDay(local(2026, 11, 10, 4, 0))).toBe(studyStart(2026, 11, 10))
  })

  it('00:00 / 02:00 归前一天；23:59 仍是当天', () => {
    expect(localDateKey(local(2026, 11, 10, 0, 0))).toBe('2026-11-09')
    expect(localDateKey(local(2026, 11, 10, 2, 0))).toBe('2026-11-09')
    expect(startOfLocalDay(local(2026, 11, 10, 2, 0))).toBe(studyStart(2026, 11, 9))
    // 23:59 属于当天学习日（自然日 = 学习日）
    expect(localDateKey(local(2026, 11, 10, 23, 59))).toBe('2026-11-10')
    expect(startOfLocalDay(local(2026, 11, 10, 23, 59))).toBe(studyStart(2026, 11, 10))
  })

  it('跨 4 点 dayDiff：03:59 与前一天同学习日，04:00 才 +1', () => {
    const prevNoon = local(2026, 11, 9, 10, 0)
    // 11-10 03:59 仍属 11-09 学习日 → 与 11-09 10:00 相差 0 天
    expect(dayDiff(local(2026, 11, 10, 3, 59), prevNoon)).toBe(0)
    // 11-10 04:00 起属 11-10 学习日 → 相差 1 天
    expect(dayDiff(local(2026, 11, 10, 4, 0), prevNoon)).toBe(1)
    // 同一天内的 04:00 与 23:59 相差 0
    expect(dayDiff(local(2026, 11, 10, 23, 59), local(2026, 11, 10, 4, 0))).toBe(0)
    // 次日 03:59 仍属 11-10 学习日
    expect(dayDiff(local(2026, 11, 11, 3, 59), local(2026, 11, 10, 4, 0))).toBe(0)
    // 次日 04:00 才 +1
    expect(dayDiff(local(2026, 11, 11, 4, 0), local(2026, 11, 10, 4, 0))).toBe(1)
    expect(dayDiff(local(2026, 11, 10, 4, 0), local(2026, 11, 11, 4, 0))).toBe(-1)
  })

  it('isSameLocalDay 用学习日归属（同一自然日跨 4 点不算同一天）', () => {
    // 同一自然日 11-10 的 02:00 与 05:00：分属 11-09 / 11-10 两个学习日
    expect(isSameLocalDay(local(2026, 11, 10, 2, 0), local(2026, 11, 10, 5, 0))).toBe(false)
    // 11-10 22:00 与 11-11 03:00：同属 11-10 学习日
    expect(isSameLocalDay(local(2026, 11, 10, 22, 0), local(2026, 11, 11, 3, 0))).toBe(true)
    // 04:00 与 23:59 同一天
    expect(isSameLocalDay(local(2026, 11, 10, 4, 0), local(2026, 11, 10, 23, 59))).toBe(true)
  })

  it('startOfLocalDay 幂等，且 localDateKey(startOfLocalDay(ts)) === localDateKey(ts)', () => {
    const samples = [
      local(2026, 11, 10, 0, 0),
      local(2026, 11, 10, 3, 59, 59, 999),
      local(2026, 11, 10, 4, 0),
      local(2026, 11, 10, 23, 59),
      local(2026, 1, 1, 2, 0),
      local(2026, 12, 31, 23, 0),
    ]
    for (const ts of samples) {
      const once = startOfLocalDay(ts)
      expect(startOfLocalDay(once)).toBe(once)
      expect(localDateKey(once)).toBe(localDateKey(ts))
      expect(new Date(once).getHours()).toBe(DAY_START_HOUR)
    }
  })

  it('addDays 保持本地钟点（跨 4 点时学习日随日期推进）', () => {
    // 从学习日起点 +1 天 = 次日学习日起点
    expect(startOfLocalDay(addDays(studyStart(2026, 11, 10), 1))).toBe(studyStart(2026, 11, 11))
    // 凌晨 02:00 +1 天：学习日 = 前一天 +1
    expect(localDateKey(addDays(local(2026, 11, 10, 2, 0), 1))).toBe('2026-11-10')
    // 04:00 之后 +1 天：学习日 = 当天 +1
    expect(localDateKey(addDays(local(2026, 11, 10, 5, 0), 1))).toBe('2026-11-11')
  })

  it('localCalendarDateKey 是自然日 00:00 语义（导出文件名/日志用）', () => {
    // 凌晨 0–4 点：自然日 = 当天，学习日 = 前一天（两者必须区分）
    expect(localCalendarDateKey(local(2026, 11, 10, 2, 0))).toBe('2026-11-10')
    expect(localDateKey(local(2026, 11, 10, 2, 0))).toBe('2026-11-09')
    expect(localCalendarDateKey(local(2026, 11, 10, 0, 0))).toBe('2026-11-10')
    expect(localCalendarDateKey(local(2026, 11, 10, 23, 59))).toBe('2026-11-10')
    expect(localCalendarDateKey(local(2026, 11, 10, 4, 0))).toBe('2026-11-10')
    expect(localCalendarDateKey(local(2026, 1, 1, 3, 0))).toBe('2026-01-01')
  })

  it('学习日与自然日 key 在 04:00 之后一致（白天不受影响）', () => {
    for (const h of [4, 10, 12, 18, 23]) {
      const ts = local(2026, 11, 10, h, 30)
      expect(localDateKey(ts)).toBe(localCalendarDateKey(ts))
    }
  })
})

describe('core/time · 夏令时不影响 04:00 日切（task-346）', () => {
  beforeAll(() => {
    // Node 运行时支持改 TZ；用有夏令时的时区验证，不改运行环境默认时区
    if (nodeProcess) nodeProcess.env.TZ = 'America/New_York'
  })
  afterAll(() => {
    if (!nodeProcess) return
    if (ORIGINAL_TZ === undefined) delete nodeProcess.env.TZ
    else nodeProcess.env.TZ = ORIGINAL_TZ
  })

  it('春季前跳（2026-03-08 02:00→03:00）：03:30 归前一天，04:00 归当天', () => {
    // 03:30 已处于 EDT（本地钟点 03:30 < 4）→ 学习日 03-07
    expect(localDateKey(local(2026, 3, 8, 3, 30))).toBe('2026-03-07')
    expect(startOfLocalDay(local(2026, 3, 8, 3, 30))).toBe(studyStart(2026, 3, 7))
    // 04:00 起算 03-08（本地 04:00 存在，未被跳过）
    expect(localDateKey(local(2026, 3, 8, 4, 0))).toBe('2026-03-08')
    expect(startOfLocalDay(local(2026, 3, 8, 4, 0))).toBe(studyStart(2026, 3, 8))
    expect(new Date(startOfLocalDay(local(2026, 3, 8, 4, 0))).getHours()).toBe(4)
    // 03-08 只过了 23 小时就到 03-09 04:00，但 dayDiff 仍为 1
    expect(dayDiff(local(2026, 3, 9, 4, 0), local(2026, 3, 8, 4, 0))).toBe(1)
    expect(dayDiff(local(2026, 3, 8, 4, 0), local(2026, 3, 9, 4, 0))).toBe(-1)
  })

  it('秋季回拨（2026-11-01 02:00→01:00）：学习日起点仍是本地 04:00', () => {
    expect(startOfLocalDay(local(2026, 11, 1, 4, 0))).toBe(studyStart(2026, 11, 1))
    expect(new Date(startOfLocalDay(local(2026, 11, 1, 4, 0))).getHours()).toBe(4)
    // 01:30（回拨后 EST）仍属前一个学习日
    expect(localDateKey(local(2026, 11, 1, 1, 30))).toBe('2026-10-31')
    // 回拨日 25 小时，但 dayDiff 仍按学习日计 1
    expect(dayDiff(local(2026, 11, 2, 4, 0), local(2026, 11, 1, 4, 0))).toBe(1)
    // 幂等 + key 一致
    const start = startOfLocalDay(local(2026, 11, 1, 4, 0))
    expect(startOfLocalDay(start)).toBe(start)
    expect(localDateKey(start)).toBe('2026-11-01')
  })

  it('addDays 跨夏令时保持本地 04:00（不被 23/25 小时带偏）', () => {
    const start = studyStart(2026, 3, 7)
    const next = addDays(start, 1)
    expect(localDateKey(next)).toBe('2026-03-08')
    expect(new Date(next).getHours()).toBe(4)
    expect(dayDiff(next, start)).toBe(1)
    // 回拨方向
    const fallStart = studyStart(2026, 10, 31)
    const fallNext = addDays(fallStart, 1)
    expect(localDateKey(fallNext)).toBe('2026-11-01')
    expect(new Date(fallNext).getHours()).toBe(4)
    expect(dayDiff(fallNext, fallStart)).toBe(1)
  })

  it('夏令时下 startOfLocalDay 仍幂等（回归）', () => {
    for (const ts of [
      local(2026, 3, 8, 1, 0),
      local(2026, 3, 8, 4, 30),
      local(2026, 11, 1, 1, 0),
      local(2026, 11, 1, 23, 30),
    ]) {
      const once = startOfLocalDay(ts)
      expect(startOfLocalDay(once)).toBe(once)
      expect(new Date(once).getHours()).toBe(DAY_START_HOUR)
    }
  })
})

describe('core/time · 学习日与自然日相差不超过 1 天（不变量）', () => {
  it('任意时刻两者 key 只可能相同或相差 1 天', () => {
    /** 该时刻自然日 00:00（用于不变量断言） */
    const calendarMidnight = (ts: number): number => {
      const d = new Date(ts)
      d.setHours(0, 0, 0, 0)
      return d.getTime()
    }
    for (const [y, m, d, h] of [
      [2026, 11, 10, 0],
      [2026, 11, 10, 3],
      [2026, 11, 10, 4],
      [2026, 11, 10, 23],
      [2026, 1, 1, 2],
      [2026, 12, 31, 23],
    ] as const) {
      const ts = local(y, m, d, h, 0)
      const diff = dayDiff(ts, calendarMidnight(ts))
      expect([0, 1]).toContain(diff)
    }
  })
})

describe('core/time · 常量', () => {
  it('DAY_MS 未变（调度 elapsedDays 仍按 24h 毫秒直算）', () => {
    expect(DAY_MS).toBe(86_400_000)
  })
})
