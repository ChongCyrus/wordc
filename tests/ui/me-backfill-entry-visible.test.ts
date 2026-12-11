/**
 * 「不常考标记时间补写」入口必须可达（2026-12-09 用户报障：找不到按钮）
 *
 * 根因：MePage 里有多个 `{false ? (...)}` 死代码块，
 * 我最初把按钮加在了其中一个块内 → 界面永远不渲染。
 * 这个坑之前也踩过（「AI 生成任务」入口同样被死代码隐藏）。
 */
import { describe, expect, it } from 'vitest'
// @ts-expect-error 项目未装 @types/node；仅测试 node 环境读取源码
import { readFileSync } from 'node:fs'

const src = readFileSync('src/ui/me/MePage.tsx', 'utf8')
const lines = src.split('\n')

/** 返回所有 `{false ? ( ... ) : null}` 死代码块的行号区间（1-based） */
function deadBlocks(): Array<[number, number]> {
  const out: Array<[number, number]> = []
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i]!.includes('{false ? (')) continue
    for (let j = i + 1; j < lines.length; j++) {
      if (lines[j]!.includes(') : null}')) {
        out.push([i + 1, j + 1])
        break
      }
    }
  }
  return out
}

describe('补写入口可达性', () => {
  const blocks = deadBlocks()

  it('确实存在死代码块（说明该检查是必要的）', () => {
    expect(blocks.length).toBeGreaterThan(0)
  })

  it('演练按钮不在任何死代码块内', () => {
    const idx = lines.findIndex((l: string) => l.includes('不常考标记时间补写演练'))
    expect(idx).toBeGreaterThan(-1)
    const line = idx + 1
    for (const [start, end] of blocks) {
      expect(line < start || line > end, `按钮在第 ${start}-${end} 行死代码块内`).toBe(true)
    }
  })

  it('执行按钮不在任何死代码块内', () => {
    const idx = lines.findIndex((l: string) => l.includes('执行不常考标记时间补写'))
    expect(idx).toBeGreaterThan(-1)
    const line = idx + 1
    for (const [start, end] of blocks) {
      expect(line < start || line > end, `按钮在第 ${start}-${end} 行死代码块内`).toBe(true)
    }
  })

  it('两个 handler 都已定义且被引用', () => {
    expect(src).toContain('const runRareMarkBackfillDryRun = async')
    expect(src).toContain('const runRareMarkBackfillExecute = async')
    expect(src).toContain('void runRareMarkBackfillDryRun()')
    expect(src).toContain('void runRareMarkBackfillExecute()')
  })
})

describe('「继续」必须在任务中心内续跑，不跳去词库生成页', () => {
  const jobsPage = readFileSync('src/ui/me/GenerationJobsPage.tsx', 'utf8')

  it('不再 navigate 到 /decks/.../generate', () => {
    expect(jobsPage).not.toContain('/generate?jobId=')
  })

  it('直接调 runGenerationJob 在原任务上执行', () => {
    expect(jobsPage).toContain('runGenerationJob({')
    expect(jobsPage).toContain('jobId: job.id')
  })

  it('按钮有「续跑中…」状态且防重复点击', () => {
    expect(jobsPage).toContain('续跑中…')
    expect(jobsPage).toContain('resumingId != null')
  })
})

describe('覆盖/合并导入的进度文案不能串行（2026-12-12 用户报障）', () => {
  const page = readFileSync('src/ui/me/ImportExportPage.tsx', 'utf8')

  it('两种模式用不同前缀', () => {
    expect(page).toContain("mode === 'replace' ? '覆盖导入' : '合并导入'")
  })

  it('每行只显示自己的进度', () => {
    expect(page).toContain("busy?.startsWith('覆盖导入') ? busy : undefined")
    expect(page).toContain("busy?.startsWith('合并导入') ? busy : undefined")
    // 不再用共用前缀
    expect(page).not.toContain("busy?.startsWith('导入标记')")
  })

  it('点覆盖按钮确实传 replace', () => {
    expect(page).toContain("importRareMarks('replace')")
  })
})
