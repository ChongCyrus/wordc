/**
 * 设计父级返回 + 页内重试 + 加权记忆过滤（2026-12-08 用户四项反馈）
 */
import { describe, expect, it } from 'vitest'
import { parentPathOf } from '../../src/app/nav-parent'
// @ts-expect-error 项目未装 @types/node；仅测试 node 环境读取源码
import { readFileSync } from 'node:fs'

describe('② 按设计层级返回（不是时间历史）', () => {
  it('仅首页是根级（返回=退出应用）', () => {
    expect(parentPathOf('/')).toBeNull()
  })

  it('各 tab 首屏的设计父级是首页（不交给浏览历史）', () => {
    for (const p of ['/decks', '/stats', '/me', '/today', '/study']) {
      expect(parentPathOf(p), p).toBe('/')
    }
  })

  it('二级固定路由回到其父级', () => {
    expect(parentPathOf('/me/settings')).toBe('/me')
    expect(parentPathOf('/me/jobs')).toBe('/me')
    expect(parentPathOf('/me/import-export')).toBe('/me')
    expect(parentPathOf('/stats/ranking')).toBe('/stats')
  })

  it('词库动态层级逐级回退', () => {
    expect(parentPathOf('/decks/d1')).toBe('/decks')
    expect(parentPathOf('/decks/d1/filter')).toBe('/decks/d1')
    expect(parentPathOf('/decks/d1/generate')).toBe('/decks/d1')
    expect(parentPathOf('/decks/d1/units/c1')).toBe('/decks/d1/units')
    expect(parentPathOf('/decks/d1/words/w1')).toBe('/decks/d1/filter')
  })

  it('结尾斜杠也能正确解析', () => {
    expect(parentPathOf('/me/settings/')).toBe('/me')
  })

  it('AppShell 用设计父级而非 navigate(-1) 做返回', () => {
    const raw = readFileSync('src/app/layout/AppShell.tsx', 'utf8')
    // 2026-12-08 重构：统一入口抽到 design-back.ts，AppShell 只调它
    expect(raw).toContain('goToDesignParent(')
    const code = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    expect(code).not.toContain('navigate(-1)')
  })
})

describe('④ 失败项在页内直接重试（不跳生成页）', () => {
  const detail = readFileSync('src/ui/me/GenerationJobDetail.tsx', 'utf8')

  it('直接调用 runGenerationJob 执行', () => {
    expect(detail).toContain('runGenerationJob(')
  })

  it('不再通过 onRetryJob 跳转', () => {
    expect(detail).not.toContain('onRetryJob')
  })

  it('重试后刷新当前页数据', () => {
    expect(detail).toContain('onChanged()')
  })
})

describe('① 手动标记后加权记忆不再显示已标记含义', () => {
  const hook = readFileSync('src/ui/study/hooks/useStudySession.ts', 'utf8')

  it('进入加权记忆前按最新 rareMeaningIds 重新过滤', () => {
    expect(hook).toContain('meaningsForMemory(freshWord.meanings, freshWord.rareMeaningIds, hideRare)')
  })

  it('过滤结果写回 session', () => {
    expect(hook).toContain('setSessionState(rebuilt)')
  })
})

describe('③ 卸载暂停改为先 await 再 abort（修竞态）', () => {
  const page = readFileSync('src/ui/decks/GeneratePage.tsx', 'utf8')

  it('先 await pauseGenerationJob 再 abort', () => {
    // 按行扫描并跳过注释，避免注释里提到的旧写法误导断言
    const src = page.split('\n')
    let inBlock = false
    let awaitLine = -1
    let abortLine = -1
    for (let i = 0; i < src.length; i++) {
      const line = src[i]!.trim()
      if (inBlock) {
        if (line.includes('*/')) inBlock = false
        continue
      }
      if (line.startsWith('/*')) {
        inBlock = !line.includes('*/')
        continue
      }
      if (line.startsWith('//') || line.startsWith('*')) continue
      if (line.includes('await pauseGenerationJob(id)')) awaitLine = i
      if (line.includes('ctrl.abort()') && awaitLine >= 0 && abortLine < 0) abortLine = i
    }
    expect(awaitLine).toBeGreaterThan(-1)
    expect(abortLine).toBeGreaterThan(awaitLine)
  })

  it('不再有「void pause + 立即 abort」的旧写法', () => {
    expect(page).not.toContain('void pauseGenerationJob(id).catch(() => undefined)\n      ctrl.abort()')
  })
})

describe('返回键不得落入「时间历史」路径（2026-12-08 三次报障的根因）', () => {
  const shell = readFileSync('src/app/layout/AppShell.tsx', 'utf8')
  const pageShell = readFileSync('src/ui/components/PageShell.tsx', 'utf8')
  const stripComments = (src: string) =>
    src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

  it('硬件返回键：根级显式 exitApp，不返回 false 让原生 goBack()', () => {
    // 2026-12-08 重构：实现抽到 design-back.ts
    const backFile = readFileSync('src/app/design-back.ts', 'utf8')
    expect(stripComments(shell)).toContain('goToDesignParent(')
    expect(backFile).toContain('bridge.exitApp()')
    expect(stripComments(backFile)).not.toMatch(/if \(parent === null\)\s*\{\s*return false/)
  })

  it('硬件返回键：父级导航用 replace，避免历史堆积', () => {
    const backFile = readFileSync('src/app/design-back.ts', 'utf8')
    expect(backFile).toContain('{ replace: true }')
  })

  it('页内返回按钮也走设计父级（不再是 navigate(-1)）', () => {
    const code = stripComments(pageShell)
    expect(code).not.toContain('navigate(-1)')
    expect(code).toContain('parentPathOf(location.pathname)')
  })

  it('原生提供 exitApp 桥', () => {
    const java = readFileSync('tools/apk/src/com/dsh/momoreword/MainActivity.java', 'utf8')
    expect(java).toContain('public String exitApp()')
    expect(java).toContain('finish()')
  })
})
