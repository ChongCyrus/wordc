/**
 * 0.20.0：加权记忆 w-c 页共享的「词根词缀法记忆流程」说明块 + 「推导」小窗。
 *
 * 需求（用户原话）：
 * - w-c 页（普通/只记本义/只记词根缀）都要有「词根词缀法记忆流程」这段文字，样式与原来一致；
 * - 其中「推导」加虚下划线、可点击，点击弹出一个「小对话框形状的小窗口」，
 *   里面一字不落写「主要方法」两条（无序列表、小圆点）；
 * - 其中 `\overset{场景 e}{→}` 用纯 CSS 渲染（上方小字「场景 e」+ 下方箭头），不引额外依赖。
 */
import { useEffect, useId, useState } from 'react'
import { createPortal } from 'react-dom'

/** 主要方法文案（产品给定，勿改字；改动需同步 README/使用说明） */
export const DERIVATION_METHOD_LIKE =
  '构建蕴含关系法：假设要记忆的映射后含义/本义为c，尝试根据“词根词缀”、“词性”及“后缀表什么”来拼接得到的某含义 d，以及寻找某场景 e，使得该含义 d 能在该尽可能普遍的限制性小的环境或场景 e 下，尽量大概率（或将要/很快就）蕴含或等价指代所要记忆的这个 c（也即 d 在尽量限制性弱的特殊情形或者说条件下指代 c）。从而将原来的 “词 → c” 的记忆转化为了算法 “词 → 拼接后含义'
/** 主方法 1 结尾（overset 之后的部分） */
export const DERIVATION_METHOD_LIKE_TAIL = ' c”的记忆。'
/** 主要方法 2 文案 */
export const DERIVATION_METHOD_RELATION =
  '据联系或关系构建逻辑/算法 法：先找出要记忆映射的输入输出间的联系/逻辑/关系，然后据此构建起相应的算法/逻辑来实现映射的记忆。'

/** 0.21.0：说明块末尾追加的两条建议（用户给定文案，勿改字） */
export const ROOT_PROCESS_TIP_WHITEBOARD =
  '当后续处于白板面回忆时，词根缀也要回忆（包括后缀对应的词性、表什么），没记住就标记不熟悉，并进行词根缀的加权记忆'
/** 建议 2：用较基础的代表词来记忆词根缀 */
export const ROOT_PROCESS_TIP_REMEMBER_BY_BASE_WORD =
  '词根缀的记忆可以通过记忆较基础的代表词来实现'

/** `\overset{场景 e}{→}` 的纯 CSS 渲染：上方小字「场景 e」+ 下方箭头 */
export function DerivationOverset() {
  return (
    <span className="derivation-overset" aria-label="场景 e 蕴含箭头">
      <span className="derivation-overset-above" aria-hidden="true">
        场景 e
      </span>
      <span className="derivation-overset-arrow" aria-hidden="true">
        →
      </span>
    </span>
  )
}

/** 「主要方法」小对话框（居中卡片 + 遮罩，portal 挂 body；Esc/点遮罩关闭） */
export function DerivationMethodsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, onClose])
  if (!open) return null
  const titleId = `derivation-methods-title`
  const content = (
    <div
      className="derivation-dialog-mask"
      role="presentation"
      onClick={onClose}
      data-testid="derivation-dialog-mask"
    >
      <div
        className="derivation-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-testid="derivation-dialog"
        onClick={(event) => event.stopPropagation()}
      >
        <h3 className="derivation-dialog-title" id={titleId}>
          主要方法
        </h3>
        <ul className="derivation-dialog-list">
          <li>
            {DERIVATION_METHOD_LIKE}
            <DerivationOverset />
            {DERIVATION_METHOD_LIKE_TAIL}
          </li>
          <li>{DERIVATION_METHOD_RELATION}</li>
        </ul>
        <div className="derivation-dialog-actions">
          <button type="button" className="mm-btn mm-btn--primary" onClick={onClose}>
            知道了
          </button>
        </div>
      </div>
    </div>
  )
  if (typeof document === 'undefined') return content
  return createPortal(content, document.body)
}

/** 行内「推导」：虚下划线 + 可点击，点开「主要方法」小窗 */
export function DerivationTerm({ label = '推导' }: { label?: string }) {
  const [open, setOpen] = useState(false)
  const id = useId()
  return (
    <>
      <button
        type="button"
        className="derivation-term"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        title="点击查看推导的主要方法"
        data-testid="derivation-term"
        onClick={(event) => {
          event.stopPropagation()
          setOpen(true)
        }}
      >
        {label}
      </button>
      <DerivationMethodsDialog open={open} onClose={() => setOpen(false)} />
    </>
  )
}

/**
 * 「词根词缀法记忆流程」说明块（与 0.3.x 起的 w-c 页文案、class 完全一致）。
 * `defaultOpen` 仅供测试/需要默认展开的场景使用。
 */
export function RootProcessDetails({ defaultOpen = false }: { defaultOpen?: boolean }) {
  return (
    <details className="wc-root-process" open={defaultOpen || undefined}>
      <summary>词根词缀法记忆流程（点击展开/收起）</summary>
      <ol className="wc-root-process-list">
        <li>
          记忆 <strong>“词根缀源 → 词根缀源的含义”</strong>，及整体拼接后的含义/意象。
        </li>
        <li>
          在“加权记忆”模块里，用 词根缀源 理解、联系、<DerivationTerm /> 出 <strong>各个含义/本义</strong>
          （一些难导出的可试图构造逻辑，实在不行则直接接纳式地记忆）。
          <details className="wc-root-process-note">
            <summary>具体而言</summary>
            具体而言，可根据实际场景、词性、作用对象等推出、联系或理解 “词根缀源 → 各实际含义”，从而实现记忆。
          </details>
        </li>
        <li>
          之后白板页复习也是根据 词根缀源 来推导、回忆含义/本义，通过 “加权记忆”模块来针对未能想到的映射或含义/本义针对性记忆、加强巩固。
        </li>
      </ol>
      {/* 0.21.0：用户要求追加的两条建议（与 MePage/README 口径一致） */}
      <ul className="wc-root-process-tips" data-testid="wc-root-process-tips">
        <li>{ROOT_PROCESS_TIP_WHITEBOARD}</li>
        <li>{ROOT_PROCESS_TIP_REMEMBER_BY_BASE_WORD}</li>
      </ul>
    </details>
  )
}
