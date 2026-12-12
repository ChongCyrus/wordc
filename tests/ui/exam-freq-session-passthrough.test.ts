/**
 * 2026-12-12 根因回归：注释面读不到考研频次
 *
 * 数据确实写进了 words 表（高级筛选能命中 2542 个词即证据），
 * 但注释面一直显示「未判定」——因为 `toSessionWord` 是**手动挑选字段**的，
 * 新增的 examLowFreq / examFrequencyScore / examFreqSource 没被带上，
 * session.word 上永远是 undefined。
 *
 * 这个测试锁住这条链：Word → toSessionWord → createSession → session.word。
 */
import { describe, expect, it } from 'vitest'
// @ts-expect-error 项目未装 @types/node
import { readFileSync } from 'node:fs'
import { createSession } from '../../src/core/session'

const hook = readFileSync('src/ui/study/hooks/useStudySession.ts', 'utf8')

describe('toSessionWord 必须透传考研频次', () => {
  it('源码里带上了三个频次字段', () => {
    expect(hook).toContain('source.examLowFreq')
    expect(hook).toContain('source.examFrequencyScore')
    expect(hook).toContain('source.examFreqSource')
  })

  it('createSession 也会透传到 session.word', () => {
    const session = createSession({
      word: {
        wordId: 'w1',
        deckId: 'd1',
        headword: 'inhibit',
        meanings: [{ meaningId: 'm1', cn: '抑制' }],
        phrases: [],
        examLowFreq: false,
        examFrequencyScore: 5,
        examFreqSource: 'import',
      },
      settings: {
        totalRepeats: 3,
        mode: 'sequential',
        showPhrases: false,
        exampleCount: 0,
        showPhonetic: false,
      },
      savedCounts: {},
    } as never)
    expect(session.word.examFrequencyScore).toBe(5)
    expect(session.word.examLowFreq).toBe(false)
    expect(session.word.examFreqSource).toBe('import')
  })
})
