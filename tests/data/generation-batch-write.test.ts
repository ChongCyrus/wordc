/**
 * appendGenerationJobBatch 行为测试（2026-12-09 并发修复的核心）
 * 验证：一次写入多条结果/失败、cursor 单调、上限裁剪、空批次不写
 */
import './test-utils'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  appendGenerationJobBatch,
  createGenerationJob,
  getGenerationJob,
  resetDatabase,
} from '../../src/data'

describe('appendGenerationJobBatch 行为', () => {
  beforeEach(async () => {
    await resetDatabase()
  })

  async function newJob() {
    return createGenerationJob({
      kind: 'rare-meanings',
      source: 'test',
      targets: [],
    })
  }

  it('一次调用写入多条 results（而非逐条往返）', async () => {
    const job = await newJob()
    const results = [1, 2, 3].map((i) => ({
      wordId: `w${i}`,
      headword: `word${i}`,
      kind: 'rare-meanings',
      targetKey: `rare-meanings:w${i}`,
      at: Date.now(),
      payload: { rareMeaningIndexes: [i] },
    }))
    const updated = await appendGenerationJobBatch(job.id, { results, cursor: 3 })
    expect(updated.results.length).toBe(3)
    expect(updated.cursor).toBe(3)
    // 再读一次确认已落库
    const reloaded = await getGenerationJob(job.id)
    expect(reloaded?.results.length).toBe(3)
  })

  it('一次调用写入多条 failed', async () => {
    const job = await newJob()
    const failed = [1, 2].map((i) => ({ wordId: `w${i}`, message: `错${i}` }))
    const updated = await appendGenerationJobBatch(job.id, { failed })
    expect(updated.failed.length).toBe(2)
    expect(updated.failed[0]?.message).toBe('错1')
  })

  it('cursor 单调递增（不会被较小值回退）', async () => {
    const job = await newJob()
    await appendGenerationJobBatch(job.id, { cursor: 5 })
    const updated = await appendGenerationJobBatch(job.id, { cursor: 2 })
    expect(updated.cursor).toBe(5)
  })

  it('空批次不产生写入（返回原 job）', async () => {
    const job = await newJob()
    const updated = await appendGenerationJobBatch(job.id, {})
    expect(updated.results.length).toBe(0)
    expect(updated.failed.length).toBe(0)
  })

  it('results 超过 5000 条时裁剪（防无限增长）', async () => {
    const job = await newJob()
    const many = Array.from({ length: 5001 }, (_, i) => ({
      wordId: `w${i}`,
      kind: 'rare-meanings',
      at: Date.now(),
      targetKey: `rare-meanings:w${i}`,
    }))
    const updated = await appendGenerationJobBatch(job.id, { results: many })
    expect(updated.results.length).toBeLessThanOrEqual(5000)
  })

  it('任务不存在时报错而非静默', async () => {
    await expect(appendGenerationJobBatch('no-such-job', {})).rejects.toThrow('生成任务不存在')
  })
})
