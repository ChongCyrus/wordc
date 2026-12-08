import type { ReactNode } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { parentPathOf } from '../../app/nav-parent'
import { ChevronLeftIcon } from './icons'

export interface PageShellProps {
  title: string
  /** 大标题（首页「今日」等） */
  hero?: boolean
  /** 返回目标路径（二级页） */
  backTo?: string
  actions?: ReactNode
  children: ReactNode
  /** 内容区不需要左右 16px 内边距时（如通栏列表） */
  flush?: boolean
}

/**
 * 页面容器：顶栏（返回/标题/右侧操作）+ 内容区（padding 0 16px）。
 * 底部 Tab 由 AppShell 统一渲染；本组件只管页面本身。
 */
export function PageShell({ title, hero = false, backTo, actions, children, flush = false }: PageShellProps) {
  const navigate = useNavigate()
  const location = useLocation()
  /*
   * 2026-12-08 用户澄清（二次修正）：返回应回到**设计上的父页面**，
   * 不是「时间上的上一页」。
   *
   * 上一版用 navigate(-1) 回退浏览历史 —— 这正是「时间上的返回」，
   * 会被 tab 切换、直接打开链接、多次跳转打乱。
   * 现在统一走 parentPathOf（与手机返回键同一套设计层级），
   * 只有推导不出时才回落到调用方给的 backTo。
   */
  const goBack = () => {
    const parent = parentPathOf(location.pathname)
    const target = parent ?? backTo
    if (!target) return
    navigate(target, { replace: true })
  }
  return (
    <div className={`mm-page${flush ? ' mm-page--flush' : ''}`}>
      <div className="mm-topbar">
        {backTo ? (
          <button type="button" className="mm-icon-btn" aria-label="返回" onClick={goBack}>
            <ChevronLeftIcon size={22} />
          </button>
        ) : null}
        <h1
          className={`mm-topbar-title${hero ? ' mm-topbar-title--hero' : ''}${
            backTo ? ' mm-topbar-title--center' : ''
          }`}
        >
          {title}
        </h1>
        {actions ? <div className="mm-topbar-actions">{actions}</div> : null}
      </div>
      {children}
    </div>
  )
}

/** 页内可复用的列表容器（mm-list 的语义别名） */
export function List({ children }: { children: ReactNode }) {
  return <div className="mm-list">{children}</div>
}
