/**
 * 页面「设计上的父级」推导（2026-12-08 用户需求）
 *
 * 用户明确指出：手机返回键应回到**设计上的上一级页面**，
 * 而不是「用户真实访问时间上的上一页」（浏览器历史）。
 *
 * 例：从「我的」→「AI 生成任务」→「查看详情」（详情是页内状态，不是路由），
 * 再按返回，应该回到「AI 生成任务」列表，而不是碰巧上一次访问的页面。
 *
 * 因此这里按路由层级显式声明父级，返回键永远走这张表，
 * 不依赖 history 栈（history 会被 tab 切换、直接打开链接等打乱）。
 */

/** 固定父级（无动态参数的路由） */
const STATIC_PARENT: Record<string, string> = {
  '/temp-review': '/',
  '/today': '/',
  '/stats/ranking': '/stats',
  '/me': '/',
  '/me/settings': '/me',
  '/me/jobs': '/me',
  '/me/debug': '/me',
  '/me/import-export': '/me',
  '/me/about': '/me',
  '/root-affix-tree': '/decks',
}

/**
 * 推导某路径在设计上的父级。
 * 返回 null 表示已是根级（首页或各 tab 首屏），此时返回键应交还系统（退出应用）。
 */
export function parentPathOf(pathname: string): string | null {
  const path = pathname.replace(/\/+$/, '') || '/'
  if (path === '/') return null
  /*
   * 各 tab 首屏（底部导航一级页）的设计父级是**首页**。
   * 2026-12-08 用户澄清：应按设计层级返回，不是时间历史；
   * 因此 tab 页按返回键回首页（而不是交给 WebView 历史，那会跳回时间上的上一页）。
   */
  const ROOT_TABS = new Set(['/decks', '/stats', '/me', '/today', '/study'])
  if (ROOT_TABS.has(path)) return '/'
  const direct = STATIC_PARENT[path]
  if (direct !== undefined) return direct

  // 动态路由：/decks/:deckId/...
  const seg = path.split('/').filter(Boolean)
  if (seg[0] === 'decks') {
    if (seg.length === 2) return '/decks' // /decks/:deckId
    if (seg.length === 3) {
      // /decks/:deckId/units | filter | generate
      return `/decks/${seg[1]}`
    }
    if (seg.length === 4) {
      // /decks/:deckId/units/:chapter | words/:wordId
      if (seg[2] === 'units') return `/decks/${seg[1]}/units`
      if (seg[2] === 'words') return `/decks/${seg[1]}/filter`
    }
    return '/decks'
  }
  // 未登记路径：回首页兜底
  return '/'
}
