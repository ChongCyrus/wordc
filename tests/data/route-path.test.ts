/**
 * route-path 单测（2026-12-03 perf 修复）。
 *
 * 背景：App 用 HashRouter，学习页 URL 是 `#/study`，`window.location.pathname`
 * 在任何运行时都不会等于 `/study`（WebView: `/android_asset/index.html`；浏览器: `/`）。
 * 任何基于 pathname 的路由判断都是恒假死代码。
 */
import { describe, expect, it } from 'vitest'
import { parseRoutePath, isStudyRoute, currentRoutePath } from '../../src/app/utils/route-path'

describe('parseRoutePath（HashRouter 感知）', () => {
  it('WebView 真实形态 file://…#/study → /study', () => {
    expect(parseRoutePath('file:///android_asset/index.html#/study')).toBe('/study')
  })

  it('浏览器 dev 形态 http://host/#/study → /study', () => {
    expect(parseRoutePath('http://127.0.0.1:5173/#/study')).toBe('/study')
  })

  it('带 query 的 hash 路由去掉 query', () => {
    expect(parseRoutePath('http://x/#/study?from=home')).toBe('/study')
  })

  it('二级页 hash 路由', () => {
    expect(parseRoutePath('http://x/#/decks/dagang')).toBe('/decks/dagang')
  })

  it('根路由 #/ → /', () => {
    expect(parseRoutePath('http://x/#/')).toBe('/')
  })

  it('兼容 BrowserRouter（万一将来切换）', () => {
    expect(parseRoutePath('http://x/study')).toBe('/study')
  })

  it('无 hash 的根路径', () => {
    expect(parseRoutePath('http://x/')).toBe('/')
  })
})

describe('isStudyRoute', () => {
  it('#/study 是学习页', () => {
    expect(isStudyRoute(parseRoutePath('file:///android_asset/index.html#/study'))).toBe(true)
  })

  it('#/study/ 子路径也算', () => {
    expect(isStudyRoute('/study/')).toBe(true)
  })

  it('其它页面不是学习页', () => {
    expect(isStudyRoute('/')).toBe(false)
    expect(isStudyRoute('/decks/dagang')).toBe(false)
    expect(isStudyRoute('/today')).toBe(false)
    // 前缀相似但不是：/studying
    expect(isStudyRoute('/studying')).toBe(false)
  })
})

describe('回归对照：证明旧判断恒假', () => {
  it('HashRouter 下 pathname 永远不是 /study', () => {
    for (const href of [
      'file:///android_asset/index.html#/study',
      'http://127.0.0.1:5173/#/study',
      'http://x/#/study?from=home',
    ]) {
      expect(new URL(href).pathname === '/study').toBe(false)
    }
  })
})

describe('currentRoutePath', () => {
  it('无 window（Node/SSR）时安全返回 /', () => {
    // 该用例在 node 环境下 window 不存在
    if (typeof window === 'undefined') expect(currentRoutePath()).toBe('/')
  })
})
