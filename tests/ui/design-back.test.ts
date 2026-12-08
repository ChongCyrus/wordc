/**
 * 返回键必须走「设计层级」，禁止落入 WebView 时间历史（2026-12-08 三次报障根因）
 *
 * 原生约定：handler 返回 true 才算消费；返回 false 会走 fallbackBack()：
 *   fallbackBack() → webView.canGoBack() ? goBack() : 退出
 * 即回到浏览历史的上一页 = 用户说的「时间上的上一页」。
 */
import { describe, expect, it } from 'vitest'
// @ts-expect-error 项目未装 @types/node；仅测试 node 环境读取源码
import { readFileSync } from 'node:fs'

const stripComments = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

const backFile = readFileSync('src/app/design-back.ts', 'utf8')
const appShell = readFileSync('src/app/layout/AppShell.tsx', 'utf8')
const studyPage = readFileSync('src/ui/study/StudyPage.tsx', 'utf8')
const pageShell = readFileSync('src/ui/components/PageShell.tsx', 'utf8')
const navParent = readFileSync('src/app/nav-parent.ts', 'utf8')

describe('统一返回入口 design-back', () => {
  it('提供 goToDesignParent', () => {
    expect(backFile).toContain('export function goToDesignParent')
  })

  it('根级（首页）调原生 exitApp 退出，而不是返回 false 触发历史回退', () => {
    expect(backFile).toContain('bridge.exitApp()')
  })

  it('父级导航用 replace，避免历史堆积', () => {
    expect(backFile).toContain('{ replace: true }')
  })
})

describe('所有注册返回键的页面都走设计层级', () => {
  it('AppShell 使用 goToDesignParent', () => {
    expect(stripComments(appShell)).toContain('goToDesignParent(')
  })

  it('StudyPage 的兜底不再 return false', () => {
    const code = stripComments(studyPage)
    expect(code).toContain('goToDesignParent(')
    // 旧写法：handler 末尾 return false（会让原生走 time-based goBack）
    expect(code).not.toMatch(/actions\.exitMemory\(\)\s*\n\s*return true\s*\n\s*\}\s*\n\s*return false/)
  })

  it('PageShell 页内返回按钮也走设计父级（无 navigate(-1)）', () => {
    const code = stripComments(pageShell)
    expect(code).not.toContain('navigate(-1)')
    expect(code).toContain('parentPathOf(location.pathname)')
  })
})

describe('设计父级表', () => {
  it('各 tab 首屏父级为首页，首页为根', () => {
    expect(navParent).toContain("'/decks', '/stats', '/me', '/today', '/study'")
    expect(navParent).toContain("return '/'")
  })
})
