/**
 * 0.20.0：词根缀树「含义集覆盖」的持久化（AI 简化 / 用户整理）。
 *
 * 存储口径（遵循 0.16 架构：SQLite = 唯一事实源，IDB = cache）：
 * - content_kv：`kind='meta'`、`key='meta:rootAffixOverride:<type>:<text>'`、`json=JSON.stringify(override)`；
 * - IDB meta：同样的 key（去掉 `meta:` 前缀），作为读 cache；
 * - `rootAffixOverride:` 已登记进 `CONTENT_META_PREFIXES`，因此会随内容快照/备份/恢复/差集一起走，
 *   不会被"清缓存/重建 cache"抹掉（重建时从 content_kv 重新 apply 回 IDB meta）。
 *
 * key：`<type>:<normalizeAffixText(text)>`（type ∈ prefix/root/suffix/other），与
 * `buildRootAffixTree` 的节点 `${type}:${normalizedText}` 完全一致。
 *
 * 写入语义：整条覆盖（overrides 是「某个词根缀当前应该展示的含义集」）；删除写 tombstone。
 */
import { getDb } from './db'
import { getContentWriteSource } from './content-write-source'
import { writeContentRows } from './content-store'
import { normalizeAffixText } from './root-affix'

export const ROOT_AFFIX_OVERRIDE_PREFIX = 'rootAffixOverride:'

export type RootAffixOverrideSource = 'ai' | 'user'

export interface RootAffixTreeOverride {
  /** 覆盖后的含义集（已由 AI/用户整理） */
  meanings: string[]
  /** 写入时间 epoch ms */
  at: number
  source: RootAffixOverrideSource
  /** AI 生成的模型名（source=ai 时记录，便于溯源） */
  model?: string
  /** 可选备注（用户整理时写） */
  note?: string
}

export type RootAffixTreeOverrideMap = Record<string, RootAffixTreeOverride>

const TYPES = new Set(['prefix', 'root', 'suffix', 'other'])
/** 含义条数上限（与 AI 校验同口径，避免历史脏数据无限大） */
const MAX_MEANINGS = 8
/** 单条含义长度上限 */
const MAX_MEANING_CHARS = 80

function normalizeType(type: string): string {
  return TYPES.has(type) ? type : 'other'
}

/** 覆盖 key：`<type>:<归一化词根缀文本>` */
export function rootAffixOverrideKey(type: string, text: string): string {
  return `${normalizeType(type)}:${normalizeAffixText(text)}`
}

/** 校验并规范化一条 override；非法返回 null（读取/写入都走它，fail-closed 不吞坏数据） */
export function normalizeRootAffixTreeOverride(raw: unknown): RootAffixTreeOverride | null {
  if (!raw || typeof raw !== 'object') return null
  const value = raw as Partial<RootAffixTreeOverride>
  if (!Array.isArray(value.meanings)) return null
  const meanings: string[] = []
  const seen = new Set<string>()
  for (const item of value.meanings) {
    if (typeof item !== 'string') return null
    const text = item.trim()
    if (!text || text.length > MAX_MEANING_CHARS) continue
    const dedup = text.toLowerCase()
    if (seen.has(dedup)) continue
    seen.add(dedup)
    meanings.push(text)
  }
  if (meanings.length === 0 || meanings.length > MAX_MEANINGS) return null
  const source = value.source === 'user' ? 'user' : 'ai'
  const at = Number.isFinite(value.at) ? Number(value.at) : Date.now()
  return {
    meanings,
    at,
    source,
    ...(typeof value.model === 'string' && value.model.trim() ? { model: value.model.trim() } : {}),
    ...(typeof value.note === 'string' && value.note.trim() ? { note: value.note.trim() } : {}),
  }
}

/**
 * 读取全部覆盖（读 IDB meta cache；损坏行忽略并计入 invalid）。
 * 注意：IDB 是 cache，内容 cache 重建/恢复后会由 content_kv 重新应用，读路径与其它内容一致。
 */
export async function loadRootAffixTreeOverrides(): Promise<{
  overrides: RootAffixTreeOverrideMap
  invalid: number
}> {
  const db = getDb()
  const rows = await db.meta.toArray()
  const overrides: RootAffixTreeOverrideMap = {}
  let invalid = 0
  for (const row of rows) {
    const key = String(row?.key ?? '')
    if (!key.startsWith(ROOT_AFFIX_OVERRIDE_PREFIX)) continue
    const suffix = key.slice(ROOT_AFFIX_OVERRIDE_PREFIX.length)
    const separator = suffix.indexOf(':')
    if (separator <= 0) {
      invalid += 1
      continue
    }
    const normalized = normalizeRootAffixTreeOverride((row as { value?: unknown }).value)
    if (!normalized) {
      invalid += 1
      continue
    }
    overrides[suffix] = normalized
  }
  return { overrides, invalid }
}

export interface SaveRootAffixTreeOverridesResult {
  ok: boolean
  written: number
  revision: number
  error?: string
}

/**
 * 写入/覆盖若干条 override（整条替换；不可变）。
 * - sqlite 写源：先 contentWrite（失败直接抛/返回失败，不写 IDB，避免 cache 领先事实源），
 *   再写 IDB meta，并标内容 cache 已跟上该 revision；
 * - idb 写源（浏览器/测试）：只写 IDB meta。
 */
export async function saveRootAffixTreeOverrides(
  entries: RootAffixTreeOverrideMap,
): Promise<SaveRootAffixTreeOverridesResult> {
  const clean: Array<{ key: string; override: RootAffixTreeOverride }> = []
  for (const [key, value] of Object.entries(entries)) {
    const separator = key.indexOf(':')
    if (separator <= 0) return { ok: false, written: 0, revision: 0, error: `非法覆盖 key：${key}` }
    if (!normalizeAffixText(key.slice(separator + 1))) return { ok: false, written: 0, revision: 0, error: `词根缀文本为空：${key}` }
    const normalized = normalizeRootAffixTreeOverride(value)
    if (!normalized) return { ok: false, written: 0, revision: 0, error: `非法覆盖内容：${key}` }
    clean.push({ key, override: normalized })
  }
  if (clean.length === 0) return { ok: true, written: 0, revision: 0 }

  const db = getDb()
  const source = await getContentWriteSource()
  if (source === 'sqlite') {
    const result = await writeContentRows(
      clean.map(({ key, override }) => ({
        key: `meta:${ROOT_AFFIX_OVERRIDE_PREFIX}${key}`,
        kind: 'meta' as const,
        json: JSON.stringify(override),
        updatedAt: Date.now(),
      })),
    )
    if (!result.ok) return { ok: false, written: 0, revision: result.revision, error: result.error ?? '内容写入失败' }
    try {
      const now = Date.now()
      for (const { key, override } of clean) {
        await db.meta.put({ key: `${ROOT_AFFIX_OVERRIDE_PREFIX}${key}`, value: override, updatedAt: now } as never)
      }
      const { noteContentIdbCacheApplied } = await import('./idb-cache')
      await noteContentIdbCacheApplied({ revision: result.revision, full: false, reason: 'root-affix-override-applied' }).catch(() => undefined)
    } catch {
      const { markContentIdbCacheDirty } = await import('./idb-cache')
      await markContentIdbCacheDirty('root-affix-override-cache-write-failed').catch(() => undefined)
    }
    dispatchChanged(clean.map((item) => item.key))
    return { ok: true, written: clean.length, revision: result.revision }
  }

  const now = Date.now()
  for (const { key, override } of clean) {
    await db.meta.put({ key: `${ROOT_AFFIX_OVERRIDE_PREFIX}${key}`, value: override, updatedAt: now } as never)
  }
  dispatchChanged(clean.map((item) => item.key))
  return { ok: true, written: clean.length, revision: 0 }
}

/** 删除若干条 override（tombstone；sqlite 写源下同步删 IDB meta） */
export async function deleteRootAffixTreeOverrides(keys: string[]): Promise<SaveRootAffixTreeOverridesResult> {
  const valid = keys.filter((key) => {
    const separator = key.indexOf(':')
    return separator > 0 && Boolean(normalizeAffixText(key.slice(separator + 1)))
  })
  if (valid.length === 0) return { ok: true, written: 0, revision: 0 }
  const db = getDb()
  const source = await getContentWriteSource()
  if (source === 'sqlite') {
    const result = await writeContentRows(
      valid.map((key) => ({
        key: `meta:${ROOT_AFFIX_OVERRIDE_PREFIX}${key}`,
        kind: 'meta' as const,
        json: 'null',
        deleted: true,
        updatedAt: Date.now(),
      })),
    )
    if (!result.ok) return { ok: false, written: 0, revision: result.revision, error: result.error ?? '内容删除失败' }
    for (const key of valid) await db.meta.delete(`${ROOT_AFFIX_OVERRIDE_PREFIX}${key}`).catch(() => undefined)
    const { noteContentIdbCacheApplied } = await import('./idb-cache')
    await noteContentIdbCacheApplied({ revision: result.revision, full: false, reason: 'root-affix-override-deleted' }).catch(() => undefined)
    dispatchChanged(valid, true)
    return { ok: true, written: valid.length, revision: result.revision }
  }
  for (const key of valid) await db.meta.delete(`${ROOT_AFFIX_OVERRIDE_PREFIX}${key}`).catch(() => undefined)
  dispatchChanged(valid, true)
  return { ok: true, written: valid.length, revision: 0 }
}

function dispatchChanged(keys: string[], deleted = false): void {
  try {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('momo:content-changed', { detail: { type: 'root-affix-override', keys, deleted } }))
    }
  } catch {
    /* ignore */
  }
}
