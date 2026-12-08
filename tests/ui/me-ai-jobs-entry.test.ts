/**
 * 「AI 生成任务」入口必须真正可达（2026-12-08 用户报障）
 *
 * 现象：批量生成页提示「任务可在『我的 → AI 生成任务』暂停/继续」，
 * 但「我的」页面找不到该按钮，连「导入与导出」子页也没有。
 *
 * 根因：MePage 里该 SettingRow 只存在于被 `{false ? ...}` 包住的死代码块中，
 * 等于全站没有入口；子页面 ImportExportPage 也没补。
 */
import { describe, expect, it } from 'vitest'
// @ts-expect-error 项目未装 @types/node；仅测试 node 环境读取源码
import { readFileSync } from 'node:fs'

const page = readFileSync('src/ui/me/MePage.tsx', 'utf8')
const router = readFileSync('src/app/router.tsx', 'utf8')

/** 找出所有被 `{false ? ... } : null}` 包住的区域（按行粗切） */
function deadRanges(src: string): Array<[number, number]> {
  const lines = src.split('\n')
  const out: Array<[number, number]> = []
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i]!.includes('{false ? (')) continue
    for (let j = i + 1; j < lines.length; j++) {
      if (lines[j]!.trim().includes(') : null}')) {
        out.push([i, j])
        i = j
        break
      }
    }
  }
  return out
}

describe('「AI 生成任务」入口可达', () => {
  it('页面组件与路由存在', () => {
    expect(router).toContain("path: 'me/jobs'")
  })

  it('主页面存在一个**不在死代码块内**的入口', () => {
    const lines = page.split('\n')
    const dead = deadRanges(page)
    const inDead = (n: number) => dead.some(([a, b]) => n >= a && n <= b)
    const hits = lines
      .map((l: string, i: number) => ({ line: l, no: i }))
      .filter((x: { line: string; no: number }) => x.line.includes('label="AI 生成任务"'))
    expect(hits.length).toBeGreaterThan(0)
    const live = hits.filter((x: { line: string; no: number }) => !inDead(x.no))
    expect(live.length, '「AI 生成任务」必须有一个可达入口（不能只在 {false} 死代码里）').toBeGreaterThan(0)
  })

  it('可达入口跳转到 /me/jobs', () => {
    const lines = page.split('\n')
    const dead = deadRanges(page)
    const idx = lines.findIndex(
      (l: string, i: number) => l.includes('label="AI 生成任务"') && !dead.some(([a, b]) => i >= a && i <= b),
    )
    expect(idx).toBeGreaterThan(-1)
    const block = lines.slice(idx, idx + 6).join('\n')
    expect(block).toContain("navigate('/me/jobs')")
  })
})
