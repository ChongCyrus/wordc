/**
 * 0.20.0：词根缀树页的 AI 操作条（Lead 接线，task-348 页面提供容器）。
 *
 * 三件事（对应需求 8「也支持 ai 生成或简化」）：
 * 1) AI 简化：把每个词根缀「从多词聚合出的含义集」交给 AI 去重/合并/统一措辞 → 写 override；
 * 2) AI 生成：只看词根缀本身让 AI 生成常见含义集 → 写 override（用于含义缺失/质量差）；
 * 3) AI 补全词源：对当前词集里**缺 rootEtymology 的词**批量生成词源分解 → 保存后重新建树；
 * 4) 恢复原始：删除本树涉及词根缀的 override，回到原始合并含义。
 *
 * 安全：只在用户点「开始」后调用；未配置 API Key 直接提示去设置；进度/结果/成本都在小窗里可见；
 * 失败项不影响成功项（runner 语义），结果逐项统计。
 */
import { useMemo, useRef, useState } from 'react'
import type { RootAffixTreeResult, RootAffixTreeWordInput } from '../../data'
import {
  deleteRootAffixTreeOverrides,
  generateRootAffixTreeEtymology,
  getWords,
  loadAiConfig,
  simplifyRootAffixTree,
} from '../../data'
import { Button } from '../components/Buttons'
import { Dialog } from '../components/Dialog'

type AiMode = 'simplify' | 'generate' | 'etymology' | 'restore'

/** 单次 AI 整理最多处理的词根缀数（防止「全部词根缀树」一键请求几千次、费用不可控） */
export const MAX_AI_AFFIX_KEYS_PER_RUN = 200
/** 单次 AI 补词源最多处理的词数（与数据层 maxWords 对齐） */
export const MAX_AI_ETYMOLOGY_WORDS_PER_RUN = 20

export interface RootTreeAiActionsProps {
  tree: RootAffixTreeResult
  /** 建树用的词集（含 rootEtymology 等字段），用于「AI 补全词源」 */
  words: RootAffixTreeWordInput[]
  /** 操作完成后由页面重新加载树/override：override=只重建树；etymology=需要重新取词 */
  onReload: (reason: 'override' | 'etymology') => void
}

interface AiResult {
  title: string
  lines: string[]
  error?: boolean
}

const MODE_COPY: Record<AiMode, { title: string; button: string; intro: string[] }> = {
  simplify: {
    title: 'AI 简化词根缀含义',
    button: 'AI 简化',
    intro: [
      '把每个词根缀「从多个词聚合出的含义」交给 AI 去重、合并同义项、统一措辞，再覆盖展示。',
      '不会新增原含义集里没有的语义；原始含义仍可在树上切回查看。',
    ],
  },
  generate: {
    title: 'AI 生成词根缀含义',
    button: 'AI 生成',
    intro: [
      '只看词根缀本身，让 AI 生成它的常见含义集（用于当前含义缺失或质量差的词根缀）。',
      '结果会覆盖展示；可随时「恢复原始」回到聚合含义。',
    ],
  },
  etymology: {
    title: 'AI 补全缺失的词根词缀词源',
    button: 'AI 补词源',
    intro: [
      '对当前词集里**还没有词根词缀词源**的词，批量生成词源分解并保存（已手动编辑的词不会被覆盖）。',
      '完成后树会自动重建；一次默认最多 20 个词，避免一次花太多。',
    ],
  },
  restore: {
    title: '恢复原始含义',
    button: '恢复原始',
    intro: ['删除本树涉及词根缀的 AI/人工整理结果，恢复为各词词源聚合出的原始含义。'],
  },
}

export function RootTreeAiActions({ tree, words, onReload }: RootTreeAiActionsProps) {
  const [mode, setMode] = useState<AiMode | null>(null)
  const [busy, setBusy] = useState(false)
  const abortRef = useRef<AbortController | null>(null)
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const [result, setResult] = useState<AiResult | null>(null)

  const nodeKeys = useMemo(
    () => tree.groups.flatMap((group) => group.nodes.map((node) => `${node.type}:${node.text}`)),
    [tree],
  )
  /** 本次实际请求的 key（节点已按 wordCount 降序，取前 N 个最高频词根缀） */
  const runKeys = useMemo(() => nodeKeys.slice(0, MAX_AI_AFFIX_KEYS_PER_RUN), [nodeKeys])
  const overrideKeys = useMemo(
    () => tree.groups.flatMap((group) => group.nodes.filter((node) => node.override).map((node) => `${node.type}:${node.text}`)),
    [tree],
  )
  const missingEtymologyWords = useMemo(
    () => words.filter((word) => !word.rootEtymology),
    [words],
  )

  const close = () => {
    if (busy) return
    setMode(null)
    setResult(null)
    setProgress(null)
  }

  const open = (next: AiMode) => {
    setResult(null)
    setProgress(null)
    setMode(next)
  }

  const ensureAiReady = async (): Promise<boolean> => {
    try {
      const config = await loadAiConfig()
      if (!config.apiKey || !config.apiKey.trim()) {
        setResult({
          title: '未配置 AI',
          error: true,
          lines: ['还没有配置 AI API Key。请先到「我的 → 设置 → AI」填写 Key 后再回来。'],
        })
        return false
      }
      return true
    } catch (error) {
      setResult({
        title: '读取 AI 配置失败',
        error: true,
        lines: [error instanceof Error ? error.message : String(error)],
      })
      return false
    }
  }

  const run = async () => {
    if (!mode || busy) return
    if (mode === 'restore') {
      setBusy(true)
      try {
        const deleted = await deleteRootAffixTreeOverrides(overrideKeys)
        if (!deleted.ok) {
          setResult({ title: '恢复失败', error: true, lines: [deleted.error ?? '删除整理结果失败'] })
        } else {
          setResult({ title: '已恢复原始含义', lines: [`已清除 ${deleted.written} 个词根缀的整理结果。`] })
          onReload('override')
        }
      } finally {
        setBusy(false)
      }
      return
    }
    if (!(await ensureAiReady())) return
    const controller = new AbortController()
    abortRef.current = controller
    setBusy(true)
    setProgress(null)
    try {
      if (mode === 'etymology') {
        const ids = missingEtymologyWords.map((word) => word.wordId)
        if (ids.length === 0) {
          setResult({ title: '无需补全', lines: ['当前词集里所有词都已有词根词缀词源。'] })
          return
        }
        const fullWords = await getWords(ids)
        const runResult = await generateRootAffixTreeEtymology(
          fullWords.map((word) => ({
            id: word.id,
            headword: word.headword,
            meanings: word.meanings.map((meaning) => ({ cn: meaning.cn })),
          })),
          { maxWords: MAX_AI_ETYMOLOGY_WORDS_PER_RUN, concurrency: 2, signal: controller.signal },
        )
        setResult({
          title: runResult.ok ? 'AI 补全完成' : 'AI 补全部分完成',
          error: !runResult.ok && runResult.saved === 0,
          lines: [
            `目标 ${runResult.requested} 词：生成 ${runResult.generated}，无法确认 ${runResult.empty}，失败 ${runResult.failed}，已保存 ${runResult.saved}。`,
            `跳过：已有词源/已检查 ${runResult.skippedExisting}，手动编辑保护 ${runResult.skippedManual}。`,
            `成本约 ¥${runResult.costYuan.toFixed(4)}。`,
            ...(runResult.error ? [runResult.error] : []),
          ],
        })
        if (runResult.saved > 0) onReload('etymology')
        return
      }
      const runResult = await simplifyRootAffixTree(tree, {
        mode: mode === 'generate' ? 'generate' : 'simplify',
        keys: runKeys,
        concurrency: 2,
        signal: controller.signal,
        onProgress: ({ done, total }) => setProgress({ done, total }),
      })
      setResult({
        title: runResult.ok ? 'AI 整理完成' : 'AI 整理部分完成',
        error: !runResult.ok && runResult.saved === 0,
        lines: [
          `整理 ${runResult.okCount + runResult.failCount} 个词根缀：成功 ${runResult.okCount}，失败 ${runResult.failCount}，已保存 ${runResult.saved}。`,
          `跳过 ${runResult.skipped}（已有整理结果或不在本次范围）。`,
          `成本约 ¥${runResult.cost.toFixed(4)}。`,
          ...(runResult.error ? [runResult.error] : []),
        ],
      })
      if (runResult.saved > 0) onReload('override')
    } catch (error) {
      setResult({ title: 'AI 操作失败', error: true, lines: [error instanceof Error ? error.message : String(error)] })
    } finally {
      if (abortRef.current === controller) abortRef.current = null
      setBusy(false)
      setProgress(null)
    }
  }

  const copy = mode ? MODE_COPY[mode] : null
  const targetCount = mode === 'etymology' ? missingEtymologyWords.length : nodeKeys.length

  return (
    <>
      <div className="rt-ai-actions" data-testid="rt-ai-actions">
        <Button variant="soft" size="sm" onClick={() => open('simplify')} data-testid="rt-ai-simplify">
          AI 简化
        </Button>
        <Button variant="soft" size="sm" onClick={() => open('generate')} data-testid="rt-ai-generate">
          AI 生成
        </Button>
        <Button
          variant="soft"
          size="sm"
          onClick={() => open('etymology')}
          disabled={missingEtymologyWords.length === 0}
          title={missingEtymologyWords.length === 0 ? '当前词集所有词都已有词根词缀词源' : undefined}
          data-testid="rt-ai-etymology"
        >
          AI 补词源
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => open('restore')}
          disabled={overrideKeys.length === 0}
          title={overrideKeys.length === 0 ? '当前没有可恢复的整理结果' : undefined}
          data-testid="rt-ai-restore"
        >
          恢复原始
        </Button>
      </div>

      <Dialog
        open={mode != null}
        title={result?.title ?? copy?.title ?? 'AI'}
        onClose={close}
        dismissable={!busy}
        testId="rt-ai-dialog"
        actions={
          result ? (
            <Button variant="primary" onClick={close}>
              关闭
            </Button>
          ) : (
            <>
              <Button
                variant="ghost"
                onClick={() => {
                  if (!busy) {
                    close()
                    return
                  }
                  // 进行中：中止后续请求（已完成的条目可能已保存）
                  abortRef.current?.abort()
                  setResult({ title: '已停止', lines: ['已中止后续请求；已完成的整理结果会保留。'] })
                  setBusy(false)
                  setProgress(null)
                }}
              >
                {busy ? '停止' : '取消'}
              </Button>
              <Button variant="primary" onClick={() => void run()} disabled={busy} data-testid="rt-ai-start">
                {busy ? '进行中…' : '开始'}
              </Button>
            </>
          )
        }
      >
        {result ? (
          <div className="rt-ai-result" data-testid="rt-ai-result">
            {result.lines.map((line, index) => (
              <p key={index} className={result.error && index === result.lines.length - 1 ? 'rt-ai-error' : undefined}>
                {line}
              </p>
            ))}
          </div>
        ) : (
          <div className="rt-ai-intro">
            {copy?.intro.map((line) => (
              <p key={line}>{line}</p>
            ))}
            {mode !== 'restore' ? (
              <p className="rt-ai-warn">
                {mode === 'etymology'
                  ? `本次最多处理 ${Math.min(MAX_AI_ETYMOLOGY_WORDS_PER_RUN, targetCount)} 个缺词源的词（共 ${targetCount} 个），会产生 AI 费用。`
                  : targetCount > MAX_AI_AFFIX_KEYS_PER_RUN
                    ? `本次只处理出现最多的前 ${MAX_AI_AFFIX_KEYS_PER_RUN} 个词根缀（共 ${targetCount} 个；可按词库筛选/当日单词缩小范围后多次整理），会产生 AI 费用。`
                    : `本次会请求 ${targetCount} 个词根缀（已整理过的会跳过），会产生 AI 费用。`}
              </p>
            ) : (
              <p className="rt-ai-warn">将删除 {overrideKeys.length} 个词根缀的整理结果（不影响词源本身）。</p>
            )}
            {progress ? (
              <p className="rt-ai-progress" data-testid="rt-ai-progress">
                进度 {progress.done} / {progress.total}
              </p>
            ) : null}
          </div>
        )}
      </Dialog>
    </>
  )
}
