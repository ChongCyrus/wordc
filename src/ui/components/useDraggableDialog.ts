/**
 * 0.21.0：让 `Dialog` 这类居中弹窗支持「拖拽标题栏移动位置」。
 *
 * 设计要点（真机 WebView 视角）：
 * - 只在标题栏（`dialog-head`）上响应拖动，正文里的输入框/选择/滚动不受影响；
 * - 位置用 `translate(dx, dy)` 施加到弹窗本体，不改布局流，关闭即复位（每次打开都从居中开始）；
 * - 位移做**边界钳制**：拖完至少留一部分在视口内，不会把窗口拖丢；
 * - 用 Pointer Events（WebView 支持），`setPointerCapture` 保证手指出界也能继续跟随；
 * - **监听在 pointerdown 里立即挂到 window**（不等 React 重渲染），避免快速拖动丢第一帧；
 * - 拖动期间阻止文本选中与页面滚动；双击标题栏复位到居中。
 */
import { useCallback, useEffect, useRef, useState } from 'react'

export interface DraggableOffset {
  x: number
  y: number
}

/** 拖动时至少保留在视口内的最小可见宽/高（px），避免把弹窗拖丢 */
export const DRAG_MIN_VISIBLE = 48

export interface DraggableDialogOptions {
  /** 是否启用（默认启用） */
  enabled?: boolean
  /** 复位时机：`resetKey` 变化时清零（通常传 open） */
  resetKey?: unknown
}

export interface DraggableDialogHandle {
  offset: DraggableOffset
  /** 绑到标题栏的 pointerdown */
  onPointerDown: (event: React.PointerEvent<HTMLElement>) => void
  /** 绑到弹窗根节点的 ref（用于计算边界） */
  dialogRef: React.MutableRefObject<HTMLDivElement | null>
  /** 复位到居中 */
  reset: () => void
  /** 是否正在拖动（用于加 class 提升层级/阴影） */
  dragging: boolean
}

/** 把位移钳制在「弹窗至少 DRAG_MIN_VISIBLE 仍在视口内」的范围 */
export function clampDragOffset(
  offset: DraggableOffset,
  rect: { left: number; top: number; width: number; height: number },
  viewport: { width: number; height: number },
  margin = DRAG_MIN_VISIBLE,
): DraggableOffset {
  const minX = -(rect.left + rect.width - margin)
  const maxX = viewport.width - margin - rect.left
  const minY = -(rect.top + rect.height - margin)
  const maxY = viewport.height - margin - rect.top
  return {
    x: Math.min(maxX, Math.max(minX, offset.x)),
    y: Math.min(maxY, Math.max(minY, offset.y)),
  }
}

function viewportSize(): { width: number; height: number } {
  if (typeof window === 'undefined') return { width: 0, height: 0 }
  return {
    width: window.innerWidth || document.documentElement.clientWidth || 0,
    height: window.innerHeight || document.documentElement.clientHeight || 0,
  }
}

export function useDraggableDialog(options: DraggableDialogOptions = {}): DraggableDialogHandle {
  const { enabled = true, resetKey } = options
  const [offset, setOffset] = useState<DraggableOffset>({ x: 0, y: 0 })
  const [dragging, setDragging] = useState(false)
  const dialogRef = useRef<HTMLDivElement | null>(null) as React.MutableRefObject<HTMLDivElement | null>
  /** 位移的最新值（监听器里读它，避免依赖 state 造成监听器反复重建） */
  const offsetRef = useRef<DraggableOffset>({ x: 0, y: 0 })
  const cleanupRef = useRef<(() => void) | null>(null)

  const applyOffset = useCallback((next: DraggableOffset) => {
    offsetRef.current = next
    setOffset(next)
  }, [])

  const detach = useCallback(() => {
    cleanupRef.current?.()
    cleanupRef.current = null
  }, [])

  const reset = useCallback(() => {
    detach()
    setDragging(false)
    applyOffset({ x: 0, y: 0 })
  }, [applyOffset, detach])

  // 每次打开（resetKey 变化）都从居中开始，避免上次拖到的位置带过来
  useEffect(() => {
    reset()
  }, [reset, resetKey])

  // 卸载时清理全局监听
  useEffect(() => detach, [detach])

  const onPointerDown = useCallback(
    (event: React.PointerEvent<HTMLElement>) => {
      if (!enabled) return
      if (event.button != null && event.button !== 0) return
      const target = event.target as HTMLElement | null
      // 标题栏上的按钮（关闭等）不触发拖动
      if (target?.closest('button, a, input, select, textarea')) return
      const dialog = dialogRef.current
      if (!dialog) return

      const startX = event.clientX
      const startY = event.clientY
      const base = offsetRef.current
      // 未位移时的位置（rect 已含当前 translate）
      const rect = dialog.getBoundingClientRect()
      const baseRect = {
        left: rect.left - base.x,
        top: rect.top - base.y,
        width: rect.width,
        height: rect.height,
      }
      const viewport = viewportSize()

      const move = (native: PointerEvent) => {
        native.preventDefault()
        applyOffset(
          clampDragOffset(
            { x: base.x + (native.clientX - startX), y: base.y + (native.clientY - startY) },
            baseRect,
            viewport,
          ),
        )
      }
      const end = () => {
        detach()
        setDragging(false)
      }

      detach()
      window.addEventListener('pointermove', move, { passive: false })
      window.addEventListener('pointerup', end)
      window.addEventListener('pointercancel', end)
      cleanupRef.current = () => {
        window.removeEventListener('pointermove', move)
        window.removeEventListener('pointerup', end)
        window.removeEventListener('pointercancel', end)
      }
      setDragging(true)
      try {
        event.currentTarget.setPointerCapture?.(event.pointerId)
      } catch {
        /* 某些 WebView 不支持 capture，降级为全局跟随 */
      }
    },
    [applyOffset, detach, enabled],
  )

  return { offset, onPointerDown, dialogRef, reset, dragging }
}
