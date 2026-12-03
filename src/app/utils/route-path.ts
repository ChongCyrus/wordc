/**
 * 当前路由路径解析（HashRouter 感知）。
 *
 * 历史坑（2026-12-03 perf 修复）：App 用 HashRouter，学习页 URL 是 `#/study`，
 * `window.location.pathname` 在 WebView 里是 `/android_asset/index.html`、
 * 在浏览器里是 `/`，**永远不等于 `/study`**。
 * 因此任何 `location.pathname === '/study'` 的判断都是恒假死代码
 * （曾导致「学习页内延后检查点」与「学习时不启动自动备份」两道保护同时失效）。
 *
 * 这里统一给出「真实路由 path」，同时兼容 HashRouter（本应用）与
 * BrowserRouter（万一将来切换或有测试环境）：
 * - 有 hash 且以 `#/` 开头 → 取 hash 部分
 * - 否则 → 取 pathname
 *
 * 纯函数、不依赖 React / router 运行时，data 层可直接引用。
 */

/** 从 URL 字符串解析路由 path（含前导 `/`，不含 query/hash 之外的参数） */
export function parseRoutePath(href: string): string {
  if (!href) return '/'
  let url: URL
  try {
    url = new URL(href, 'http://localhost')
  } catch {
    return '/'
  }
  // HashRouter：#/study、#/decks/dagang、#/study?x=1
  const hash = url.hash
  if (hash.startsWith('#/')) {
    const raw = hash.slice(1) // '/study?x=1' / '/decks/dagang'
    const q = raw.indexOf('?')
    return q >= 0 ? raw.slice(0, q) : raw
  }
  // BrowserRouter：/study
  return url.pathname || '/'
}

/** 当前路由 path；SSR / 无 window 时返回 '/' */
export function currentRoutePath(): string {
  if (typeof window === 'undefined' || !window.location) return '/'
  const loc = window.location
  // 优先用 href 统一解析（hash 与 pathname 都能覆盖）
  return parseRoutePath(loc.href ?? '')
}

/** 是否处于学习页（`/study` 及其子路径） */
export function isStudyRoute(path?: string): boolean {
  const p = path ?? currentRoutePath()
  return p === '/study' || p.startsWith('/study/')
}
