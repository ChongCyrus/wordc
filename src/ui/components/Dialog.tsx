import { useEffect } from 'react'
import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useDraggableDialog } from './useDraggableDialog'

export interface DialogProps {
  open: boolean
  title: string
  onClose: () => void
  children?: ReactNode
  actions?: ReactNode
  /** 点遮罩/Esc 是否可关闭（表单提交中可关掉） */
  dismissable?: boolean
  /** 额外遮罩 class（如需要盖在生成式浮层之上） */
  overlayClassName?: string
  /** 稳定测试选择器（data-testid） */
  testId?: string
  /**
   * 0.21.0：是否支持拖动标题栏移动位置（默认 true）。
   * 需要「整块内容一起手动拖动/手势」的浮层（如白板手势层）可传 false。
   */
  draggable?: boolean
}

/** 对话框（180ms scale 淡入；Esc/点遮罩关闭；标题栏可拖动移动，双击复位） */
export function Dialog({
  open,
  title,
  onClose,
  children,
  actions,
  dismissable = true,
  overlayClassName,
  testId,
  draggable = true,
}: DialogProps) {
  const drag = useDraggableDialog({ enabled: draggable && open, resetKey: open })
  useEffect(() => {
    if (!open || !dismissable) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [dismissable, onClose, open])

  if (!open) return null

  const content = (
    <div
      className={`mm-mask${overlayClassName ? ` ${overlayClassName}` : ''}`}
      role="presentation"
      onClick={() => {
        if (dismissable) onClose()
      }}
    >
      <div
        className={`mm-dialog${drag.dragging ? ' is-dragging' : ''}${draggable ? ' is-draggable' : ''}${
          drag.offset.x !== 0 || drag.offset.y !== 0 ? ' is-moved' : ''
        }`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        data-testid={testId}
        ref={drag.dialogRef}
        style={
          draggable && (drag.offset.x !== 0 || drag.offset.y !== 0)
            ? { transform: `translate(${drag.offset.x}px, ${drag.offset.y}px)` }
            : undefined
        }
        onClick={(event) => event.stopPropagation()}
      >
        <h2
          className="mm-dialog-title"
          {...(draggable ? { 'data-testid': 'mm-dialog-title' } : {})}
          onPointerDown={draggable ? drag.onPointerDown : undefined}
          onDoubleClick={draggable ? drag.reset : undefined}
          title={draggable ? '可按住拖动此标题移动窗口（双击复位）' : undefined}
        >
          {title}
        </h2>
        {children ? <div className="mm-dialog-body">{children}</div> : null}
        {actions ? <div className="mm-dialog-actions">{actions}</div> : null}
      </div>
    </div>
  )

  // task-260：挂到 body，避免首页/页面 transform 影响 fixed 遮罩与层级
  if (typeof document === 'undefined') return content
  return createPortal(content, document.body)
}

export interface ConfirmDialogProps {
  open: boolean
  title: string
  body?: ReactNode
  confirmLabel?: string
  cancelLabel?: string
  /** 确认按钮红色（删除/清空等危险操作） */
  danger?: boolean
  busy?: boolean
  onConfirm: () => void
  onCancel: () => void
}

/** 二次确认框（删除词库/清空数据/退出） */
export function ConfirmDialog({
  open,
  title,
  body,
  confirmLabel = '确定',
  cancelLabel = '取消',
  danger = false,
  busy = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  return (
    <Dialog
      open={open}
      title={title}
      onClose={onCancel}
      dismissable={!busy}
      actions={
        <>
          <button type="button" className="mm-btn" onClick={onCancel} disabled={busy}>
            {cancelLabel}
          </button>
          <button
            type="button"
            className={`mm-btn ${danger ? 'mm-btn--danger' : 'mm-btn--primary'}`}
            onClick={onConfirm}
            disabled={busy}
          >
            {busy ? '处理中…' : confirmLabel}
          </button>
        </>
      }
    >
      {body}
    </Dialog>
  )
}
