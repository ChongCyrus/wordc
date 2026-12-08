/**
 * 手机返回键 + 底部 tab 位置记忆（2026-12-08 用户二次报障）
 *
 * ① 硬件返回键：多数页面没注册 window.__mmHandleBack，
 *    原生 fallbackBack() 走 webView.goBack()，HashRouter 下与历史不同步
 *    → 直接跳回「我的」首页。
 * ② 底部 tab：切到「我的」再点「词库」会回到 /decks 首屏，
 *    而不是之前停留的高级筛选页。
 */
import { describe, expect, it } from 'vitest'
// @ts-expect-error 项目未装 @types/node；仅测试 node 环境读取源码
import { readFileSync } from 'node:fs'

const shell = readFileSync('src/app/layout/AppShell.tsx', 'utf8')

describe('① 全局注册硬件返回键', () => {
  it('AppShell 引入并调用 registerNativeBack', () => {
    expect(shell).toContain("import { registerNativeBack }")
    expect(shell).toContain('registerNativeBack(() =>')
  })

  it('非根级时按设计父级跳转并消费事件', () => {
    // 2026-12-08 重构：具体跳转在 design-back.ts，AppShell 只调统一入口
    const backFile = readFileSync('src/app/design-back.ts', 'utf8')
    expect(shell).toContain('goToDesignParent(')
    expect(backFile).toContain('{ replace: true }')
    expect(backFile).toContain('return true')
  })

  it('根级（首页）显式退出应用，不交给 WebView 历史', () => {
    // 2026-12-08：返回 false 会让原生先 webView.goBack()（时间回退），
    // 因此改为调原生 MomoBridge.exitApp() 明确退出（实现在 design-back.ts）
    const backFile = readFileSync('src/app/design-back.ts', 'utf8')
    expect(backFile).toContain('bridge.exitApp()')
    expect(backFile).toContain('if (parent === null)')
  })

  it('依据 pathname 变化重新注册', () => {
    expect(shell).toContain('[pathname, navigate]')
  })
})

describe('② 底部 tab 记住最后停留位置', () => {
  it('存在 tab 记忆 key', () => {
    expect(shell).toContain('momo:tabLast:')
  })

  it('点击 tab 时优先回到记忆路径', () => {
    expect(shell).toContain('to={remembered ?? item.path}')
  })

  it('只记住归属该 tab 的路径，避免跨 tab 串味', () => {
    expect(shell).toContain('tabForPath(raw)?.path === item.path')
  })

  it('不覆盖首屏路径（避免冲掉更深位置）', () => {
    expect(shell).toContain('if (pathname === owner.path) return')
  })
})
