/**
 * task-331：词根/缀 encounters 的「本次学习实例只记一次」判定（纯函数）。
 *
 * 背景 bug：StudyPage 原来只用 `${wordId}:${session.startedAt}` 拼 ref key 去重。
 * 但从「加权记忆」返回注释面时 `openWeightedNow` 会 `createSession` 重建 session，
 * `startedAt` 变了，同一实例被当成新实例 → part encounters 又 +1（不熟悉度分母虚增）。
 *
 * 现在判定分两层，本文件是唯一实现（UI 与单测共用，避免两边逻辑漂移）：
 *   1. 语义层：`session.partEncountersRecorded` —— 权威判据，会话重建时由 hook 继承；
 *   2. 计数层：ref 记录本实例 key，挡 StrictMode/同 tick 重复 effect。
 *
 * 新一次学习（下一词、回炉、重新进入同一词）都是新 `createSession`：flag=false、新
 * `startedAt` → key 不同 → 正常记一次，不会因为按 wordId 永久去重而漏记。
 */

export interface PartEncounterGateInput {
  /** 当前学习阶段；只有注释面才记（与词级 encounters 同一时机，见 SPEC §4.6） */
  stage: 'board' | 'annotation' | 'memory'
  /** 会话内「本实例已记 part encounters」标志（来自 SessionState，重建时继承） */
  partEncountersRecorded: boolean
  /** ref 是否已记录本实例 key（严格模式/同 tick 重复 effect 兜底） */
  instanceKeyRecorded: boolean
}

/** 本实例是否应该记录词根/缀 encounters */
export function shouldRecordPartEncountersNow(input: PartEncounterGateInput): boolean {
  if (input.stage !== 'annotation') return false
  if (input.partEncountersRecorded) return false
  if (input.instanceKeyRecorded) return false
  return true
}

/**
 * 实例 key：同一学习实例内必须稳定，换实例必须不同。
 * `startedAt` 在重建前重新赋值时由调用方传「继承前的旧值」不现实，因此语义判据以
 * `partEncountersRecorded` 为准；这里只是 ref 层的辅助去重。
 */
export function partEncounterInstanceKey(wordId: string, startedAt: number | null | undefined): string {
  return startedAt == null ? wordId : `${wordId}:${startedAt}`
}
