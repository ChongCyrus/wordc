/** 0.20.0：w-c「词根词缀法记忆流程」+「推导」小窗 + 只记词根缀「组合」展示 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import {
  DERIVATION_METHOD_LIKE,
  DERIVATION_METHOD_LIKE_TAIL,
  DERIVATION_METHOD_RELATION,
  DerivationMethodsDialog,
  DerivationOverset,
  DerivationTerm,
  ROOT_PROCESS_TIP_REMEMBER_BY_BASE_WORD,
  ROOT_PROCESS_TIP_WHITEBOARD,
  RootProcessDetails,
} from '../../src/ui/study/components/RootProcessDetails'
import { RootAffixStage } from '../../src/ui/study/components/RootAffixStage'
import { MemoryStage } from '../../src/ui/study/components/MemoryStage'

function render(element: Parameters<typeof renderToStaticMarkup>[0]): string {
  return renderToStaticMarkup(element)
}

const MAPPING = {
  ok: true as const,
  items: [
    { kind: 'part' as const, type: 'prefix' as const, key: 'em-', value: '进入、使进入', examples: [] },
    { kind: 'part' as const, type: 'root' as const, key: 'brace', value: '臂', examples: [] },
    { kind: 'word' as const, key: 'embrace', value: '组合：前缀 em-（进入）+ 词根 brace（臂）→ 拥抱', examples: [] },
  ],
}

const MEMORY_BASE_PROPS = {
  headword: 'embrace',
  meaningCn: '拥抱',
  count: 0,
  total: 3,
  phraseLines: [],
  showPhrases: false,
  examples: [],
  mnemonics: [],
  onSpeak: () => undefined,
  onTap: () => undefined,
  showMeaning: true,
  memoryPhase: 'normal' as const,
}

describe('0.20.0 · 词根词缀法记忆流程共享块', () => {
  it('说明块：三步文案 + 「推导」可点击元素（虚下划线 class）', () => {
    const html = render(createElement(RootProcessDetails, { defaultOpen: true }))
    expect(html).toContain('词根词缀法记忆流程（点击展开/收起）')
    expect(html).toContain('词根缀源 → 词根缀源的含义')
    expect(html).toContain('具体而言')
    expect(html).toContain('data-testid="derivation-term"')
    expect(html).toContain('class="derivation-term"')
    expect(html).toContain('aria-haspopup="dialog"')
  })

  it('0.21.0：末尾追加两条建议（用户给定原文，一字不落）', () => {
    const html = render(createElement(RootProcessDetails, { defaultOpen: true }))
    expect(html).toContain('data-testid="wc-root-process-tips"')
    expect(html).toContain(ROOT_PROCESS_TIP_WHITEBOARD)
    expect(html).toContain(ROOT_PROCESS_TIP_REMEMBER_BY_BASE_WORD)
    expect(ROOT_PROCESS_TIP_WHITEBOARD).toBe(
      '当后续处于白板面回忆时，词根缀也要回忆（包括后缀对应的词性、表什么），没记住就标记不熟悉，并进行词根缀的加权记忆',
    )
    expect(ROOT_PROCESS_TIP_REMEMBER_BY_BASE_WORD).toBe(
      '词根缀的记忆可以通过记忆较基础的代表词来实现',
    )
    // 建议列表在有序步骤之后
    expect(html.indexOf('wc-root-process-tips')).toBeGreaterThan(html.indexOf('wc-root-process-list'))
  })

  it('0.21.0：主要方法 1 的修改后原文（五处措辞）', () => {
    expect(DERIVATION_METHOD_LIKE).toContain('尝试根据“词根词缀”、“词性”及“后缀表什么”来拼接得到的某含义 d')
    expect(DERIVATION_METHOD_LIKE).toContain('该尽可能普遍的限制性小的环境或场景 e 下')
    expect(DERIVATION_METHOD_LIKE).toContain('尽量大概率（或将要/很快就）')
    expect(DERIVATION_METHOD_LIKE).toContain('蕴含或等价指代所要记忆的这个 c')
    expect(DERIVATION_METHOD_LIKE).toContain('在尽量限制性弱的特殊情形或者说条件下指代 c')
    // 旧措辞必须消失
    expect(DERIVATION_METHOD_LIKE).not.toContain('尝试寻找利用词根词缀拼接')
    expect(DERIVATION_METHOD_LIKE).not.toContain('该环境或场景 e')
    expect(DERIVATION_METHOD_LIKE).not.toContain('很大概率')
    expect(DERIVATION_METHOD_LIKE).not.toContain('某些特殊情形')
    expect(DERIVATION_METHOD_LIKE).not.toContain('指代的所')
  })

  it('「推导」小窗：两条主要方法一字不落 + overset 用 CSS（场景 e / →）', () => {
    const html = render(createElement(DerivationMethodsDialog, { open: true, onClose: () => undefined }))
    expect(html).toContain('主要方法')
    expect(html).toContain(DERIVATION_METHOD_LIKE)
    expect(html).toContain(DERIVATION_METHOD_LIKE_TAIL)
    expect(html).toContain(DERIVATION_METHOD_RELATION)
    // 无序列表（小圆点）
    expect(html).toContain('<ul class="derivation-dialog-list">')
    expect(html).toContain('<li>')
    // overset：上方「场景 e」+ 下方「→」
    expect(html).toContain('derivation-overset')
    expect(html).toContain('场景 e')
    expect(html).toContain('→')
    // 译文/关闭
    expect(html).toContain('知道了')
  })

  it('小窗关闭时不渲染；overset 单独渲染正确', () => {
    expect(render(createElement(DerivationMethodsDialog, { open: false, onClose: () => undefined }))).toBe('')
    const overset = render(createElement(DerivationOverset))
    expect(overset).toContain('derivation-overset-above')
    expect(overset).toContain('derivation-overset-arrow')
    expect(overset).toContain('场景 e')
    expect(overset).toContain('→')
  })

  it('DerivationTerm 渲染按钮且初始不渲染小窗', () => {
    const html = render(createElement(DerivationTerm))
    expect(html).toContain('推导')
    expect(html).toContain('data-testid="derivation-term"')
    expect(html).not.toContain('构建蕴含关系法')
  })
})

describe('0.20.0 · w-c 页接入（记忆流）', () => {
  it('root-affix Stage 始终渲染说明块（需求2）', () => {
    const html = render(createElement(RootAffixStage, { mapping: MAPPING as never, threeTapRecall: true }))
    expect(html).toContain('词根词缀法记忆流程')
    expect(html).toContain('data-testid="derivation-term"')
    // 未翻转（三小次正面）时显示 ? ，不显示组合
    expect(html).toContain('wc-hidden-question')
    expect(html).not.toContain('root-affix-composition')
  })

  it('root-affix part 卡翻转后：卡片下方显示整词「组合：…」，且只渲染一次（完整词卡不重复）', () => {
    const html = render(createElement(RootAffixStage, { mapping: MAPPING as never, threeTapRecall: false }))
    expect(html).toContain('root-affix-composition')
    expect(html).toContain('组合：前缀 em-（进入）+ 词根 brace（臂）→ 拥抱')
    // 只出现一个组合行容器（完整词卡沿用 wc-info，不加这一行）
    expect(html.split('class="root-affix-composition"').length - 1).toBe(1)
  })

  it('普通 MemoryStage 的说明块仍受 showCardMeaning 控制，且含共享「推导」', () => {
    const visible = render(createElement(MemoryStage, { ...MEMORY_BASE_PROPS, showMeaning: true } as never))
    expect(visible).toContain('词根词缀法记忆流程')
    expect(visible).toContain('data-testid="derivation-term"')
    const hidden = render(createElement(MemoryStage, { ...MEMORY_BASE_PROPS, showMeaning: false } as never))
    expect(hidden).not.toContain('词根词缀法记忆流程')
  })
})
