/**
 * 0.20.0/task-348（T5）：词根缀树 UI + 三个入口。
 *
 * 运行环境是 vitest node（项目无 jsdom / testing-library），因此：
 * - 交互（点击按钮 → 写 sessionStorage → navigate）用 react-dom/server 拿不到事件，
 *   这里把入口的「写存储 + 跳转」抽成纯函数 `openRootTree` / `createRootTreeOpeners` 直接测，
 *   并用源码断言保证按钮确实接到了这些函数；
 * - 渲染断言用 renderToStaticMarkup（纯展示组件无副作用）；
 * - 取词分批（≤500/批）用注入的假 data 依赖测，不碰 IndexedDB。
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it } from 'vitest'
// @ts-expect-error 项目未装 @types/node；仅测试 node 环境读取源码
import { readFileSync } from 'node:fs'
// @ts-expect-error 同上
import { fileURLToPath } from 'node:url'
import {
  ROOT_TREE_KEYS,
  ROOT_TREE_MAX_WORD_IDS,
  ROOT_TREE_PATH,
  buildRootTreeRequest,
  clearRootTreeRequest,
  createRootTreeOpeners,
  defaultRootTreeTitle,
  normalizeRootTreeWordIds,
  openRootTree,
  readRootTreeRequest,
  rootTreeScopeLabel,
} from '../../src/ui/root-tree/root-tree-entry'
import type { RootTreeStorageLike } from '../../src/ui/root-tree/root-tree-entry'
import {
  ROOT_TREE_ALL_MAX_WORDS,
  ROOT_TREE_NODE_WORDS_LIMIT,
  ROOT_TREE_WORD_PAGE_SIZE,
  buildRootTreeForWords,
  countTreeNodes,
  filterRootTree,
  hasOverride,
  nodeMeaningTexts,
  toRootAffixTreeWordInput,
} from '../../src/ui/root-tree/root-tree-model'
import {
  loadAllScopeWords,
  loadDeckFilterWordIds,
  loadWordsByIds,
  loadWordsForRequest,
} from '../../src/ui/root-tree/root-tree-source'
import { RootTreeView } from '../../src/ui/root-tree/RootTreeView'
import { RootTreeEntries } from '../../src/ui/home/RootTreeEntries'
import { RootTreeEntryButton } from '../../src/ui/root-tree/RootTreeEntryButton'
import RootAffixTreePage from '../../src/ui/decks/RootAffixTreePage'
import { buildRootAffixTree } from '../../src/data'
import type { RootAffixTreeResult, RootAffixTreeWordInput } from '../../src/data'
import type { RootTreeWordPageQuery } from '../../src/ui/root-tree/root-tree-source'

const src = (file: string) =>
  readFileSync(fileURLToPath(new URL(`../../src/${file}`, import.meta.url)), 'utf8')

class MemoryStorage implements RootTreeStorageLike {
  private map = new Map<string, string>()
  getItem(key: string): string | null {
    return this.map.has(key) ? (this.map.get(key) as string) : null
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value)
  }
  removeItem(key: string): void {
    this.map.delete(key)
  }
}

const noop = () => undefined

function words(): RootAffixTreeWordInput[] {
  return [
    {
      wordId: 'w1',
      headword: 'export',
      rootEtymology: {
        parts: [
          { type: 'prefix', text: 'ex-', meaning: '出、向外' },
          { type: 'root', text: 'port', meaning: '搬运' },
        ],
      },
    },
    {
      wordId: 'w2',
      headword: 'import',
      rootEtymology: {
        parts: [
          { type: 'prefix', text: 'im-', meaning: '进入' },
          { type: 'root', text: 'port', meaning: '搬运、运输' },
        ],
      },
    },
    {
      wordId: 'w3',
      headword: 'portable',
      rootEtymology: {
        parts: [
          { type: 'root', text: 'port', meaning: '搬运' },
          { type: 'suffix', text: '-able', meaning: '可…的' },
        ],
      },
    },
    { wordId: 'w4', headword: 'nothing' },
  ]
}

function tree(): RootAffixTreeResult {
  return buildRootTreeForWords(words())
}

describe('task-348 入口：写 sessionStorage + 导航', () => {
  it('当日单词入口：写 wordIds/source/title 并导航到树页', () => {
    const storage = new MemoryStorage()
    const navigated: string[] = []
    const openers = createRootTreeOpeners({
      navigate: (path) => navigated.push(path),
      storage,
    })
    expect(openers.openToday(['w1', 'w2', 'w1'])).toBe(true)
    expect(navigated).toEqual([ROOT_TREE_PATH])
    expect(JSON.parse(storage.getItem(ROOT_TREE_KEYS.wordIds) as string)).toEqual(['w1', 'w2'])
    expect(storage.getItem(ROOT_TREE_KEYS.source)).toBe('today')
    expect(storage.getItem(ROOT_TREE_KEYS.title)).toContain('当日单词')
  })

  it('全部英语词根缀入口：source=all，不写词集（树页自己分批拉）', () => {
    const storage = new MemoryStorage()
    const navigated: string[] = []
    createRootTreeOpeners({ navigate: (path) => navigated.push(path), storage }).openAll()
    expect(navigated).toEqual([ROOT_TREE_PATH])
    expect(storage.getItem(ROOT_TREE_KEYS.source)).toBe('all')
    expect(JSON.parse(storage.getItem(ROOT_TREE_KEYS.wordIds) as string)).toEqual([])
    expect(storage.getItem(ROOT_TREE_KEYS.title)).toBe('全部英语词根缀')
  })

  it('词库筛选入口：source=deck-filter + 标题带词库名', () => {
    const storage = new MemoryStorage()
    const navigated: string[] = []
    createRootTreeOpeners({ navigate: (path) => navigated.push(path), storage }).openDeckFilter({
      wordIds: ['w1', 'w3'],
      deckName: '考研商业词表',
    })
    expect(navigated).toEqual([ROOT_TREE_PATH])
    expect(storage.getItem(ROOT_TREE_KEYS.source)).toBe('deck-filter')
    expect(storage.getItem(ROOT_TREE_KEYS.title)).toBe('考研商业词表 · 词根缀树')
    expect(readRootTreeRequest(storage)?.wordIds).toEqual(['w1', 'w3'])
  })

  it('storage 不可用/写入抛错时不导航（入口给提示，不跳空页）', () => {
    const navigated: string[] = []
    const broken: RootTreeStorageLike = {
      getItem: () => null,
      setItem: () => {
        throw new Error('quota')
      },
      removeItem: () => undefined,
    }
    expect(
      openRootTree({ source: 'today', wordIds: ['w1'], navigate: (p) => navigated.push(p), storage: broken }),
    ).toBe(false)
    expect(
      openRootTree({ source: 'today', wordIds: ['w1'], navigate: (p) => navigated.push(p), storage: null }),
    ).toBe(false)
    expect(navigated).toEqual([])
  })

  it('读取：缺 source / 坏 JSON / 非法来源都返回 null 或空词集，不抛错', () => {
    const storage = new MemoryStorage()
    expect(readRootTreeRequest(storage)).toBeNull()
    storage.setItem(ROOT_TREE_KEYS.source, 'bogus')
    expect(readRootTreeRequest(storage)).toBeNull()
    storage.setItem(ROOT_TREE_KEYS.source, 'today')
    storage.setItem(ROOT_TREE_KEYS.wordIds, '{not json')
    expect(readRootTreeRequest(storage)?.wordIds).toEqual([])
    clearRootTreeRequest(storage)
    expect(readRootTreeRequest(storage)).toBeNull()
  })

  it('词集清洗：去空/去重保序/截断上限', () => {
    expect(normalizeRootTreeWordIds([' a ', '', 'a', 3, 'b', null])).toEqual(['a', 'b'])
    const many = Array.from({ length: ROOT_TREE_MAX_WORD_IDS + 10 }, (_, index) => `w${index}`)
    expect(normalizeRootTreeWordIds(many)).toHaveLength(ROOT_TREE_MAX_WORD_IDS)
  })

  it('范围说明文案与三个入口标题', () => {
    expect(rootTreeScopeLabel('deck-filter', 12)).toBe('词库筛选结果 12 词')
    expect(rootTreeScopeLabel('today', 8)).toBe('今日单词 8 词')
    expect(rootTreeScopeLabel('all', 5528)).toBe('全部英语词根缀（5528 词）')
    expect(defaultRootTreeTitle('deck-filter')).toBe('词库筛选词根缀树')
    expect(buildRootTreeRequest({ source: 'today', wordIds: ['w1'] }).returnTo).toBe('/')
  })

  it('三个入口按钮组件确实接到 openers（源码断言）', () => {
    const home = src('ui/home/RootTreeEntries.tsx')
    expect(home).toContain('createRootTreeOpeners')
    expect(home).toContain('openToday')
    expect(home).toContain('openAll')
    expect(home).toContain('home-root-tree-today')
    expect(home).toContain('home-root-tree-all')
    expect(home).toContain('disabled={!hasToday}')
    expect(home).toContain('ROOT_TREE_TODAY_EMPTY_HINT')

    const deck = src('ui/decks/DeckDetailPage.tsx')
    expect(deck).toContain('RootTreeEntryButton')
    expect(deck).toContain("to={`/decks/${encodeURIComponent(deckId)}/filter`}")
  })
})

describe('task-348 入口组件渲染', () => {
  it('首页两个入口：今日有词可点；今日为空时 disabled + title 说明', () => {
    const html = renderToStaticMarkup(
      createElement(RootTreeEntries, {
        todayWordIds: ['w1', 'w2'],
        navigate: noop,
        storage: new MemoryStorage(),
      }),
    )
    expect(html).toContain('当日单词词根缀树')
    expect(html).toContain('全部英语词根缀')
    expect(html).toContain('data-testid="home-root-tree-today"')
    expect(html).not.toContain('disabled=""')

    const empty = renderToStaticMarkup(
      createElement(RootTreeEntries, {
        todayWordIds: [],
        navigate: noop,
        storage: new MemoryStorage(),
      }),
    )
    expect(empty).toContain('disabled=""')
    expect(empty).toContain('今日计划为空')
  })

  it('词库详情入口按钮：文案「词根缀树」+ title 说明', () => {
    const html = renderToStaticMarkup(
      createElement(RootTreeEntryButton, {
        deckId: 'd1',
        deckName: '商业词表',
        query: { filter: 'all' },
        navigate: noop,
        storage: new MemoryStorage(),
      }),
    )
    expect(html).toContain('词根缀树')
    expect(html).toContain('当前筛选结果')
  })
})

describe('task-348 树构建/渲染', () => {
  it('构建：同词根合并 wordCount，组顺序 前缀→词根→后缀→其他', () => {
    const result = tree()
    expect(result.ok).toBe(true)
    expect(result.groups.map((group) => group.type)).toEqual(['prefix', 'root', 'suffix'])
    const rootGroup = result.groups.find((group) => group.type === 'root')
    const port = rootGroup?.nodes.find((node) => node.text === 'port')
    expect(port?.wordCount).toBe(3)
    expect(port?.words.slice(0, 3)).toEqual(['export', 'import', 'portable'])
    expect(port?.words.length).toBeLessThanOrEqual(ROOT_TREE_NODE_WORDS_LIMIT)
    expect(port?.meanings[0]?.text).toBe('搬运')
    // 搬运 出现在 export / import / portable 三个词的该 part 里
    expect(port?.meanings[0]?.count).toBe(3)
  })

  it('渲染：分组标题 + 词根缀 + 合并含义 + N 词', () => {
    const html = renderToStaticMarkup(
      createElement(RootTreeView, { tree: tree(), initialExpandedNodes: ['root:port'] }),
    )
    expect(html).toContain('前缀')
    expect(html).toContain('词根')
    expect(html).toContain('后缀')
    expect(html).toContain('port')
    expect(html).toContain('搬运')
    expect(html).toContain('3 词')
    // 展开节点后显示代表词
    expect(html).toContain('export')
    expect(html).toContain('import')
    expect(html).toContain('portable')
  })

  it('渲染：树页接入 AI 操作条（简化/生成/补词源/恢复原始）', () => {
    const page = src('ui/decks/RootAffixTreePage.tsx')
    expect(page).toContain('RootTreeAiActions')
    const actions = src('ui/root-tree/RootTreeAiActions.tsx')
    expect(actions).toContain('AI 简化')
    expect(actions).toContain('AI 生成')
    expect(actions).toContain('AI 补词源')
    expect(actions).toContain('恢复原始')
    expect(actions).toContain('simplifyRootAffixTree')
    expect(actions).toContain('generateRootAffixTreeEtymology')
  })

  it('搜索过滤：命中词根缀或含义；无命中 → 空组', () => {
    const all = tree()
    const byAffix = filterRootTree(all, 'PORT')
    expect(countTreeNodes(byAffix)).toBe(1)
    expect(byAffix.groups[0]?.nodes[0]?.text).toBe('port')
    const byMeaning = filterRootTree(all, '可…的')
    expect(countTreeNodes(byMeaning)).toBe(1)
    expect(filterRootTree(all, '').groups).toHaveLength(all.groups.length)
    expect(filterRootTree(all, 'zzz').groups).toHaveLength(0)
  })

  it('override：优先展示覆盖含义，可切回原始含义（原始 meanings 保留）', () => {
    const base = tree()
    const portNode = base.groups.find((group) => group.type === 'root')?.nodes[0]
    expect(portNode).toBeDefined()
    const withOverride = buildRootTreeForWords(words(), {
      // 注意：override 含义会走 normalizeAffixMeaning（全角括号转半角），这里用纯文本避免歧义
      'root:port': { meanings: ['搬运合并'], at: 1, source: 'ai', model: 'test' },
    })
    const node = withOverride.groups.find((group) => group.type === 'root')?.nodes[0]
    expect(hasOverride(node!)).toBe(true)
    expect(nodeMeaningTexts(node!, 'override')).toEqual(['搬运合并'])
    expect(nodeMeaningTexts(node!, 'raw')).toEqual(['搬运', '运输'])
    // 原始含义未被覆盖破坏
    expect(node?.meanings.map((meaning) => meaning.text)).toEqual(['搬运', '运输'])

    const html = renderToStaticMarkup(
      createElement(RootTreeView, {
        tree: withOverride,
        overrideAvailable: true,
        onToggleMeaningMode: noop,
        initialExpandedNodes: ['root:port'],
      }),
    )
    expect(html).toContain('搬运合并')
    expect(html).toContain('查看原始含义')
  })

  it('空数据：ok=false + 无分组（页面走空态）', () => {
    const empty = buildRootAffixTree([])
    expect(empty.ok).toBe(false)
    expect(empty.reason).toBe('no-words')
    expect(empty.groups).toHaveLength(0)
    const noEtymology = buildRootAffixTree([{ wordId: 'x', headword: 'x' }])
    expect(noEtymology.ok).toBe(false)
    expect(noEtymology.reason).toBe('no-root-etymology')
    const html = renderToStaticMarkup(createElement(RootTreeView, { tree: empty }))
    expect(html).toContain('rt-tree')
    expect(html).toContain('0 个词根缀')
  })

  it('Word → 树输入：id 映射到 wordId，空字段不丢', () => {
    expect(
      toRootAffixTreeWordInput({ id: 'd1:a', headword: 'a', deckId: 'd1' }),
    ).toEqual({ wordId: 'd1:a', headword: 'a', deckId: 'd1' })
  })
})

describe('task-348 取词路径（注入依赖，不碰 IndexedDB）', () => {
  const page = (ids: string[], total: number) => ({ words: ids.map((id) => ({ id })), total })

  it('词库筛选：按同一筛选条件分页收集全部 wordId', async () => {
    const calls: Array<{ deckId: string; query: RootTreeWordPageQuery }> = []
    const all = Array.from({ length: 1200 }, (_, index) => `w${index}`)
    const deps = {
      getWordsPage: async (deckId: string, query: RootTreeWordPageQuery = {}) => {
        calls.push({ deckId, query })
        const offset = Number(query.offset ?? 0)
        return page(all.slice(offset, offset + ROOT_TREE_WORD_PAGE_SIZE), all.length)
      },
    }
    const ids = await loadDeckFilterWordIds(
      { deckId: 'd1', filter: 'studied', search: ' port ', sort: 'alpha', direction: 'desc', dimension: 'meaning' },
      deps,
    )
    expect(ids).toHaveLength(1200)
    expect(ids[0]).toBe('w0')
    expect(calls.every((call) => call.deckId === 'd1')).toBe(true)
    expect(calls[0]?.query).toMatchObject({
      filter: 'studied',
      search: 'port',
      sort: 'alpha',
      direction: 'desc',
      limit: ROOT_TREE_WORD_PAGE_SIZE,
    })
    // 每批 ≤500
    expect(calls.every((call) => Number(call.query.limit) <= 500)).toBe(true)
  })

  it('全部英语词根缀：分批 ≤500/批，累计到上限停止', async () => {
    const limits: number[] = []
    const total = 1200
    const deps = {
      listDecks: async () => [{ id: 'builtin', builtinKey: 'kaoyan-2027-dagang', source: 'builtin' }],
      getWordsPage: async (_deckId: string, query: RootTreeWordPageQuery = {}) => {
        const limit = Number(query.limit)
        limits.push(limit)
        const offset = Number(query.offset ?? 0)
        const ids = Array.from(
          { length: Math.max(0, Math.min(limit, total - offset)) },
          (_, index) => `w${offset + index}`,
        )
        return page(ids, total)
      },
    }
    const words = await loadAllScopeWords(undefined, () => true, deps)
    expect(words).toHaveLength(total)
    expect(limits.every((limit) => limit <= ROOT_TREE_WORD_PAGE_SIZE)).toBe(true)
    expect(words[0]?.wordId).toBe('w0')
    expect(ROOT_TREE_ALL_MAX_WORDS).toBeGreaterThanOrEqual(total)
  })

  it('按 wordId 取词：分批 getWords（≤500/批）', async () => {
    const sizes: number[] = []
    const ids = Array.from({ length: 1100 }, (_, index) => `w${index}`)
    const deps = {
      getWords: async (chunk: readonly string[]) => {
        sizes.push(chunk.length)
        return chunk.map((id) => ({ id, headword: id }))
      },
    }
    const words = await loadWordsByIds(ids, undefined, () => true, deps)
    expect(words).toHaveLength(1100)
    expect(sizes.every((size) => size <= ROOT_TREE_WORD_PAGE_SIZE)).toBe(true)
    expect(sizes.length).toBe(3)
  })

  it('loadWordsForRequest：today 走 wordIds，all 走内置 deck 分页', async () => {
    const byId = await loadWordsForRequest({ source: 'today', wordIds: ['a'], title: 't', returnTo: '/' }, undefined, () => true, {
      getWords: async (chunk: readonly string[]) => chunk.map((id) => ({ id, headword: id })),
    })
    expect(byId.map((word) => word.wordId)).toEqual(['a'])
    const all = await loadWordsForRequest({ source: 'all', wordIds: [], title: 't', returnTo: '/' }, undefined, () => true, {
      listDecks: async () => [{ id: 'b', builtinKey: 'kaoyan-2027-dagang', source: 'builtin' }],
      getWordsPage: async () => page(['x'], 1),
    })
    expect(all.map((word) => word.wordId)).toEqual(['x'])
  })
})

describe('task-348 路由与页面接线', () => {
  it('router 注册 root-affix-tree 路由', () => {
    const router = src('app/router.tsx')
    expect(router).toContain("path: 'root-affix-tree'")
    expect(router).toContain('RootAffixTreePage')
  })

  it('树页：读 sessionStorage、分批取词、空态与 AI 占位、含义模式切换', () => {
    const pageSrc = src('ui/decks/RootAffixTreePage.tsx')
    expect(pageSrc).toContain('readRootTreeRequest')
    expect(pageSrc).toContain('loadWordsForRequest')
    expect(pageSrc).toContain('buildRootTreeForWords')
    expect(pageSrc).toContain('loadRootAffixTreeOverrides')
    expect(pageSrc).toContain('还没有可展示的词集')
    expect(pageSrc).toContain('没有匹配的词根缀')
    expect(pageSrc).toContain('RootTreeAiActions')
    expect(pageSrc).toContain('meaningMode')
  })

  it('首页挂载两个入口', () => {
    const home = src('ui/home/HomePage.tsx')
    expect(home).toContain('RootTreeEntries')
    expect(home).toContain('todayWordIds={homeData?.plan?.wordIds ?? []}')
  })

  it('树页空态（node SSR，sessionStorage 不可用 → 无词集）', () => {
    const html = renderToStaticMarkup(
      createElement(MemoryRouter, { initialEntries: ['/root-affix-tree'] }, createElement(RootAffixTreePage)),
    )
    // 0.20.0：首帧统一显示「正在读取词集」，避免冷启动闪一下「空词集」；
    // 读不到交接请求（客户端 effect 后）才进空态，空态带「重新读取」可一键重试。
    expect(html).toContain('正在读取词集')
    expect(src('ui/decks/RootAffixTreePage.tsx')).toContain('重新读取')
  })
})
