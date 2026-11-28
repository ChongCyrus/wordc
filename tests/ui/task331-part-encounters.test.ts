/**
 * task-331 回归契约：StudyPage 的 part encounters 去重**不能用 startedAt 当唯一判据**。
 *
 * bug 现场：加权记忆（openWeightedNow）会 createSession 重建 session，startedAt 变了，
 * 于是返回注释面时 `${wordId}:${startedAt}` 被当成新实例 → part encounters 又 +1。
 *
 * 行为已由 tests/ui/part-encounters-dedup.test.ts 覆盖；这里额外钉住源码契约，防止
 * 未来有人把语义标志删掉、只留 ref key，让同一 bug 静默复发。
 */
import { describe, expect, it } from 'vitest'
// @ts-expect-error 项目未装 @types/node；仅测试 node 环境读取源码
import { readFileSync } from 'node:fs'
// @ts-expect-error 同上
import { fileURLToPath } from 'node:url'

const src = (file: string) =>
  readFileSync(fileURLToPath(new URL(`../../src/${file}`, import.meta.url)), 'utf8')

const study = src('ui/study/StudyPage.tsx')
const hook = src('ui/study/hooks/useStudySession.ts')
const core = src('core/session.ts')
const gate = src('ui/study/lib/part-encounters.ts')

describe('task-331 part encounters 只记一次', () => {
  it('SessionState 有独立的 partEncountersRecorded，与词级 encountersRecorded 分开', () => {
    expect(core).toContain('partEncountersRecorded: boolean')
    expect(core).toContain('export function shouldRecordPartEncounters')
    expect(core).toContain('export function markPartEncountersRecorded')
    // createSession 必须显式接受并落库该标志（重建会话才能继承）
    expect(core).toContain('partEncountersRecorded?: boolean')
    expect(core).toContain('partEncountersRecorded: input.partEncountersRecorded === true')
  })

  it('StudyPage 用语义标志 + 共享判定，不再只靠 startedAt 拼 key', () => {
    expect(study).toContain('shouldRecordPartEncountersNow')
    expect(study).toContain('partEncounterInstanceKey')
    expect(study).toContain('markPartEncountersRecorded')
    // 旧实现的特征串不应再出现
    expect(study).not.toContain("const encounterKey = session ? `${wordId}:${session.startedAt}` : wordId")
    expect(study).not.toContain('partEncounteredRef.current.has(encounterKey)')
  })

  it('同一学习实例的重建路径都继承标志（加权记忆 / 只记本义 / 重读当前词）', () => {
    // openWeightedNow 的两条 createSession（只记本义 + 普通加权）
    expect(hook.match(/partEncountersRecorded: current\.partEncountersRecorded/g)?.length).toBe(3)
    // loadWordAt 重建（reloadCurrentWord / 加权模式切换）走 opts 继承
    expect(hook).toContain('keepPartEncountersRecorded')
    expect(hook).toContain('partEncountersRecorded: opts?.keepPartEncountersRecorded === true')
    // hook 暴露 mark action，供 StudyPage 写回
    expect(hook).toContain('markPartEncountersRecorded: handleMarkPartEncountersRecorded')
  })

  it('判定逻辑是共享纯函数，真值表由单测覆盖', () => {
    expect(gate).toContain('export function shouldRecordPartEncountersNow')
    expect(gate).toContain('export function partEncounterInstanceKey')
    expect(gate).toContain("if (input.stage !== 'annotation') return false")
  })

  it('不改 clicks 逻辑：仍由用户点击触发 recordPartClick', () => {
    expect(study).toContain('recordPartClick')
    expect(study).toContain('markPartUnfamiliar')
    // part click 不走 encounters 的实例门闩
    expect(study).not.toContain('recordPartClick(wordId, part, ')
  })
})
