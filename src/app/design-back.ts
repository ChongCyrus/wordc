/**
 * 统一的「设计层级返回」（2026-12-08）
 *
 * 背景：用户三次报障，按手机返回键返回的是「时间上的上一页」而非设计父级。
 * 根因不止一处——凡是**返回 false** 的 handler，原生都会走 fallbackBack()：
 *   fallbackBack() → webView.canGoBack() ? goBack() : 退出
 * 也就是回到浏览历史，即「时间上的上一页」。
 *
 * 因此约定：**任何页面的返回键处理，绝不能用 return false 表示「我不管了」**，
 * 必须交给本函数按设计层级兜底。只有真正需要退出应用（首页）时才返回 false
 * （且仅在非原生环境下）。
 */

type NavigateFn = (to: string, opts?: { replace?: boolean }) => void

interface BridgeLike {
  MomoBridge?: { exitApp?: () => string }
}

/**
 * 按设计层级返回一层。
 * @returns true 表示已消费返回事件（原生不要再 fallback）
 */
export function goToDesignParent(pathname: string, navigate: NavigateFn): boolean {
  // 动态导入避免循环依赖（nav-parent 无依赖，可直接 require 语义）
  const parent = parentOf(pathname)
  if (parent === null) {
    /*
     * 已在首页：设计上没有更上一层 → 退出应用。
     * 不能返回 false：那会让原生先 webView.goBack()（时间回退）。
     */
    const bridge = (window as unknown as BridgeLike).MomoBridge
    if (typeof bridge?.exitApp === 'function') {
      bridge.exitApp()
      return true
    }
    // 非原生（浏览器）：交还系统
    return false
  }
  navigate(parent, { replace: true })
  return true
}

// 与 nav-parent.ts 保持单一实现：这里只做 re-export 前的本地引用
import { parentPathOf as parentOf } from './nav-parent'
