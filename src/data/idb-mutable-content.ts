/**
 * 0.19 H-2：seed 前的「IDB 是否还有不可再生的用户可变内容」探测。
 *
 * 背景（审计A task-336 发现的高危缺口）：
 * 删除 v15 时丢掉了旧守卫 `E_V15_LEGACY_KV_EMPTY`（见 0.19 前的 content-migration-plan.ts）。
 * 现在的 seed 门禁只看 `content_kv` 是否为空：
 *
 *   native + content_kv 空 + IDB 仍有自定义 deck/词/笔记
 *   → 判为空库 → seed 灌入内置内容 → 后续 cache 重建会 clear 内容表
 *   → IDB-only 用户内容被永久删除，且内容备份从 content_kv 生成也不含它们 → 救不回
 *
 * 本模块只做只读探测，不写任何库。调用方据此决定「是否允许 seed」。
 *
 * 口径（与旧 countIdbMutableContent 等价，并针对 0.17 seed 库的构成做精确化）：
 * - 自定义 deck：非内置 id、且无 builtinKey、且 source !== 'builtin'
 * - 自定义词：custom === true，或所属 deck 非内置
 * - 用户 overlay：内置 deck 上「存在用户可编辑 overlay 字段」的词
 *   —— 注意 seed 库自带的 word-overlay（词根/本义/引申图）是**可再生产内容**，
 *      这里不能把它们当成用户内容，否则全新安装会被自己拦下。判定见 isRegenerableOverlay。
 * - packs / packItems / contentRejects：seed 库自带 1 个 semantics pack + 5528 item，
 *   同样可再生产 → 只统计「非 seed 来源」的包与其条目。
 */

import { getDb } from './db'
import { DECK_SOURCES } from './builtin/deck-sources'
import { WORD_OVERLAY_FIELDS } from './content-snapshot'

/** seed 内容库里那个内置语义包的 id 前缀（与 public/seed/content.db 一致） */
const SEED_PACK_ID_PREFIXES = ['dagang-semantics-full']

export interface IdbMutableContentCounts {
  /** 非内置 deck 数 */
  customDecks: number
  /** custom===true 或属于非内置 deck 的词数 */
  customWords: number
  /** 内置 deck 上带「用户可编辑 overlay」的词数（不含 seed 可再生 overlay） */
  userOverlays: number
  /** 非 seed 来源的 pack 数 */
  packs: number
  /** 非 seed 来源 pack 的条目数 */
  packItems: number
  /** contentRejects 行数（用户拒绝过的 AI 内容，不可再生） */
  rejects: number
  /** 合计 */
  total: number
}

function builtinDeckIdSet(): Set<string> {
  return new Set(DECK_SOURCES.map((source) => source.deckId))
}

function isSeedPackId(id: string): boolean {
  return SEED_PACK_ID_PREFIXES.some((prefix) => id.startsWith(prefix))
}

/**
 * 判断某个 word 上的 overlay 字段是否「用户产生」，而不是 seed 库灌入的可再生内容。
 *
 * seed 库自带的 word-overlay 只包含 AI 生成的可再生字段：
 *   rootEtymology / rootEtymologyCheckedAt / rootEtymologyVersion / coreSenses 系列 / rareMark 系列 / derivationMap
 * 而下列字段只能由用户操作产生（手写笔记/助记/隐藏/标记），属于不可再生内容：
 *   userNotes / userMnemonics / hiddenMnemonicKeys / maimemoVocId / ncMeaningIds / rareMeaningIds
 *
 * 为稳妥起见采用**白名单式**判定：只要出现任一「用户专属字段」即视为用户内容；
 * 其余 overlay 字段（含未知新字段）不单独构成用户内容，避免误拦全新安装。
 */
const USER_ONLY_OVERLAY_FIELDS = [
  'userNotes',
  'userMnemonics',
  'hiddenMnemonicKeys',
  'maimemoVocId',
  'ncMeaningIds',
  'rareMeaningIds',
] as const

function hasUserOverlayField(word: Record<string, unknown>): boolean {
  return USER_ONLY_OVERLAY_FIELDS.some((field) => word[field] !== undefined)
}

/** 仅用于「该词是否存在任何 overlay 字段」的通用判定（诊断用） */
function hasAnyOverlayField(word: Record<string, unknown>): boolean {
  return WORD_OVERLAY_FIELDS.some((field) => word[field] !== undefined)
}

/**
 * 只读统计 IDB 中的不可再生用户可变内容。
 * 读取失败会向上抛错 —— 调用方（seed 门禁）必须按 fail-closed 处理：
 * 探测失败时**不 seed**，宁可这次不灌内置内容，也不能把「读不到」当成「空库」而误删用户数据。
 */
export async function countIdbMutableContent(): Promise<IdbMutableContentCounts> {
  const db = getDb()
  const [decks, words, packs, packItems, rejects] = await Promise.all([
    db.decks.toArray(),
    db.words.toArray(),
    db.packs.toArray(),
    db.packItems.toArray(),
    db.contentRejects.count(),
  ])

  const builtinIds = builtinDeckIdSet()
  const isBuiltinDeck = (deck: { id: string; builtinKey?: string; source?: string }): boolean =>
    builtinIds.has(deck.id) || Boolean(deck.builtinKey) || deck.source === 'builtin'

  const builtinDeckIds = new Set(decks.filter((deck) => isBuiltinDeck(deck as never)).map((deck) => deck.id))
  const customDecks = decks.filter((deck) => !isBuiltinDeck(deck as never)).length
  const customWords = words.filter((word) => word.custom === true || !builtinDeckIds.has(word.deckId)).length
  const userOverlays = words.filter(
    (word) => builtinDeckIds.has(word.deckId) && hasUserOverlayField(word as unknown as Record<string, unknown>),
  ).length

  const customPacks = packs.filter((pack) => !isSeedPackId(pack.id))
  const customPackIds = new Set(customPacks.map((pack) => pack.id))
  const customPackItems = packItems.filter((item) => customPackIds.has(item.packId)).length

  const total = customDecks + customWords + userOverlays + customPacks.length + customPackItems + rejects
  return {
    customDecks,
    customWords,
    userOverlays,
    packs: customPacks.length,
    packItems: customPackItems,
    rejects,
    total,
  }
}

/** 诊断用：该词是否存在任何 overlay 字段（导出供测试/诊断复用） */
export function wordHasAnyOverlay(word: Record<string, unknown>): boolean {
  return hasAnyOverlayField(word)
}
