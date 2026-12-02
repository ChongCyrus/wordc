/**
 * 0.23.0：一键标 nc 的预览弹窗。
 *
 * AI 建议「不能被生成元+例句语境推断出具体含义」的 c；用户可逐条取消勾选，
 * 点「应用」后与已有 nc **取并集**写入（不覆盖手工标记）。
 */
import { Dialog } from '../../components/Dialog'

export interface NcPreviewItem {
  meaningId: string
  pos?: string
  cn: string
  /** 0.23.1：AI 给的判定理由（便于核对为什么标/不标） */
  reason?: string
  /** 0.23.1：AI 构造的例句（可选） */
  exampleSentence?: string
}

export function NcMarkPreviewDialog({
  open,
  word,
  rootLabel,
  items,
  selected,
  busy = false,
  error = null,
  onToggle,
  onApply,
  onClose,
}: {
  open: boolean
  word: string
  /** 判定用的生成元（让用户知道依据） */
  rootLabel?: string
  items: NcPreviewItem[]
  selected: string[]
  busy?: boolean
  error?: string | null
  onToggle: (meaningId: string) => void
  onApply: () => void
  onClose: () => void
}) {
  return (
    <Dialog
      open={open}
      title={`一键标 nc · ${word}`}
      overlayClassName="mm-mask--above-generative"
      dismissable={!busy}
      testId="nc-mark-preview-dialog"
      onClose={onClose}
      actions={
        <>
          <button type="button" className="mm-btn" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button
            type="button"
            className="mm-btn mm-btn--primary"
            onClick={onApply}
            disabled={busy || selected.length === 0}
            data-testid="nc-mark-apply"
          >
            {busy ? '应用中…' : `标记为 nc（${selected.length}）`}
          </button>
        </>
      }
    >
      <div className="mm-caption" data-testid="nc-mark-intro">
        判定依据：把生成元
        {rootLabel ? `「${rootLabel}」` : ''}
        代入真实阅读理解例句（尤其考研）后，<strong>不能</strong>据语境推断出具体指代的含义才标 nc；能由语境/搭配/作用对象推断出来的不标。
      </div>
      {items.length === 0 ? (
        <div className="mm-caption" data-testid="nc-mark-empty">
          没有需要标记为 nc 的含义（AI 认为都能由语境推断）。
        </div>
      ) : (
        <div className="mm-list">
          {items.map((item) => (
            <label className="mm-row" key={item.meaningId}>
              <span className="mm-row-main">
                <span className="mm-row-title">
                  {item.pos ? `[${item.pos}] ` : ''}
                  {item.cn}
                </span>
                {item.reason ? <span className="mm-row-sub">理由：{item.reason}</span> : null}
                {item.exampleSentence ? (
                  <span className="mm-row-sub">例句：{item.exampleSentence}</span>
                ) : null}
              </span>
              <input
                type="checkbox"
                aria-label={`把「${item.cn}」标记为 nc`}
                checked={selected.includes(item.meaningId)}
                onChange={() => onToggle(item.meaningId)}
              />
            </label>
          ))}
        </div>
      )}
      {error ? <div className="mm-caption mm-danger-text">{error}</div> : null}
    </Dialog>
  )
}
