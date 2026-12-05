/**
 * Mermaid 源码清洗（2026-12-06 P0 防御）
 *
 * 事故：AI 按 text 层习惯在 mindmap 节点里写「[n.] 口渴」，
 * 而 mindmap 里 `[` `]` 是节点形状语法 → 括号不配对 → SPACELIST 报错 → 整图渲染失败。
 * 本清洗器把 mindmap 缩进行里的「词性半角方括号」换成全角【】，保证渲染不挂。
 */
import { describe, expect, it } from 'vitest'
import { sanitizeMermaidSource } from '../../src/ui/study/lib/nc-visual'

describe('sanitizeMermaidSource：mindmap 词性方括号 → 全角', () => {
  it('复现原事故：mindmap 里 [n.] 被换成【n.】', () => {
    const bad = 'mindmap\n  root((干渴欲求))\n    身体缺水\n      [n.] 口渴'
    const r = sanitizeMermaidSource(bad)
    expect(r.source).toContain('【n.】 口渴')
    expect(r.source).not.toContain('[n.]')
    expect(r.fixed).toBe(1)
  })

  it('多种词性都能识别', () => {
    const bad = 'mindmap\n  [v.] 分配\n  [adj.] 分散的\n  [adv.] 分散地\n  [vt.] 派给'
    const r = sanitizeMermaidSource(bad)
    expect(r.source).toContain('【v.】')
    expect(r.source).toContain('【adj.】')
    expect(r.source).toContain('【adv.】')
    expect(r.source).toContain('【vt.】')
    expect(r.fixed).toBe(4)
  })

  it('已经用全角的不重复处理', () => {
    const ok = 'mindmap\n  root((渴))\n    【n.】 口渴'
    const r = sanitizeMermaidSource(ok)
    expect(r.fixed).toBe(0)
    expect(r.source).toBe(ok)
  })

  it('flowchart 不动（[] 在那里是合法节点语法）', () => {
    const fc = 'flowchart LR\n  A[干渴欲求] --> B[n. 口渴]'
    const r = sanitizeMermaidSource(fc)
    expect(r.fixed).toBe(0)
    expect(r.source).toBe(fc)
  })

  it('非词性方括号不动（避免误伤）', () => {
    const src = 'mindmap\n  root((x))\n    [重要] 含义\n    [1] 序号'
    const r = sanitizeMermaidSource(src)
    expect(r.fixed).toBe(0)
    expect(r.source).toBe(src)
  })

  it('空串安全', () => {
    expect(sanitizeMermaidSource('').source).toBe('')
    expect(sanitizeMermaidSource('').fixed).toBe(0)
  })
})
