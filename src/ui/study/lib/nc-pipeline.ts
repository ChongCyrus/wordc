/**
 * 0.23.3：注释面「一键完整流程」的三步编排（纯逻辑，便于单测）。
 *
 * 执行流程（用户指定，顺序不可改）：
 *   1) AI 标记不常考
 *   2) 引申图数据的 AI 生成 + 保存
 *   3) 一键标 nc
 *
 * 设计要点：
 * - 每步独立失败可继续：第 1 步失败不影响第 2/3 步（第 3 步依赖第 2 步产物，若第 2 步失败则跳过）；
 * - 每步都记录 status/message，UI 可逐步展示；
 * - 不在此处直接调 AI，只做**串行编排 + 依赖判断 + 结果汇总**，具体动作由调用方注入（便于真机/单测）。
 */
export type NcPipelineStep = 'rare' | 'derivation' | 'nc'

export type NcPipelineStepStatus = 'skipped' | 'ok' | 'failed'

export interface NcPipelineStepResult {
  step: NcPipelineStep
  status: NcPipelineStepStatus
  /** 给用户看的一句话结果（成功/失败原因） */
  message: string
}

export interface NcPipelineResult {
  ok: boolean
  steps: NcPipelineStepResult[]
  /** 第一个失败步骤（若有） */
  failedStep?: NcPipelineStep
}

export interface NcPipelineActions {
  /** 1) AI 标记不常考：返回 `{ ok, message }`；ok=false 视为该步失败 */
  markRare: () => Promise<{ ok: boolean; message: string; skipped?: boolean }>
  /**
   * 2) AI 生成引申图并保存：返回 `{ ok, message }`。
   * 已存在引申图时允许实现方直接返回 skipped（不覆盖用户数据）。
   */
  generateAndSaveDerivation: () => Promise<{ ok: boolean; message: string; skipped?: boolean }>
  /** 3) 一键标 nc：返回 `{ ok, message, skipped? }` */
  markNc: () => Promise<{ ok: boolean; message: string; skipped?: boolean }>
  /** 每步完成后回调（UI 实时展示进度） */
  onStep?: (result: NcPipelineStepResult, index: number) => void
  /** 是否继续（abort）：第 1/2 步失败后仍要继续后续可返回 true */
  shouldContinue?: (result: NcPipelineStepResult) => boolean
}

/** 步骤中文名（UI 与结果共用） */
export const NC_PIPELINE_STEP_LABEL: Record<NcPipelineStep, string> = {
  rare: 'AI 标记不常考',
  derivation: 'AI 生成并保存引申图',
  nc: '一键标 nc',
}

function toResult(
  step: NcPipelineStep,
  outcome: { ok: boolean; message: string; skipped?: boolean },
): NcPipelineStepResult {
  if (outcome.skipped) return { step, status: 'skipped', message: outcome.message }
  return { step, status: outcome.ok ? 'ok' : 'failed', message: outcome.message }
}

/**
 * 串行执行三步。
 *
 * 依赖规则（最小惊讶）：
 * - 第 1 步失败/跳过：继续第 2 步（不常考标记与引申图互不依赖）；
 * - 第 2 步失败：**跳过**第 3 步（nc 需要引申图的生成元，没有就不该发请求）；
 * - 第 2 步 skipped（已有引申图）：继续第 3 步（用现有引申图判定）。
 */
export async function runNcPipeline(actions: NcPipelineActions): Promise<NcPipelineResult> {
  const steps: NcPipelineStepResult[] = []
  const push = (result: NcPipelineStepResult) => {
    steps.push(result)
    actions.onStep?.(result, steps.length - 1)
    return actions.shouldContinue ? actions.shouldContinue(result) : true
  }

  // 1) AI 标记不常考
  let rare: NcPipelineStepResult
  try {
    rare = toResult('rare', await actions.markRare())
  } catch (error) {
    rare = { step: 'rare', status: 'failed', message: errorMessage(error, 'AI 标记不常考失败') }
  }
  push(rare)

  // 2) 引申图 AI 生成 + 保存
  let derivation: NcPipelineStepResult
  try {
    derivation = toResult('derivation', await actions.generateAndSaveDerivation())
  } catch (error) {
    derivation = {
      step: 'derivation',
      status: 'failed',
      message: errorMessage(error, 'AI 生成引申图失败'),
    }
  }
  push(derivation)

  // 3) 一键标 nc（依赖引申图；第 2 步失败则跳过）
  if (derivation.status === 'failed') {
    const skipped: NcPipelineStepResult = {
      step: 'nc',
      status: 'skipped',
      message: '已跳过：引申图未就绪（第 2 步失败）',
    }
    steps.push(skipped)
    actions.onStep?.(skipped, steps.length - 1)
    return { ok: false, steps, failedStep: derivation.step }
  }
  let nc: NcPipelineStepResult
  try {
    nc = toResult('nc', await actions.markNc())
  } catch (error) {
    nc = { step: 'nc', status: 'failed', message: errorMessage(error, '一键标 nc 失败') }
  }
  steps.push(nc)
  actions.onStep?.(nc, steps.length - 1)

  const failed = steps.find((step) => step.status === 'failed')
  return {
    ok: !failed,
    steps,
    ...(failed ? { failedStep: failed.step } : {}),
  }
}

function errorMessage(error: unknown, fallback: string): string {
  if (error && typeof error === 'object' && 'message' in error) {
    const message = String((error as { message?: unknown }).message ?? '').trim()
    if (message) return message
  }
  return fallback
}

/** 结果汇总成一行文字（toast 用） */
export function ncPipelineSummary(result: NcPipelineResult): string {
  const parts = result.steps.map((step) => {
    const label = NC_PIPELINE_STEP_LABEL[step.step]
    const mark = step.status === 'ok' ? '✓' : step.status === 'skipped' ? '…' : '✗'
    return `${label}${mark}`
  })
  return result.ok ? `已完成：${parts.join(' ')}` : `部分完成：${parts.join(' ')}`
}
