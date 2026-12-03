/**
 * perf-probe（2026-12-03）：评分后 checkpoint 定时器「学习页延后 30s」的行为回归测试。
 *
 * 锁住 2026-12-03 修复：App 用 HashRouter（`#/study`），原判断 `location.pathname === '/study'`
 * 恒假 → 评分后 2s / 8s 就在学习页跑全量 checkpoint，卡主线程 1s+。
 *
 * 实现说明：这里**直接断言传给 setTimeout 的 delay**，而不是「推进时间看有没有写盘」。
 * 原因：saveStateCheckpoint 内部是真实异步链（Dexie 读表 → 序列化 → 同步 bridge），
 * 在 fake timer 下需要真实宏任务 tick 才能推进，推进步数不稳定 → 断言会 flaky。
 * 而守卫的唯一职责就是「改 delay 参数」，断言 delay 是最直接、最确定的证据。
 */
import './test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { scheduleStateCheckpoint, type AutoBackupBridge, type AutoBackupEntry } from '../../src/data'

function fakeBridge(): AutoBackupBridge {
  return {
    isAvailable: () => true,
    save: (_text: string, name: string) => ({ ok: true as const, mode: 'native' as const, name, path: `/p/${name}` }),
    list: (): AutoBackupEntry[] => [],
    read: () => null,
    delete: () => false,
    prune: () => 0,
    getFlag: () => '',
    setFlag: () => true,
    appendDiagLog: () => undefined,
  }
}

/** 在 Node（无 DOM）里伪造 window.location，供 currentRoutePath() 读取 */
function setUrl(href: string): void {
  const url = new URL(href)
  vi.stubGlobal('window', {
    location: {
      href,
      pathname: url.pathname,
      hash: url.hash,
      search: url.search,
      origin: url.origin,
    },
  })
}

/** 记录 scheduleStateCheckpoint 内部传给 setTimeout 的 delay */
function captureDelay(fn: () => void): number {
  const spy = vi.spyOn(globalThis, 'setTimeout')
  fn()
  const call = spy.mock.calls.at(-1)
  spy.mockRestore()
  expect(call).toBeDefined()
  return Number(call![1])
}

describe('checkpoint 定时器 · 学习页延后保护（HashRouter）', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('APK WebView 形态 #/study：2s 的 delay 必须被推到 ≥30s', () => {
    // 真实 URL：pathname=/android_asset/index.html，hash=#/study
    setUrl('file:///android_asset/index.html#/study')
    const delay = captureDelay(() => scheduleStateCheckpoint(fakeBridge(), 2000))
    expect(delay).toBeGreaterThanOrEqual(30000)
  })

  it('浏览器 dev 形态 http://host/#/study 同样被延后', () => {
    setUrl('http://127.0.0.1:5173/#/study')
    const delay = captureDelay(() => scheduleStateCheckpoint(fakeBridge(), 2000))
    expect(delay).toBeGreaterThanOrEqual(30000)
  })

  it('默认 8000ms 的调用在学习页同样被推到 ≥30s', () => {
    setUrl('file:///android_asset/index.html#/study')
    const delay = captureDelay(() => scheduleStateCheckpoint(fakeBridge()))
    expect(delay).toBeGreaterThanOrEqual(30000)
  })

  it('非学习页（#/today）保留原 delay，2s 即 2s', () => {
    setUrl('file:///android_asset/index.html#/today')
    const delay = captureDelay(() => scheduleStateCheckpoint(fakeBridge(), 2000))
    expect(delay).toBe(2000)
  })

  it('首页 #/ 不延后', () => {
    setUrl('file:///android_asset/index.html#/')
    const delay = captureDelay(() => scheduleStateCheckpoint(fakeBridge(), 2000))
    expect(delay).toBe(2000)
  })

  it('回归对照：旧判断 pathname === "/study" 在 HashRouter 下恒假（这就是 bug 本身）', () => {
    const href = 'file:///android_asset/index.html#/study'
    const url = new URL(href)
    expect(url.pathname === '/study').toBe(false) // 旧守卫永远不成立
    expect(url.hash === '#/study').toBe(true) // 真实路由在 hash 里
  })
})
