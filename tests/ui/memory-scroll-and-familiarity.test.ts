/**
 * 2026-12-08 用户两项需求：
 *  ② 加权记忆翻页后保持滚动位置（不跳回顶部）
 *  ③ w-c 页侧边「增加不熟悉度」按钮（设置可关）
 */
import { describe, expect, it } from 'vitest'
// @ts-expect-error 项目未装 @types/node；仅测试 node 环境读取源码
import { readFileSync } from 'node:fs'

const page = readFileSync('src/ui/study/StudyPage.tsx', 'utf8')
const stage = readFileSync('src/ui/study/components/MemoryStage.tsx', 'utf8')
const repo = readFileSync('src/data/settings.repo.ts', 'utf8')
const settingsPage = readFileSync('src/ui/me/SettingsPage.tsx', 'utf8')

describe('② 加权记忆翻页位置一致（迁移「只记本义」的布局方案）', () => {
  const css = readFileSync('src/ui/study/styles/study.css', 'utf8')

  /**
   * 旧版只有 `.memory-stage--with-top-controls`（只记本义）做了
   * justify-content: flex-start + padding-top: 20px，所以翻页位置稳定。
   * 其它模式是 center（垂直居中），内容高度一变就重新居中 → 看起来跳。
   * 现把该原理迁移到基础 .memory-stage，四种模式一致。
   */
  const stripCssComments = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '')
  const baseRule = (() => {
    const i = css.indexOf('.memory-stage {')
    return stripCssComments(css.slice(i, css.indexOf('}', i) + 1))
  })()

  it('基础 .memory-stage 改为顶部对齐（不再垂直居中）', () => {
    expect(baseRule).toContain('justify-content: flex-start')
    expect(baseRule).not.toContain('justify-content: center')
  })

  it('顶部留白与只记本义一致（20px）', () => {
    expect(baseRule).toContain('padding: 20px 16px 88px')
  })

  it('四个复选框模式共用同一基础布局（不再有模式专用居中）', () => {
    // 只记本义专用规则仍存在但不改变对齐
    const withTop = (() => {
      const i = css.indexOf('.memory-stage--with-top-controls {')
      return stripCssComments(css.slice(i, css.indexOf('}', i) + 1))
    })()
    expect(baseRule).toContain('justify-content: flex-start')
    expect(withTop).not.toContain('justify-content: center')
  })

  it('不再依赖失效的滚动追踪 hack', () => {
    const page = readFileSync('src/ui/study/StudyPage.tsx', 'utf8')
    expect(page).not.toContain('memoryUnitScrollRef')
    expect(page).not.toContain('activeMemoryKeyRef')
  })
})

describe('②b 真根因：记忆页内的滚动重置必须只在「进入记忆页」时发生', () => {
  const page = readFileSync('src/ui/study/StudyPage.tsx', 'utf8')

  /**
   * 用户第三次报障「下一页自动跳到顶部」的真根因：
   * 重置滚动位置的 effect 依赖里有 `actions`，而 useStudySession 返回的
   * actions 是**每次渲染新建的对象**（未 memo），导致 effect 每次渲染都重跑，
   * 记忆页里每点一次卡片就把 scrollTop 归零。
   *
   * 「只记本义」没暴露是因为它的 .memory-stage 有 overflow-y:auto，
   * 真正滚动在 stage 内部，bodyRef 的 scrollTop 恒为 0。
   */
  it('滚动调整前必须判断 previous !== memory', () => {
    const i = page.indexOf("if (stage === 'memory')")
    expect(i).toBeGreaterThan(-1)
    const block = page.slice(i, i + 2000)
    expect(block).toContain("if (previous !== 'memory')")
    /*
     * 2026-12-10：进入时的动作从「归零」改为「把卡片滚到视口居中」，
     * 但**关键约束不变**：只在刚进入记忆页时执行，翻页/计数变化不触发。
     */
    const guardIdx = block.indexOf("if (previous !== 'memory')")
    const centerIdx = block.indexOf('centerCard')
    expect(centerIdx).toBeGreaterThan(guardIdx)
  })

  it('useStudySession 的 actions 确实未 memo（解释为何会每次重跑）', () => {
    const hook = readFileSync('src/ui/study/hooks/useStudySession.ts', 'utf8')
    expect(hook).toContain('actions: {')
    // 现有实现是对象字面量、不是 useMemo，故此 effect 会每次渲染重跑，
    // 所以上面的守卫是必需的（而不是可选优化）
  })

  it('其它两处滚动操作不受影响（返回注释面恢复 / 换词回顶）', () => {
    expect(page).toContain('bodyRef.current.scrollTop = target')
    expect(page).toContain("if (stage === 'board' && bodyRef.current) bodyRef.current.scrollTop = 0")
  })
})

describe('③ w-c 页「增加不熟悉度」按钮', () => {
  it('MemoryStage 提供按钮且阻止冒泡（不触发整屏计数）', () => {
    expect(stage).toContain('wc-familiarity-btn')
    expect(stage).toContain('event.stopPropagation()')
    expect(stage).toContain('onMarkUnfamiliar')
  })

  it('StudyPage 复用 actions.markMeaning 语义', () => {
    expect(page).toContain('void actions.markMeaning(session.activeMeaningId!)')
  })

  it('由设置开关控制，且本义阶段不显示', () => {
    expect(page).toContain("appSettings?.['memory.showFamiliarityButton'] === true")
    expect(page).toContain('!study.activeCoreSense')
  })

  it('设置项有默认值与规则', () => {
    expect(repo).toContain("'memory.showFamiliarityButton': false")
    expect(repo).toContain("'memory.showFamiliarityButton': { kind: 'boolean' }")
  })

  it('设置页有开关', () => {
    expect(settingsPage).toContain('显示「增加不熟悉度」按钮')
  })
})
