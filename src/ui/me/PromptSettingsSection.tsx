/**
 * AI 提示词片段编辑面板（2026-12-04）
 *
 * 入口：我的 → 设置 → AI 扩充 → 各场景提示词
 *
 * 设计：只让用户改「语义片段」（角色/规则/禁止项等），不改 JSON schema 等结构约定。
 * 提供：逐槽位编辑、恢复单项默认、恢复整场景默认、导出/导入全部配置。
 */
import { useMemo, useState } from 'react'
import { useSettings } from '../../app/hooks/useSettings'
import { useToast } from '../../app/toast'
import { Dialog } from '../components/Dialog'
import {
  PROMPT_SCENES,
  countOverriddenSlots,
  exportPromptOverrides,
  importPromptOverrides,
  parsePromptOverrides,
  resolvePromptSlot,
  slotStorageKey,
  type PromptSceneSpec,
  type PromptSlotSpec,
} from '../../data/ai/prompt-slots'

/** 单槽位编辑弹层 */
function SlotEditor({
  scene,
  slot,
  value,
  onCancel,
  onSave,
}: {
  scene: PromptSceneSpec
  slot: PromptSlotSpec
  value: string
  onCancel: () => void
  onSave: (text: string) => void
}) {
  const [draft, setDraft] = useState(value)
  const isDefault = draft === slot.defaultValue
  const max = slot.maxLength ?? 1000
  return (
    <Dialog
      open
      title={`${scene.label} · ${slot.label}`}
      onClose={onCancel}
      actions={
        <>
          <button type="button" className="mm-btn" onClick={onCancel}>
            取消
          </button>
          <button
            type="button"
            className="mm-btn"
            disabled={isDefault}
            onClick={() => setDraft(slot.defaultValue)}
          >
            恢复默认
          </button>
          <button
            type="button"
            className="mm-btn mm-btn--primary"
            disabled={draft.trim().length === 0}
            onClick={() => onSave(draft)}
          >
            保存
          </button>
        </>
      }
    >
      <div className="mm-caption" style={{ marginBottom: 8 }}>
        {slot.hint}
      </div>
      <textarea
        value={draft}
        rows={slot.multiline ? 8 : 3}
        maxLength={max}
        onChange={(e) => setDraft(e.target.value)}
        style={{ width: '100%', fontFamily: 'inherit', fontSize: 14, lineHeight: 1.6 }}
      />
      <div className="mm-caption" style={{ marginTop: 6, display: 'flex', justifyContent: 'space-between' }}>
        <span>
          {draft.trim().length === 0
            ? '留空 = 使用默认文案'
            : isDefault
              ? '与默认值相同'
              : '已修改'}
        </span>
        <span>
          {draft.length} / {max}
        </span>
      </div>
    </Dialog>
  )
}

/** 导入配置弹层 */
function ImportDialog({
  onCancel,
  onConfirm,
}: {
  onCancel: () => void
  onConfirm: (text: string) => void
}) {
  const [draft, setDraft] = useState('')
  return (
    <Dialog
      open
      title="导入提示词配置"
      onClose={onCancel}
      actions={
        <>
          <button type="button" className="mm-btn" onClick={onCancel}>
            取消
          </button>
          <button
            type="button"
            className="mm-btn mm-btn--primary"
            disabled={draft.trim().length === 0}
            onClick={() => onConfirm(draft)}
          >
            导入
          </button>
        </>
      }
    >
      <div className="mm-caption" style={{ marginBottom: 8 }}>
        粘贴之前「导出配置」得到的 JSON。未知的场景/槽位会被忽略，不会写入。
      </div>
      <textarea
        value={draft}
        rows={10}
        onChange={(e) => setDraft(e.target.value)}
        placeholder='{"format":"momo-ai-prompt-overrides","scenes":{...}}'
        style={{ width: '100%', fontFamily: 'monospace', fontSize: 12 }}
      />
    </Dialog>
  )
}

/** 一个场景的折叠区 */
function SceneBlock({
  scene,
  overrides,
  onEditSlot,
  onResetScene,
}: {
  scene: PromptSceneSpec
  overrides: Record<string, string>
  onEditSlot: (scene: PromptSceneSpec, slot: PromptSlotSpec) => void
  onResetScene: (scene: PromptSceneSpec) => void
}) {
  const [open, setOpen] = useState(false)
  const changed = countOverriddenSlots(overrides, scene)
  return (
    <div>
      <button
        type="button"
        className="mm-row"
        onClick={() => setOpen((v) => !v)}
        style={{ width: '100%', textAlign: 'left', background: 'none', border: 'none' }}
      >
        <div style={{ flex: 1 }}>
          <div className="mm-row-title">{scene.label}</div>
          <div className="mm-caption">{scene.hint}</div>
        </div>
        <div className="mm-caption" style={{ marginLeft: 8, whiteSpace: 'nowrap' }}>
          {changed > 0 ? `已改 ${changed} 项` : '默认'} {open ? '▾' : '▸'}
        </div>
      </button>
      {open ? (
        <div style={{ paddingLeft: 12 }}>
          {scene.slots.map((slot) => {
            const effective = resolvePromptSlot(overrides, scene.key, slot)
            const overridden = effective !== slot.defaultValue
            return (
              <button
                key={slot.key}
                type="button"
                className="mm-row"
                onClick={() => onEditSlot(scene, slot)}
                style={{ width: '100%', textAlign: 'left', background: 'none', border: 'none' }}
              >
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="mm-row-title">
                    {slot.label}
                    {overridden ? <span className="mm-caption">（已改）</span> : null}
                  </div>
                  <div
                    className="mm-caption"
                    style={{
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                      maxWidth: '100%',
                    }}
                  >
                    {effective.slice(0, 60) || '（空）'}
                  </div>
                </div>
              </button>
            )
          })}
          {changed > 0 ? (
            <div className="mm-btn-row" style={{ padding: '8px 0' }}>
              <button type="button" className="mm-btn mm-btn--sm" onClick={() => onResetScene(scene)}>
                恢复本场景全部默认
              </button>
            </div>
          ) : null}
          <div className="mm-caption" style={{ paddingBottom: 8, opacity: 0.7 }}>
            版本 {scene.version}
          </div>
        </div>
      ) : null}
    </div>
  )
}

export function PromptSettingsSection() {
  const { settings, update } = useSettings()
  const toast = useToast()
  const raw = settings?.['ai.promptOverrides'] ?? '{}'
  const overrides = useMemo(() => parsePromptOverrides(raw), [raw])

  const [editing, setEditing] = useState<{ scene: PromptSceneSpec; slot: PromptSlotSpec } | null>(null)
  const [importing, setImporting] = useState(false)
  const [exportOpen, setExportOpen] = useState(false)

  const totalChanged = PROMPT_SCENES.reduce((n, scene) => n + countOverriddenSlots(overrides, scene), 0)

  const persist = async (next: Record<string, string>, message: string) => {
    try {
      await update({ 'ai.promptOverrides': JSON.stringify(next) })
      toast.success(message)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '保存失败')
    }
  }

  const handleSaveSlot = (text: string) => {
    if (!editing) return
    const key = slotStorageKey(editing.scene.key, editing.slot.key)
    const next = { ...overrides }
    if (text.trim().length === 0 || text === editing.slot.defaultValue) delete next[key]
    else next[key] = text
    setEditing(null)
    void persist(next, '已保存提示词片段')
  }

  const handleResetScene = (scene: PromptSceneSpec) => {
    const next = { ...overrides }
    for (const slot of scene.slots) delete next[slotStorageKey(scene.key, slot.key)]
    void persist(next, `已恢复「${scene.label}」默认`)
  }

  const handleResetAll = () => {
    void persist({}, '已恢复全部默认提示词')
  }

  const handleExport = async () => {
    setExportOpen(true)
  }

  const handleImport = (text: string) => {
    const result = importPromptOverrides(text)
    setImporting(false)
    if (!result.ok) {
      toast.error(`导入失败：${result.error}`)
      return
    }
    void persist(
      result.overrides,
      `已导入 ${result.accepted} 项${result.ignored > 0 ? `（忽略 ${result.ignored} 个未知项）` : ''}`,
    )
  }

  return (
    <>
      <div className="mm-list">
        <div className="mm-row">
          <div style={{ flex: 1 }}>
            <div className="mm-row-title">各场景提示词</div>
            <div className="mm-caption">
              只开放「语义要求」片段（角色/规则/禁止项等）。JSON 结构与字段约定仍由程序固定，避免改坏导致解析失败。
              {totalChanged > 0 ? ` 当前已修改 ${totalChanged} 项。` : ' 当前全部为默认。'}
            </div>
          </div>
        </div>
        {PROMPT_SCENES.map((scene) => (
          <SceneBlock
            key={scene.key}
            scene={scene}
            overrides={overrides}
            onEditSlot={(s, slot) => setEditing({ scene: s, slot })}
            onResetScene={handleResetScene}
          />
        ))}
        <div className="mm-btn-row" style={{ padding: '10px 0' }}>
          <button type="button" className="mm-btn mm-btn--sm" onClick={handleExport}>
            导出配置
          </button>
          <button type="button" className="mm-btn mm-btn--sm" onClick={() => setImporting(true)}>
            导入配置
          </button>
          <button type="button" className="mm-btn mm-btn--sm" disabled={totalChanged === 0} onClick={handleResetAll}>
            全部恢复默认
          </button>
        </div>
      </div>

      {editing ? (
        <SlotEditor
          scene={editing.scene}
          slot={editing.slot}
          value={resolvePromptSlot(overrides, editing.scene.key, editing.slot)}
          onCancel={() => setEditing(null)}
          onSave={handleSaveSlot}
        />
      ) : null}

      {importing ? (
        <ImportDialog onCancel={() => setImporting(false)} onConfirm={handleImport} />
      ) : null}

      {exportOpen ? (
        <ExportDialog
          text={exportPromptOverrides(overrides)}
          onClose={() => setExportOpen(false)}
          onCopied={() => toast.success('配置已复制')}
        />
      ) : null}
    </>
  )
}

/** 导出弹层：展示 JSON 并提供复制 */
function ExportDialog({
  text,
  onClose,
  onCopied,
}: {
  text: string
  onClose: () => void
  onCopied: () => void
}) {
  return (
    <Dialog
      open
      title="导出提示词配置"
      onClose={onClose}
      actions={
        <>
          <button
            type="button"
            className="mm-btn mm-btn--primary"
            onClick={() => {
              void (async () => {
                try {
                  await navigator.clipboard.writeText(text)
                  onCopied()
                } catch {
                  /* 剪贴板不可用时用户可手动选中复制 */
                }
              })()
            }}
          >
            复制
          </button>
          <button type="button" className="mm-btn" onClick={onClose}>
            关闭
          </button>
        </>
      }
    >
      <div className="mm-caption" style={{ marginBottom: 8 }}>
        只包含你改过的项。妥善保存，可用于备份或在其他设备导入。
      </div>
      <textarea
        readOnly
        value={text}
        rows={12}
        style={{ width: '100%', fontFamily: 'monospace', fontSize: 12 }}
        onFocus={(e) => e.currentTarget.select()}
      />
    </Dialog>
  )
}
