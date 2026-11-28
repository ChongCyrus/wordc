import { describe, expect, it } from 'vitest'
// @ts-expect-error 项目未装 @types/node；仅测试 node 环境读取源码
import { readFileSync } from 'node:fs'
// @ts-expect-error 同上
import { fileURLToPath } from 'node:url'

const shell = readFileSync(
  fileURLToPath(new URL('../../src/app/layout/AppShell.tsx', import.meta.url)),
  'utf8',
)

describe('task-342 H-3 · 内容 cache 自愈必须是独立 effect，且用户可见', () => {
  it('自愈走独立 effect（不嵌在 seed 门禁里）', () => {
    expect(shell).toContain('healContentIdbCacheIfNeeded')
    // 自愈 effect 与 seed 流程分离：heal 调用不出现在 seed 条件块内
    const seedBlock = shell.slice(shell.indexOf("bootStage('seed-block-start')"), shell.indexOf("bootStage('seed-error'"))
    expect(seedBlock).not.toContain('healContentIdbCacheIfNeeded')
  })

  it('修复中 → 顶部提示；失败 → 可见错误 + 指向调试页重建入口', () => {
    expect(shell).toContain('contentCacheHealing')
    expect(shell).toContain('正在修复本机内容缓存')
    expect(shell).toContain('contentCacheHealFailed')
    expect(shell).toContain('自动修复未成功')
    // 失败提示必须给出可执行入口（不能只说“失败了”）
    expect(shell).toContain('/me/debug')
    expect(shell).toContain('重建内容缓存')
  })

  it('失败必须留诊断（data 层写 meta diag，UI 写 localStorage）', () => {
    expect(shell).toContain('momo:content-cache-heal-diag')
    const data = readFileSync(
      fileURLToPath(new URL('../../src/data/content-cache-rebuild.ts', import.meta.url)),
      'utf8',
    )
    // 自愈的判定依据与失败原因必须落 meta，便于设置页/诊断包看到「为什么没自愈」
    expect(data).toContain('contentCacheHeal.diag')
    expect(data).toContain('contentCacheLightApply.diag')
  })

  it('自愈不阻塞首屏（延迟执行而不是同步 await）', () => {
    expect(shell).toMatch(/setTimeout\(\(\) => \{\s*\/\/[\s\S]{0,400}?healContentIdbCacheIfNeeded/)
  })
})
