/**
 * 2026-12-08 用户两项报障：
 *  ① 失败重试不该新建任务，应回到原任务内继续
 *  ② 任务详情按手机返回键应关闭详情回列表，而不是跳回「我的」
 */
import { describe, expect, it } from 'vitest'
// @ts-expect-error 项目未装 @types/node；仅测试 node 环境读取源码
import { readFileSync } from 'node:fs'

const jobs = readFileSync('src/data/generation-jobs.ts', 'utf8')
const runner = readFileSync('src/data/ai/generation-runner.ts', 'utf8')
const detail = readFileSync('src/ui/me/GenerationJobDetail.tsx', 'utf8')
const page = readFileSync('src/ui/me/GenerationJobsPage.tsx', 'utf8')

describe('① 失败重试在原任务内进行', () => {
  it('不再新建任务（旧 API 已移除）', () => {
    expect(jobs).not.toContain('export async function retryFailedGenerationJob')
    expect(jobs).not.toContain('重试失败 ${retryTargets.length} 项')
  })

  it('改为准备重试：清失败记录并返回目标 key', () => {
    expect(jobs).toContain('export async function prepareRetryFailedGenerationJob')
    expect(jobs).toContain('targetKeys')
    expect(jobs).toContain('remainingFailed')
  })

  it('runner 支持只跑指定子集', () => {
    expect(runner).toContain('retryTargetKeys')
    expect(runner).toContain('retryOnly')
  })

  it('UI 用同一 job.id 重跑（不产生新任务）', () => {
    expect(detail).toContain('runGenerationJob({')
    expect(detail).toContain('jobId: job.id')
    expect(detail).toContain('retryTargetKeys: targetKeys')
  })

  it('重试与应用状态分离，避免「应用」按钮显示「应用中…」', () => {
    expect(detail).toContain('busy && !retrying')
    expect(detail).toContain('const [retrying, setRetrying] = useState(false)')
  })
})

describe('② 任务详情按返回键先关详情', () => {
  it('详情打开时注册返回键 handler', () => {
    expect(page).toContain('if (!detailJob) return undefined')
    expect(page).toContain('setDetailJob(null)')
    expect(page).toContain('return true')
  })

  it('不再依赖路由父级（详情是页内 state，不是路由）', () => {
    // 说明性断言：详情由 detailJob state 控制
    expect(page).toContain('const [detailJob, setDetailJob] = useState')
  })
})
