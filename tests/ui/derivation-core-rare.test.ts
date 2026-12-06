/**
 * 本义模式也排除「不常考」本义（2026-12-06 用户报障配套修复）
 *
 * 含义集合会排除不常考 c，本义集合此前不排除 → 两套输入口径不一致，
 * 是「lines meaningIndexes 报错」的根因之一。
 */
import { describe, expect, it } from 'vitest'
// @ts-expect-error 项目未装 @types/node；仅测试 node 环境读取源码
import { readFileSync } from 'node:fs'

const src = readFileSync('src/ui/study/StudyPage.tsx', 'utf8')

describe('本义模式排除不常考', () => {
  it('derivationSourceSetOf 接收 rareCoreSenseIndexes', () => {
    expect(src).toContain('rareCoreSenseIndexes: readonly number[] | null | undefined = []')
  })

  it('按 index 过滤被标记的本义', () => {
    expect(src).toContain('const rare = new Set(rareCoreSenseIndexes ?? [])')
    expect(src).toContain('!rare.has(item.index)')
  })

  it('全部被排除时回退，不发空输入', () => {
    expect(src).toContain('kept.length > 0 ? kept :')
  })

  it('三处调用都传入 rareCoreSenseIndexes', () => {
    const calls = src.match(/derivationSourceSetOf\(appSettings,[^)]*rareCoreSenseIndexes\)/g) ?? []
    expect(calls.length).toBe(3)
  })
})
