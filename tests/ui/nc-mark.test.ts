/** 0.23.0：注释面「一键标 nc」渲染契约 + 预览弹窗 + 接线 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
// @ts-expect-error 项目未装 @types/node；仅测试 node 环境读取源码
import { readFileSync } from 'node:fs'
// @ts-expect-error 同上
import { fileURLToPath } from 'node:url'
import { AnnotationStage } from '../../src/ui/study/components/AnnotationStage'
import { NcMarkPreviewDialog } from '../../src/ui/study/components/NcMarkPreviewDialog'

const noop = () => undefined
const src = (file: string): string =>
  readFileSync(fileURLToPath(new URL(`../../src/${file}`, import.meta.url)), 'utf8')

const MEANINGS = [
  { meaningId: 'm1', pos: 'v.', cn: '撕下', clicks: 0, encounters: 1, familiarity: 0 },
  { meaningId: 'm2', pos: 'v.', cn: '派遣', clicks: 0, encounters: 1, familiarity: 0 },
]

function annotation(props: Record<string, unknown> = {}) {
  return renderToStaticMarkup(
    createElement(AnnotationStage, {
      headword: 'detach',
      phonetic: '',
      showPhonetic: false,
      coreSenses: [],
      meanings: MEANINGS,
      examples: [],
      mnemonics: [],
      rootLabel: '分开',
      rootParagraph: '本义/核心义：de-（去掉）+ tach（钉）→ 去掉钉子',
      onToggleRareMeaning: noop,
      onAiMarkRare: noop,
      onSaveNc: noop,
      ...props,
    } as never),
  )
}

describe('0.23.0 · 注释面「一键标 nc」', () => {
  it('传 onAiMarkNc 时渲染按钮', () => {
    const html = annotation({ onAiMarkNc: noop })
    expect(html).toContain('data-testid="annotation-mark-nc"')
    expect(html).toContain('一键标 nc')
  })

  it('没有引申图（ncUnavailableReason）时按钮置灰并给提示', () => {
    const html = annotation({ onAiMarkNc: noop, ncUnavailableReason: '该词还没有引申图' })
    expect(html).toContain('data-testid="annotation-mark-nc"')
    expect(html).toContain('disabled')
    expect(html).toContain('该词还没有引申图')
  })

  it('不传 onAiMarkNc 时不渲染（旧用法兼容）', () => {
    const html = annotation({})
    expect(html).not.toContain('annotation-mark-nc')
  })

  it('进行中显示「标 nc 中…」并禁用', () => {
    const html = annotation({ onAiMarkNc: noop, ncMarkBusy: true })
    expect(html).toContain('标 nc 中…')
  })
})

describe('0.23.0 · nc 预览弹窗', () => {
  const ITEMS = [
    { meaningId: 'm1', pos: 'v.', cn: '撕下' },
    { meaningId: 'm2', pos: 'v.', cn: '派遣' },
  ]

  it('渲染判定口径 + 候选项 + 应用按钮', () => {
    const html = renderToStaticMarkup(
      createElement(NcMarkPreviewDialog, {
        open: true,
        word: 'detach',
        rootLabel: '分开',
        items: ITEMS,
        selected: ['m2'],
        onToggle: noop,
        onApply: noop,
        onClose: noop,
      } as never),
    )
    expect(html).toContain('data-testid="nc-mark-preview-dialog"')
    expect(html).toContain('一键标 nc · detach')
    expect(html).toContain('「分开」')
    expect(html).toContain('不能')
    expect(html).toContain('撕下')
    expect(html).toContain('派遣')
    expect(html).toContain('data-testid="nc-mark-apply"')
    expect(html).toContain('标记为 nc（1）')
  })

  it('没有候选 → 空态；未选中时应用按钮禁用', () => {
    const html = renderToStaticMarkup(
      createElement(NcMarkPreviewDialog, {
        open: true,
        word: 'x',
        items: [],
        selected: [],
        onToggle: noop,
        onApply: noop,
        onClose: noop,
      } as never),
    )
    expect(html).toContain('data-testid="nc-mark-empty"')
    expect(html).toContain('disabled')
  })

  it('关闭时不渲染', () => {
    expect(
      renderToStaticMarkup(
        createElement(NcMarkPreviewDialog, {
          open: false, word: 'x', items: [], selected: [], onToggle: noop, onApply: noop, onClose: noop,
        } as never),
      ),
    ).toBe('')
  })
})

describe('0.23.0 · StudyPage 接线', () => {
  it('有引申图才提供 onAiMarkNc；无图给原因；应用走并集', () => {
    const page = src('ui/study/StudyPage.tsx')
    expect(page).toContain('ncRootSourceOf(derivationContents[session.word.wordId])')
    expect(page).toContain('ncCandidateMeanings(')
    expect(page).toContain('generateNcMark(')
    expect(page).toContain('applyNcMeaningIds(session.word.wordId, ncPreviewSelected)')
    expect(page).toContain('setNcPreviewOpen(true)')
    expect(page).toContain('<NcMarkPreviewDialog')
    // 候选默认排除不常考
    expect(page).toContain("excludeRare: appSettings?.['derivation.excludeRareMeanings'] !== false")
  })
})
