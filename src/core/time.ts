/**
 * 时间工具（纯函数，可单测）。
 *
 * 全部按**用户本地时区**计算：到期日、每日学习量、连续打卡都按「本地日期」，
 * 避免深夜学习 / 时区切换导致的跨日错误（SPEC §3.6）。
 *
 * 0.20.0（task-346）：引入「学习日」概念——**本地 04:00 日切**。
 * 凌晨 00:00–03:59 学习仍算前一个学习日（用户需求：更新/学习日边界不是凌晨而是凌晨 4 点）。
 * - `startOfLocalDay` / `localDateKey` / `dayDiff` / `isSameLocalDay` 全部是**学习日**语义；
 * - 导出文件名、日志时间、备份文件名等**自然日**场景用 `localCalendarDateKey`（本地 00:00 归属）。
 */

export const MINUTE_MS = 60_000
export const HOUR_MS = 3_600_000
export const DAY_MS = 86_400_000

/** 学习日起点（本地小时）：04:00。凌晨 0–4 点算前一天的学习日。 */
export const DAY_START_HOUR = 4

/** Date → 本地 YYYY-MM-DD（该 Date 的自然日，不做学习日归属） */
function formatLocalDate(d: Date): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

/** 把 Date 移动到它所属学习日的自然日（本地 04:00 之前 → 前一天） */
function toStudyDayDate(timestamp: number): Date {
  const d = new Date(timestamp)
  if (d.getHours() < DAY_START_HOUR) d.setDate(d.getDate() - 1)
  return d
}

/** epoch ms → 所属学习日的本地 YYYY-MM-DD（凌晨 0–4 点归前一天） */
export function localDateKey(timestamp: number): string {
  return formatLocalDate(toStudyDayDate(timestamp))
}

/** epoch ms → 本地自然日 YYYY-MM-DD（00:00 归属；导出文件名/日志等自然日场景用） */
export function localCalendarDateKey(timestamp: number): string {
  return formatLocalDate(new Date(timestamp))
}

/**
 * epoch ms → 所属**学习日**起点（本地 04:00）的 epoch ms。
 * 本地小时 < 4 时归到前一天，再取那天的 04:00；幂等：
 * `startOfLocalDay(startOfLocalDay(ts)) === startOfLocalDay(ts)`。
 */
export function startOfLocalDay(timestamp: number): number {
  const d = toStudyDayDate(timestamp)
  d.setHours(DAY_START_HOUR, 0, 0, 0)
  return d.getTime()
}

/** 加 n 天（按本地日历天，自动处理夏令时等边界；n 可为负数/小数） */
export function addDays(timestamp: number, days: number): number {
  const d = new Date(timestamp)
  d.setDate(d.getDate() + days)
  return d.getTime()
}

/**
 * 学习日相差天数：`dayDiff(later, earlier)` = later 的学习日 - earlier 的学习日。
 * 用学习日 04:00 的毫秒差 / DAY_MS 再四舍五入，规避夏令时导致的 23/25 小时。
 */
export function dayDiff(later: number, earlier: number): number {
  return Math.round((startOfLocalDay(later) - startOfLocalDay(earlier)) / DAY_MS)
}

/**
 * 两个时间点之间的天数差（允许小数，按毫秒直算）。
 * 调度里算 `elapsedDays` 用这个（SPEC §3.5 注意 5）。
 */
export function daysBetween(later: number, earlier: number): number {
  return (later - earlier) / DAY_MS
}

/** 两个时间点是否属于同一个学习日（相对 now） */
export function isSameLocalDay(a: number, b: number): boolean {
  return localDateKey(a) === localDateKey(b)
}
