/**
 * 暂停必须真正生效（2026-12-09 用户报障：已暂停但进度仍增长）
 *
 * 根因：
 *  1) 上一版把暂停检查改成「每 2 块查一次」省 DB 读
 *  2) 更严重：`pollTick` 是**所有 worker 共享的公共变量**，
 *     8 个 worker 互相推进它，检查时机完全不可控
 *  3) `getGenerationJob` 会读出全部任务（含 results/payload）再 find，本身很重
 *
 * 修复：每轮都用轻量 getGenerationJobStatus 检查（只取 status），
 * 并补上 canceled 检测。
 */
import { describe, expect, it } from 'vitest'
// @ts-expect-error 项目未装 @types/node；仅测试 node 环境读取源码
import { readFileSync } from 'node:fs'

const runner = readFileSync('src/data/ai/generation-runner.ts', 'utf8')
const jobs = readFileSync('src/data/generation-jobs.ts', 'utf8')

describe('暂停检查必须每轮执行', () => {
  it('不再有共享的 pollTick 抽样机制（只查代码，不查注释）', () => {
    // 剥掉块注释与行注释后再断言，避免说明性文字误伤
    const code = runner.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    expect(code).not.toContain('PAUSE_POLL_EVERY')
    expect(code).not.toContain('pollTick')
  })

  it('每轮调用轻量状态查询', () => {
    expect(runner).toContain('await getGenerationJobStatus(job.id)')
  })

  it('同时检测 paused 与 canceled', () => {
    expect(runner).toContain("if (current === 'paused')")
    expect(runner).toContain("if (current === 'canceled')")
  })

  it('轻量查询只取 status，不构造完整 job', () => {
    expect(jobs).toContain('export async function getGenerationJobStatus')
    // 实现里只 find 后取 status 字段
    const i = jobs.indexOf('export async function getGenerationJobStatus')
    const body = jobs.slice(i, jobs.indexOf('\n}', i))
    expect(body).toContain('.find(')
    expect(body).toContain('?? null')
  })
})

describe('暂停不得依赖抽样窗口', () => {
  it('worker 循环体开头就检查状态（在处理 chunk 之前）', () => {
    const i = runner.indexOf('const worker = async () => {')
    expect(i).toBeGreaterThan(-1)
    const body = runner.slice(i, i + 700)
    const checkIdx = body.indexOf('getGenerationJobStatus')
    const chunkIdx = body.indexOf('const chunk = chunks[index]')
    expect(checkIdx).toBeGreaterThan(-1)
    expect(chunkIdx).toBeGreaterThan(checkIdx)
  })
})
