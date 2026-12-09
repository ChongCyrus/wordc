/**
 * 僵尸任务自愈（2026-12-09 用户报障：进度 100% 却一直「进行中」）
 */
import './test-utils'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  createGenerationJob,
  getDb,
  getGenerationJob,
  healStalledGenerationJobs,
  resetDatabase,
  updateGenerationJob,
} from '../../src/data'
// @ts-expect-error 项目未装 @types/node；仅测试 node 环境读源码常量
import { readFileSync } from 'node:fs'

async function makeJob(state: { total: number; cursor: number; status: string; updatedAt?: number }) {
  const job = await createGenerationJob({
    kind: 'rare-meanings',
    source: 'test',
    targets: Array.from({ length: state.total }, (_, i) => ({
      wordId: `w${i}`, targetKey: `rare-meanings:w${i}`, headword: `w${i}`,
    })),
    targetTotal: state.total,
  })
  await updateGenerationJob(job.id, {
    cursor: state.cursor,
    status: state.status as never,
    ...(state.updatedAt != null ? { updatedAt: state.updatedAt } : {}),
  })
  return job.id
}

describe('僵尸任务自愈', () => {
  beforeEach(async () => {
    await resetDatabase()
  })

  it('cursor 已达总数 → 收敛为 completed', async () => {
    const id = await makeJob({ total: 10, cursor: 10, status: 'running' })
    const changed = await healStalledGenerationJobs()
    expect(changed).toBe(1)
    expect((await getGenerationJob(id))?.status).toBe('completed')
  })

  it('长时间无更新 → 收敛为 paused（可续跑，不丢进度）', async () => {
    const id = await makeJob({ total: 10, cursor: 4, status: 'running' })
    // updateGenerationJob 会把 updatedAt 刷成 now，这里直接改库构造「很久没更新」
    const key = /\.GENERATION_JOBS_KEY\s*=\s*'([^']+)'/.exec(readFileSync('src/data/generation-jobs.ts', 'utf8'))?.[1] ?? 'ai.generationJobs'
    const row = await getDb().meta.get(key)
    const list = (row?.value ?? []) as Array<Record<string, unknown>>
    const patched = list.map((j) => (j.id === id ? { ...j, updatedAt: Date.now() - 10 * 60 * 1000 } : j))
    await getDb().meta.put({ key, value: patched, updatedAt: Date.now() })
    await healStalledGenerationJobs()
    const job = await getGenerationJob(id)
    expect(job?.status).toBe('paused')
    expect(job?.cursor).toBe(4) // 进度保留
  })

  it('正在跑的任务（刚更新过）不动', async () => {
    const id = await makeJob({ total: 10, cursor: 3, status: 'running', updatedAt: Date.now() })
    await healStalledGenerationJobs()
    expect((await getGenerationJob(id))?.status).toBe('running')
  })

  it('已完成/已暂停的任务不动（幂等）', async () => {
    const done = await makeJob({ total: 5, cursor: 5, status: 'completed' })
    const paused = await makeJob({ total: 5, cursor: 2, status: 'paused' })
    const changed = await healStalledGenerationJobs()
    expect(changed).toBe(0)
    expect((await getGenerationJob(done))?.status).toBe('completed')
    expect((await getGenerationJob(paused))?.status).toBe('paused')
  })
})
