/**
 * 进度计数口径（2026-12-09 用户报障）
 *
 * 现象：186/186 (100%) 却仍「进行中」；成功 38 + 失败 76 = 114 ≠ 186。
 * 根因：
 *  1) processed 直接用 job.cursor，而 cursor 跑完会被设为 targets.length → 永远 100%
 *  2) success（results 去重）与 failed（失败记录数）口径不同、互不排斥，
 *     同一个词可能既算成功又算失败；相加不等于 total
 */
import './test-utils'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  createGenerationJob,
  getGenerationJobProgress,
  resetDatabase,
  updateGenerationJob,
} from '../../src/data'

async function jobWith(state: {
  total: number
  results?: string[]
  failed?: string[]
  cursor?: number
  status?: string
}) {
  const job = await createGenerationJob({
    kind: 'rare-meanings',
    source: 'test',
    targets: Array.from({ length: state.total }, (_, i) => ({
      wordId: `w${i}`,
      targetKey: `rare-meanings:w${i}`,
      headword: `w${i}`,
    })),
    targetTotal: state.total,
  })
  await updateGenerationJob(job.id, {
    ...(state.results
      ? {
          results: state.results.map((k) => ({
            wordId: k.replace('rare-meanings:', ''),
            targetKey: k,
            kind: 'rare-meanings',
            at: Date.now(),
          })),
        }
      : {}),
    ...(state.failed ? { failed: state.failed.map((wordId) => ({ wordId, message: 'x' })) } : {}),
    ...(state.cursor != null ? { cursor: state.cursor } : {}),
    ...(state.status ? { status: state.status as never } : {}),
  })
  return getGenerationJobProgress(job.id)
}

describe('进度计数口径', () => {
  beforeEach(async () => {
    await resetDatabase()
  })

  it('成功 + 失败 不超过总数', async () => {
    const p = await jobWith({
      total: 10,
      results: ['rare-meanings:w0', 'rare-meanings:w1'],
      failed: ['w2', 'w3'],
      cursor: 10,
    })
    expect(p.total).toBe(10)
    expect(p.success).toBe(2)
    expect(p.failed).toBe(2)
    expect(p.success + p.failed).toBeLessThanOrEqual(p.total)
  })

  it('同一个词既有成功又有失败记录时：不双算（成功优先）', async () => {
    const p = await jobWith({
      total: 5,
      results: ['rare-meanings:w0'],
      failed: ['w0'], // 同一词
      cursor: 5,
    })
    expect(p.success).toBe(1)
    expect(p.failed).toBe(0) // 已成功的词不再计入失败
    expect(p.processed).toBe(1)
  })

  it('percent 用「有结论的目标数」，不再直接用 cursor', async () => {
    // cursor=10（跑完）但只有 4 个目标有结论 → 40%，不是 100%
    const p = await jobWith({
      total: 10,
      results: ['rare-meanings:w0', 'rare-meanings:w1'],
      failed: ['w2', 'w3'],
      cursor: 10,
    })
    expect(p.processed).toBe(4)
    expect(p.percent).toBe(40)
  })

  it('全部有结论时才 100%', async () => {
    const p = await jobWith({
      total: 4,
      results: ['rare-meanings:w0', 'rare-meanings:w1'],
      failed: ['w2', 'w3'],
      cursor: 4,
    })
    expect(p.processed).toBe(4)
    expect(p.percent).toBe(100)
  })

  it('失败的 wordId 去重（同一词多次失败只算一个）', async () => {
    const p = await jobWith({
      total: 5,
      failed: ['w0', 'w0', 'w1'],
      cursor: 3,
    })
    expect(p.failed).toBe(2)
  })
})
