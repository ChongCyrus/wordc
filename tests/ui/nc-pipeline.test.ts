/** 0.23.3：注释面「一键完整流程」（① AI 标记不常考 → ② 引申图 AI 生成+保存 → ③ 一键标 nc） */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
// @ts-expect-error 项目未装 @types/node；仅测试 node 环境读取源码
import { readFileSync } from 'node:fs'
// @ts-expect-error 同上
import { fileURLToPath } from 'node:url'
import { AnnotationStage } from '../../src/ui/study/components/AnnotationStage'
import { GenerativeMemoryStage } from '../../src/ui/study/components/GenerativeMemoryStage'
import {
  NC_PIPELINE_STEP_LABEL,
  ncPipelineSummary,
  runNcPipeline,
} from '../../src/ui/study/lib/nc-pipeline'

const noop = () => undefined
const src = (file: string): string =>
  readFileSync(fileURLToPath(new URL(`../../src/${file}`, import.meta.url)), 'utf8')

const MEANINGS = [
  { meaningId: 'm1', pos: 'n.', cn: '地址', clicks: 0, encounters: 1, familiarity: 0 },
  { meaningId: 'm2', pos: 'n.', cn: '致辞', clicks: 0, encounters: 1, familiarity: 0 },
]

function annotation(props: Record<string, unknown> = {}) {
  return renderToStaticMarkup(
    createElement(AnnotationStage, {
      headword: 'address',
      phonetic: '',
      showPhonetic: false,
      coreSenses: [],
      meanings: MEANINGS,
      examples: [],
      mnemonics: [],
      onToggleRareMeaning: noop,
      onAiMarkRare: noop,
      onSaveNc: noop,
      ...props,
    } as never),
  )
}

describe('0.23.3 · 流程编排（纯逻辑）', () => {
  it('三步全成功 → ok，顺序为 rare → derivation → nc', async () => {
    const order: string[] = []
    const result = await runNcPipeline({
      markRare: async () => { order.push('rare'); return { ok: true, message: '不常考 ✓' } },
      generateAndSaveDerivation: async () => { order.push('derivation'); return { ok: true, message: '引申图 ✓' } },
      markNc: async () => { order.push('nc'); return { ok: true, message: 'nc ✓' } },
    })
    expect(order).toEqual(['rare', 'derivation', 'nc'])
    expect(result.ok).toBe(true)
    expect(result.steps.map((step) => step.status)).toEqual(['ok', 'ok', 'ok'])
  })

  it('第 1 步失败：继续第 2/3 步（互不依赖）', async () => {
    const result = await runNcPipeline({
      markRare: async () => ({ ok: false, message: '不常考失败' }),
      generateAndSaveDerivation: async () => ({ ok: true, message: '引申图 ✓' }),
      markNc: async () => ({ ok: true, message: 'nc ✓' }),
    })
    expect(result.steps.map((step) => step.status)).toEqual(['failed', 'ok', 'ok'])
    expect(result.ok).toBe(false)
    expect(result.failedStep).toBe('rare')
  })

  it('第 2 步失败：跳过第 3 步（nc 依赖生成元）', async () => {
    let ncCalled = false
    const result = await runNcPipeline({
      markRare: async () => ({ ok: true, message: '不常考 ✓' }),
      generateAndSaveDerivation: async () => ({ ok: false, message: '引申图失败' }),
      markNc: async () => { ncCalled = true; return { ok: true, message: 'nc' } },
    })
    expect(ncCalled).toBe(false)
    expect(result.steps.map((step) => step.status)).toEqual(['ok', 'failed', 'skipped'])
    expect(result.steps[2]!.message).toContain('跳过')
    expect(result.failedStep).toBe('derivation')
  })

  it('第 2 步 skipped（已有引申图）→ 继续第 3 步', async () => {
    const result = await runNcPipeline({
      markRare: async () => ({ ok: true, skipped: true, message: '无需标记' }),
      generateAndSaveDerivation: async () => ({ ok: true, skipped: true, message: '已有引申图，未覆盖' }),
      markNc: async () => ({ ok: true, message: 'nc ✓' }),
    })
    expect(result.steps.map((step) => step.status)).toEqual(['skipped', 'skipped', 'ok'])
    expect(result.ok).toBe(true)
  })

  it('抛错被捕获成 failed，不让整个流程崩', async () => {
    const result = await runNcPipeline({
      markRare: async () => { throw new Error('boom') },
      generateAndSaveDerivation: async () => ({ ok: true, message: 'ok' }),
      markNc: async () => ({ ok: true, message: 'ok' }),
    })
    expect(result.steps[0]).toMatchObject({ step: 'rare', status: 'failed', message: 'boom' })
  })

  it('onStep 逐步回调；summary 文案含三步标记', async () => {
    const seen: string[] = []
    const result = await runNcPipeline({
      markRare: async () => ({ ok: true, message: 'a' }),
      generateAndSaveDerivation: async () => ({ ok: true, message: 'b' }),
      markNc: async () => ({ ok: false, message: 'c' }),
      onStep: (step) => seen.push(step.step),
    })
    expect(seen).toEqual(['rare', 'derivation', 'nc'])
    expect(ncPipelineSummary(result)).toContain('部分完成')
    expect(NC_PIPELINE_STEP_LABEL.rare).toBe('AI 标记不常考')
  })
})

describe('0.23.3 · 注释面按钮', () => {
  it('传 onRunPipeline 时渲染按钮 + 进行中文案', () => {
    const html = annotation({ onRunPipeline: noop })
    expect(html).toContain('data-testid="annotation-pipeline"')
    expect(html).toContain('一键完整流程')
    const busy = annotation({ onRunPipeline: noop, pipelineBusy: true })
    expect(busy).toContain('流程执行中…')
  })

  it('逐步结果可见（成功/失败/跳过三态）', () => {
    const html = annotation({
      onRunPipeline: noop,
      pipelineSteps: [
        { step: 'rare', status: 'ok', message: '不常考：标记含义 2 条' },
        { step: 'derivation', status: 'failed', message: '引申图：失败' },
        { step: 'nc', status: 'skipped', message: '已跳过：引申图未就绪' },
      ],
    })
    expect(html).toContain('data-testid="annotation-pipeline-result"')
    expect(html).toContain('不常考：标记含义 2 条')
    expect(html).toContain('已跳过：引申图未就绪')
    expect(html).toContain('data-status="failed"')
  })

  it('不传 onRunPipeline 不渲染（旧行为兼容）', () => {
    expect(annotation({})).not.toContain('annotation-pipeline')
  })

  it('StudyPage 接线：三步复用既有实现 + 已有引申图不覆盖', () => {
    const page = src('ui/study/StudyPage.tsx')
    expect(page).toContain('runNcPipeline({')
    expect(page).toContain('onRunPipeline={() => void runPipeline()}')
    expect(page).toContain('pipelineBusy={pipelineBusy}')
    expect(page).toContain("已有内容，未覆盖")
    expect(page).toContain('return runNcMark(root)')
    expect(page).toContain('generatedRootRef')
  })
})

describe('0.23.3 · 生成式记忆阶段 1 显示 nc', () => {
  const base = {
    open: true,
    word: 'address',
    rootLabel: '导向',
    text: '本义/核心义：ad- → 导向某处',
    mermaid: '',
    showMermaid: false,
    rootFontScale: 1,
    clicksRequired: 3,
    perScreen: 2,
    meanings: [
      { meaningId: 'm1', cn: '地址' },
      { meaningId: 'm2', cn: '致辞' },
    ],
    initialNc: ['m2'],
    onSaveNc: noop,
    onClose: noop,
    initialPhase: 1,
  }

  it('阶段 1 显示已有 nc 含义（含词性）', () => {
    const html = renderToStaticMarkup(createElement(GenerativeMemoryStage, base as never))
    expect(html).toContain('data-testid="generative-nc-list"')
    expect(html).toContain('nc（不易从生成元 + 例句语境推断出的含义）')
    expect(html).toContain('致辞')
    expect(html).not.toContain('地址</span>')
  })

  it('没有 nc 时不渲染这一块', () => {
    const html = renderToStaticMarkup(
      createElement(GenerativeMemoryStage, { ...base, initialNc: [] } as never),
    )
    expect(html).not.toContain('generative-nc-list')
  })
})

describe('0.23.7 · 换词清理流程日志', () => {
  it('换词 effect 清空 pipelineSteps / nc 预览 / rare 预览 / 生成式状态', () => {
    const page = src('ui/study/StudyPage.tsx')
    // 换词时（panelWordIdRef 变化）必须清掉这些，否则日志挂到下一个词上
    const block = page.slice(page.indexOf('if (panelWordIdRef.current !== currentWordId)'))
    const head = block.slice(0, 1400)
    expect(head).toContain('setPipelineSteps([])')
    expect(head).toContain('setNcPreviewOpen(false)')
    expect(head).toContain('setNcPreviewItems([])')
    expect(head).toContain('setNcMarkError(null)')
    expect(head).toContain('setRarePreviewOpen(false)')
    expect(head).toContain('setRareAiError(null)')
    expect(head).toContain('setGenerativeSaveStatus(null)')
  })

  it('流程运行中切词：结果只写回发起时的词（onStep / finally 都判词）', () => {
    const page = src('ui/study/StudyPage.tsx')
    expect(page).toContain('const stillSameWord = () => panelWordIdRef.current === wordId')
    expect(page).toContain('if (!stillSameWord()) return')
    expect(page).toContain('if (!stillSameWord()) setPipelineSteps([])')
  })
})
