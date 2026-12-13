/**
 * Prompt 模板 v1（task-70）—— **纯函数、无浏览器/Dexie 依赖**。
 *
 * 与 arch 的批量 CLI（task-73）共用同一契约：CLI 直接 import 本文件拼 prompt，
 * 保证「手动试水」与「App 内生成」输出风格/校验一致。
 * 证据/规格：docs/ARCH-CONTENT-PACKS.md §6、docs/SPEC-CONTENT-PACKS.md §2。
 */

import type {
  ContentKind,
  GenerateTarget,
  PackExample,
  PackMnemonic,
  PackPhrase,
  SingleContentKind,
} from './types'
import { promptSlot } from './prompt-slots.ts'

/** prompt 版本号（写进 momo-pack meta.promptVersion） */
export const PROMPT_VERSION = 'v1'

/** 每类内容每个目标最多生成多少条（合并上限另由数据层限制） */
export const CONTENT_LIMITS: Record<SingleContentKind, number> = {
  examples: 2,
  phrases: 3,
  mnemonics: 1,
}

/** 允许的助记类型（模型输出用的英文代号；与 ARCH prompt 一致） */
export const MNEMONIC_TYPES = ['root', 'assoc', 'story'] as const

/**
 * AI 英文助记类型 → core `Mnemonic.type`（中文）映射。
 * packs/schema 的 Mnemonic.type 只接受 core 的中文类型，UI/落库前用本表转换。
 */
export const AI_MNEMONIC_TYPE_MAP: Record<(typeof MNEMONIC_TYPES)[number], '联想' | '谐音' | '词根' | '词源' | '串记' | '口诀' | '其他'> = {
  root: '词根',
  assoc: '联想',
  story: '联想',
}

/** 把 AI 产出的助记类型规范成 core Mnemonic.type（未知值回退「其他」） */
export function toCoreMnemonicType(type: string): '联想' | '谐音' | '词根' | '词源' | '串记' | '口诀' | '其他' {
  return (AI_MNEMONIC_TYPE_MAP as Record<string, '联想' | '谐音' | '词根' | '词源' | '串记' | '口诀' | '其他'>)[type] ?? '其他'
}

/** 生成结果 JSON schema（给模型看的文本版，保持与 zod 校验一致） */
export const PACK_ITEMS_JSON_SCHEMA = `{
  "items": [
    {
      "headword": "string（原拼写，必须与输入 target 一致）",
      "meaningIndex": "number?（1 起；仅当输入 target 带 meaningIndex 时填写）",
      "examples": [{"en": "string", "cn": "string"}],
      "phrases": [{"en": "string", "cn": "string", "meaningIndex": "number?"}],
      "mnemonics": [{"type": "root|assoc|story", "text": "string（≤60 字中文）"}]
    }
  ]
}`

/** system prompt（固定，版本化；CLI 与 App 共用） */
export function buildSystemPrompt(): string {
  return [
    promptSlot('basic', 'role').replace('v1', PROMPT_VERSION),
    '要求：',
    '1) 只输出严格 JSON（不要 Markdown 代码块/解释/前后缀），schema 见下；',
    `2) ${promptSlot('basic', 'exampleRule')}`,
    `3) ${promptSlot('basic', 'phraseRule')}`,
    `4) ${promptSlot('basic', 'mnemonicRule')}`,
    `5) ${promptSlot('basic', 'forbidRule')}`,
    '6) 每个目标最多 limit 条；无合适内容则输出空数组；',
    '7) headword 必须与输入 target 的 headword 完全一致（大小写可不同）；不得输出输入之外的词。',
    'JSON schema:',
    PACK_ITEMS_JSON_SCHEMA,
  ].join('\n')
}

/** task-128：助记 prompt 版本 */
export const PROMPT_VERSION_MNEMONIC = 'v3.0-mnemonic-c'

/** 助记 system prompt：帮助记住「单词 w → 具体含义 c」的映射（docs/AI-CONTENT-SPEC §3.1） */
export function buildSystemPromptMnemonic(): string {
  return [
    promptSlot('mnemonic', 'role').replace('v3.0-mnemonic-c', PROMPT_VERSION_MNEMONIC),
    promptSlot('mnemonic', 'goal'),
    '要求：',
    '1) 只输出严格 JSON（不要 Markdown/解释/前后缀），schema 见下；',
    '2) 每条助记必须同时锚定「单词拼写/发音/构词」+「该 c 的中文含义」：读完能由 w 想起 c；',
    `3) ${promptSlot('mnemonic', 'allowedForms')}`,
    `4) ${promptSlot('mnemonic', 'forbidRule')}`,
    '5) 每个输入 target 必须原样返回 headword 与 meaningIndex（1 起，与输入一致），不得串到同词其它 c；',
    `6) ${promptSlot('mnemonic', 'lengthRule')}`,
    '7) 输出 mnemonics type ∈ {"root","assoc","story"}。',
    'JSON schema:',
    PACK_ITEMS_JSON_SCHEMA,
  ].join('\n')
}

/** 助记 user prompt：逐条列出 (headword, meaningIndex, pos, cn) */
export function buildUserPromptMnemonic(targets: GenerateTarget[]): string {
  const payload = targets.map((target) => ({
    headword: target.headword,
    meaningIndex: target.meaningIndex,
    meaning: target.meaningIndex != null ? target.meanings[target.meaningIndex - 1] : undefined,
  }))
  return [
    'kind = mnemonics（每个 target 对应一个具体含义 c；必须返回 headword+meaningIndex，并为该 c 生成 1 条助记）',
    'targets（逐条返回，headword+meaningIndex 必须一致）：',
    JSON.stringify(payload),
  ].join('\n')
}

/** 某批次里每个目标的输入摘要（避免把 Word 全量塞进 prompt） */
function targetPayload(target: GenerateTarget): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    headword: target.headword,
    meanings: target.meanings.map((m) => ({ pos: m.pos, cn: m.cn })),
    existing: target.existing,
  }
  if (target.meaningIndex != null) payload.meaningIndex = target.meaningIndex
  return payload
}

export interface BuildUserPromptOptions {
  kind: SingleContentKind
  targets: GenerateTarget[]
  /** 每目标条数上限；缺省 CONTENT_LIMITS[kind] */
  limit?: number
}

/** user prompt（动态；严格 JSON 输入摘要） */
export function buildUserPrompt(opts: BuildUserPromptOptions): string {
  const limit = Math.max(1, Math.floor(opts.limit ?? CONTENT_LIMITS[opts.kind]))
  return [
    `kind = ${opts.kind}`,
    `limit = ${limit}（每个目标最多 ${limit} 条）`,
    `targets = ${JSON.stringify(opts.targets.map(targetPayload))}`,
    '请只输出 JSON 对象 {"items":[...]}，items 顺序与 targets 一致。',
  ].join('\n')
}

/** 解析失败后的修复提示（追加到原 user prompt） */
export function buildRepairPrompt(previousUserPrompt: string, errorSummary: string): string {
  const safe = errorSummary.replace(/\s+/g, ' ').slice(0, 300)
  return [
    previousUserPrompt,
    `你的输出不是合法 JSON（错误：${safe}）。`,
    '请严格只输出符合 schema 的 JSON 对象 {"items":[...]}，不要 Markdown、不要解释、不要额外文字。',
  ].join('\n')
}

/** 把模型条目里的 kind 内容折叠成 momo-pack 条目（校验通过后由 generate 使用） */
export interface RawPackItem {
  headword: string
  headwordLower?: string
  meaningIndex?: number
  examples?: PackExample[]
  phrases?: PackPhrase[]
  mnemonics?: PackMnemonic[]
}

export type { ContentKind }


// ============================================================================
// prompt v2（w-c 级：每个含义独立内容）—— task-73/74 追加，v1 保持不变
// ============================================================================

/** v2 版本号（写进 pack meta.promptVersion='v2'） */
export const PROMPT_VERSION_V2 = 'v2.1'

/** w-c 级：每个含义最多生成多少条 */
export const WC_CONTENT_LIMITS: Record<SingleContentKind, number> = {
  examples: 2,
  phrases: 3,
  mnemonics: 1,
}

/** w-c 级生成目标：一个词的每个含义分别作为目标（meaningIndex 1 起） */
export interface WcMeaningTarget {
  headword: string
  headwordLower: string
  meaningIndex: number
  meaning: { pos?: string; cn: string }
}

/** v2 输出 JSON schema（给模型看的文本版） */
export const PACK_ITEMS_JSON_SCHEMA_V2 = `{
  "items": [
    {
      "headword": "string（原拼写，必须与输入 target 一致）",
      "meaningIndex": "number（1 起，必须等于输入该含义的序号）",
      "skipped": "boolean?（无法与该词其它 c 区分时 true，此时内容数组留空）",
      "examples": [{"en": "string", "cn": "string"}],
      "phrases": [{"en": "string", "cn": "string"}],
      "mnemonics": [{"type": "root|assoc|story", "text": "string（≤60 字中文）"}]
    }
  ]
}`

/** system prompt v2：按「含义」生成，不得串到别的 c */
export function buildSystemPromptV2(): string {
  return [
    `你是英语学习内容编辑（prompt ${PROMPT_VERSION_V2}）。给定一批「单词的某个具体含义」，为每个含义生成例句/词组/助记。`,
    '要求：',
    '1) 只输出严格 JSON（不要 Markdown/解释/前后缀），schema 见下；',
    '2) 每个输入 target 都对应一个「含义」，必须原样输出其 headword 与 meaningIndex（1 起，与输入一致）；',
    '3) **中文含义原文是强约束**：生成内容必须准确表达输入里的 meaning.cn，不得偏离/扩大/换成该词的其他义项，不得串到同词其它 c；',
    '4) **每条例句/词组都必须出现目标词本身**（原形或变形）；**近义/近重复 c 必须区分**：如果一个词的两个 c 含义接近（如 sheet 的“（一）张/纸”、take 的“拿走/携带”），必须让内容体现差异；若确实无法区分，输出该 c 的 `"skipped": true` 且内容数组留空，**不要编造重复内容**；',
    '5) examples：1–2 条英文例句 + 中文翻译；phrases：2–3 条英文短语 + 中文释义；mnemonics：1 条助记（type ∈ root/assoc/story，≤60 字中文）；例句/词组必须包含该词原形/变形，且**同一词不同 c 之间不得重复同一英文内容**；',
    '6) 不得编造生僻义/错误翻译；只输出输入里出现的 (headword, meaningIndex)，不得输出额外目标。',
    'JSON schema:',
    PACK_ITEMS_JSON_SCHEMA_V2,
  ].join('\n')
}

/** user prompt v2：每批列出 (headword, meaningIndex, pos, cn) */
export function buildUserPromptV2(targets: WcMeaningTarget[], limit: Record<SingleContentKind, number> = WC_CONTENT_LIMITS): string {
  const payload = targets.map((t) => ({
    headword: t.headword,
    meaningIndex: t.meaningIndex,
    meaning: { ...(t.meaning.pos ? { pos: t.meaning.pos } : {}), cn: t.meaning.cn },
  }))
  return [
    `kind = mixed（每含义：例句+词组+助记；中文含义原文见 target.meaning.cn，必须严格对应）`,
    `limit = ${JSON.stringify(limit)}`,
    'targets（必须逐条返回，headword+meaningIndex 一致）：',
    JSON.stringify(payload),
  ].join('\n')
}

// ============ Prompt v3：本义 / 引申链（semantics，task-76） ============

/**
 * prompt 版本（v3 semantics）；与 arch CLI task-78 共用同一契约。
 * 输出统一为 `{items:[{headword, coreSenses, meaningMap}]}`（便于批量/CLI 复用）。
 */
export const PROMPT_VERSION_V3 = 'v3.7-semantics'

/** semantics prompt 的输入目标（CLI/App 通用；meaningIndex 缺省按数组下标 1 起） */
export interface SemanticsPromptTarget {
  headword: string
  headwordLower?: string
  meanings: Array<{ meaningIndex?: number; pos?: string; cn: string }>
}

/** v3.4 输出 JSON schema 文本（给模型看）：**每个含义一条 coreSenseLabel** */
export const SEMANTICS_JSON_SCHEMA = `{
  "items": [
    {
      "headword": "string（原拼写，与输入一致）",
      "meanings": [
        {
          "meaningIndex": "number（1 起，每个含义必须且只能出现一次）",
          "coreSenseLabel": "string（2–6 字中文规范化本义标签；同一本义的所有 c 必须逐字完全相同；不同本义必须不同）",
          "coreSenseNote": "string?（≤40 字，解释该本义/标注理由）",
          "origin": "string?（≤20 字，词源/词根本义等）",
          "confidence": "high|medium|low",
          "steps": ["string?（可选，2–4 步、每步 ≤20 字，顺序从本义到该 c）"]
        }
      ]
    }
  ]
}`

/** v3.4 system prompt：先读全部 c，再由模型自行拆合，用**相同 label** 表示同一本义 */
export function buildSystemPromptV3(): string {
  return [
    `你是英语词义结构标注编辑（prompt ${PROMPT_VERSION_V3}）。给定一个英文单词及其中文释义列表（含义下标从 1 起），`,
    '为**每个含义**标注它来源的「本义」，只输出严格 JSON（不要 Markdown/解释/前后缀）：',
    '0) **核心理解（最重要）：「本义」是一个集合/多值映射，不是唯一值。** 一个单词完全可能同时拥有 2–3 个（最多 4 个）不同的本义；不要把「本义」误解成「全词只有一个本义」。',
    '1) 必须分两步做：',
    '   第一步【先识别本义集合】：通读该词**全部含义**，先列出该词共有哪些**不同的本义**（1–4 个；很多词有 2–3 个，例如一词多义、名动同形、具体义与抽象义、不同词源并存时）；',
    '   第二步【再映射】把每个 c 映射到上一步的其中一个本义：同一本义用**逐字相同** label，不同本义用**不同** label。',
    '1.1) 反例约束（必须避免）：',
    '   - ❌ 不要因为「本义」这个词，就把全词所有 c 硬塞进同一个 label——只要 c 之间是不同词性、具体↔抽象、不同语义场或不同词源，就应分属**不同本义**；',
    '   - ❌ 也不要为了多拆而把**同一个本义**拆成多个 label（同源/直接近义引申必须合并）。',
    '1.2) 大本义再拆规则（重要，针对 charge/abstract 这类多义大词）：',
    '   - 若某个 coreSenseLabel 覆盖 **≥6 个 c**，必须检查能否拆成 2–4 个更细的本义；',
    '   - 出现以下任一情况**必须拆**：c 之间词性不同（名/动/形…）、具体↔抽象、不同语义域、或引申路径明显不同（如「收费/充电/控告/负责」这类本义已分裂）；',
    '   - 拆分后**每个 c 重新标注 coreSenseLabel**，同一新本义仍逐字一致、不同新本义不同 label；',
    '   - 若检查后确认无法干净拆分（各 c 共享同一底层本义、只是语用差异），允许保留宽泛本义，但必须在 `coreSenseNote` 写明「多义共享本义：<理由>」，不得静默保留大组。',
    '   - 真实反例（必须避免）：charge 的 12 个 c 不能全部归「装载」，至少区分「收费 / 充电 / 控告 / 负责」等 2–4 个细本义；abstract 的 11 个 c 不能全部归「抽离提取」，应区分「提取动作 / 抽象概念 / 摘要」；',
    '   - 正例：advance 的 12 个 c 拆成「向前推进」与「提前支付」两个本义（不同词性/语义域），是合格粒度。',
    '   - steps 必须体现细分差异：不同细本义的 steps 不得完全复用同一串路径（否则说明只是换了 label、没有真正拆开）；同一细本义内的 c 可共享路径起点。',
    '1.3) 跨词性大类必拆（针对 abstract 这类「词源同源、但名词/形容词/动词混合」的大词）：',
    '   - 若同一 label 覆盖 **≥8 个 c**，且这些 c 横跨不同词性大类（名词实体 / 形容词 / 动词动作 / 副词等）或明显不同语义角色，**即使词源同源也必须至少拆 2 个细本义**，按词性/语义角色重新标 label；',
    '   - 示例（必须拆）：abstract 的 c 至少拆出「提取动作（动词：提取/抽象化/转移）」「抽象概念（名词/形容词：抽象/抽象概念/抽象的/深奥）」「摘要（名词实体：摘要/做摘要/写梗概）」中的 ≥2 类；charge 拆 6 个细本义是正例；',
    '   - 反例（不要拆碎）：同一词性、同一语义角色内部（如多个具体名词义）仍应合并，不要为凑数量拆；但「词源同源」不能作为跨词性合并的理由。',
    '2) 每个含义输出一条：{meaningIndex, coreSenseLabel(2–6 个中文字的规范化本义标签), coreSenseNote?(≤40字解释), origin?(≤20字，词源/词根本义), confidence(high|medium|low), steps?(可选 2–4 步、每步≤20字，从本义到该 c)}。',
    '3) **标签一致性（最重要）**：同一个本义的所有 c 必须使用**逐字完全相同**的 coreSenseLabel；不同本义必须使用不同 label。同义不同写法（如「同食同伴」vs「共同进食者」）视为错误。',
    '4) label 用中文概括本义：例：多个 c 都源于「一起吃饭的人」→ 统一写「同食同伴」；不要写整句、不要带标点/编号、不要复述释义原文。',
    '5) 每个 meaningIndex 必须且只能出现一次；不得添加输入之外的词/含义；无法可靠判断时 confidence=low 并在 coreSenseNote 说明。',
    '6) 只输出 JSON：{"items":[{"headword":"...","meanings":[{"meaningIndex":1,"coreSenseLabel":"同食同伴","coreSenseNote":"...","origin":"...","confidence":"high","steps":["...","..."]}]}]}',
    'JSON schema:',
    SEMANTICS_JSON_SCHEMA,
  ].join('\n')
}

function semanticsTargetPayload(t: SemanticsPromptTarget): Record<string, unknown> {
  return {
    headword: t.headword,
    meanings: t.meanings.map((m, i) => ({
      meaningIndex: m.meaningIndex ?? i + 1,
      ...(m.pos ? { pos: m.pos } : {}),
      cn: m.cn,
    })),
  }
}

/**
 * v3 user prompt（两种调用方式，App 批量 / CLI 单词均可用）：
 * - `buildUserPromptV3(targets)`：批量（targets 数组）；
 * - `buildUserPromptV3(word, meanings)`：单词语义（meanings 按数组顺序 1 起）。
 * 输出统一为 `{"items":[...]}` 包装，便于批量解析（task-78 CLI 同契约）。
 */
export function buildUserPromptV3(targets: readonly SemanticsPromptTarget[]): string
export function buildUserPromptV3(
  word: string,
  meanings: ReadonlyArray<{ cn: string; pos?: string; meaningIndex?: number }>,
): string
export function buildUserPromptV3(
  input: readonly SemanticsPromptTarget[] | string,
  meanings?: ReadonlyArray<{ cn: string; pos?: string; meaningIndex?: number }>,
): string {
  const targets: SemanticsPromptTarget[] =
    typeof input === 'string'
      ? [{ headword: input, meanings: (meanings ?? []).map((m) => ({ ...m })) }]
      : [...input]
  return [
    `targets = ${JSON.stringify(targets.map(semanticsTargetPayload))}`,
    '请先通读每个 headword 的全部含义，再逐条输出 JSON 对象 {"items":[...]}；meanings 必须覆盖该词全部 meaningIndex，同一本义用完全相同的 coreSenseLabel。',
  ].join('\n')
}

/** v3 修复提示（输出不合法 JSON / 映射缺失时追加） */
export function buildSemanticsRepairPromptV3(previousUserPrompt: string, errorSummary: string): string {
  const safe = errorSummary.replace(/\s+/g, ' ').slice(0, 300)
  return [
    previousUserPrompt,
    `你的输出不符合要求（错误：${safe}）。`,
    '请严格只输出符合 schema 的 JSON 对象 {"items":[...]}：每个含义一条、meaningIndex 覆盖且不重复、confidence 必填；',
    '同一本义的所有 c 必须使用逐字相同的 coreSenseLabel（不同本义必须不同）；不要 Markdown/解释。',
  ].join('\n')
}

// ============ Prompt v4：本义 / 引申链（grouped semantics，task-96） ============

/**
 * prompt 版本（v4 semantics，grouped 输出）。
 *
 * 与 v3 的关键差异：**模型直接输出分组结构**——
 * `{items:[{headword, coreSenses:[{index,label,gloss,origin?,confidence}], meaningMap:[{meaningIndex,coreSenseIndex,steps?}]}]}`。
 * label 只在 coreSenses 出现一次，c 通过 coreSenseIndex 引用 → **结构上保证同本义 label 逐字一致**
 * （v3 是每个 c 各写一次 coreSenseLabel，靠模型自觉，实测会出现「看是否指图纸」这类非本义 label）。
 *
 * 规格与校验规则：docs/SEMANTICS-FORMAT.md（含 plan/base/abstract 期望输出）。
 * 兼容：v3 的 buildSystemPromptV3/buildUserPromptV3/buildSemanticsRepairPromptV3 **保留不动**，
 * 由 dev-engine 在 generate.ts / CLI 切到 v4 后旧版才可删除。
 */
export const PROMPT_VERSION_V4 = 'v4.0-semantics-grouped'

/** v4 输出 JSON schema 文本（给模型看）：**每词一份 coreSenses + 映射表** */
export const SEMANTICS_JSON_SCHEMA_V4 = `{
  "items": [
    {
      "headword": "string（原拼写，与输入一致）",
      "coreSenses": [
        {
          "index": "number（1 起，词内连续不重复）",
          "label": "string（2–6 个汉字，必须是「含义/义项」，如：基础、图纸、计划；不得是检查步骤或词源）",
          "gloss": "string（≤40 字，解释这个本义是什么）",
          "origin": "string?（≤20 字且必须解释含义，如「拉丁 basis=基础」；没有把握就省略整个字段）",
          "confidence": "high|medium|low"
        }
      ],
      "meaningMap": [
        {
          "meaningIndex": "number（1 起，覆盖输入每个含义且只能出现一次）",
          "coreSenseIndex": "number（指向上面 coreSenses[].index）",
          "steps": ["string?（可选，2–4 步、每步≤20 字，只写「本义→该含义」的语义演变）"]
        }
      ]
    }
  ]
}`

/** v4 system prompt：先归纳本义集合，再映射 c；标签只写一次（结构保证一致） */
export function buildSystemPromptV4(): string {
  return [
    `你是英语词义结构标注编辑（prompt ${PROMPT_VERSION_V4}）。给定一个英文单词及其中文释义列表（含义下标从 1 起），`,
    '输出该词的「本义（core sense）」分组，以及每个含义到本义的映射。只输出严格 JSON（不要 Markdown/解释/前后缀）：',
    '',
    '0) **输出结构（v4 核心改动，必须遵守）**：每个 headword 只输出一份 `coreSenses`（本义清单，每项含 index/label/gloss/origin?/confidence）',
    '   和 `meaningMap`（每个含义一条，用 `coreSenseIndex` 指向本义 index）。**label 只出现在 coreSenses 里一次**，',
    '   同本义的多条含义共享同一个 coreSenseIndex，因此不需要、也不允许在每个含义里重复写 label。',
    '',
    '1) **label 必须是「含义」**：2–6 个汉字，能独立回答「这个词的这一个本义是什么意思」（名词/动词/形容词性短语均可）。',
    '   1.1 正例：基础、底部、基地、图纸、计划、设计、抽取、摘要、抽象概念、向前推进、提前支付。',
    '   1.2 反例（出现即不合格）：',
    '        ❌ 「看是否指图纸」（这是检查步骤，不是含义）',
    '        ❌ 「源自希腊 basis」（这是词源，不是含义）',
    '        ❌ 「是否指基础」「检查是否为平面图」「可能是…」（检查/揣测口吻）',
    '        ❌ 「拉丁文」「英语词」「词根义」（语言/词源说明）',
    '        ❌ 「本义→引申义」「第一步含义」（箭头/步骤连接词）',
    '   1.3 禁止包含以下字样：是否、看、检查、源自、源古、来自、出自、词源、词根、希腊、拉丁、英语、法语、德语、→、->、推导、判断、确认、核对；',
    '       禁止以「的」堆叠（如「…的…的」），禁止标点/编号/引号。label 应是「基础」「图纸」这样的纯中文短词，不是整句。',
    '',
    '2) **gloss（本义解释）**：≤40 字，用一句中文说明这个本义是什么（可含「指…」「即…」），不要复述某个具体释义原文、不要写检查过程。',
    '3) **origin（词源，可选，宁缺毋滥）**：≤20 字，且**必须带含义解释**，格式如「拉丁 basis=基础」「古英语 plan=平面」「法语 suite=跟随」。',
    '   只写「源自希腊 basis」「希腊语」这类**没有解释含义的写法一律不允许**；没把握就省略 origin 整个字段。',
    '4) **steps（引申链，可选）**：2–4 步、每步≤20 字，只描述「本义 → 该含义」的语义演变（如「图纸」→「按图施工的方案」→「计划」）。',
    '   禁止写是否/检查/来源/词源内容；也禁止元推理词（通读、义项、定名、归并、其中、综上、判断、可见、分类、统计、归纳、标注、映射、判定、推断、总结、首先、其次、然后、释义、归为、归入、判为、分为、区分、其余、归类、拆分、划为）。steps 是给学习者看的意义链，不是推理日志。同一 coreSense 下的不同含义可以共用起点，但不要照抄检查过程或标注步骤。',
    '',
    '5) **拆合规则**（沿用 v3 的经验，但 v4 用结构表达）：',
    '   5.1 一个词 1–4 个本义；同一本义的不同含义只能映射到同一个 coreSenseIndex，不同本义必须用不同 coreSense 项。',
    '   5.2 若某本义覆盖 ≥6 个含义，检查是否需要拆成 2–4 个更细本义：含义跨词性（名/动/形）、具体↔抽象、语义域明显不同、引申路径不同 → 必须拆；',
    '   5.3 同一词性、同一语义角色内的近义含义（如多个具体名词义）不要拆碎；同义/直接近义的 label 必须合并（如「同食同伴」与「共同进食者」只保留一个）。',
    '   5.4 典型正例：abstract → 抽取 / 抽象概念 / 摘要；charge → 收费 / 充电 / 控告 / 负责；plan → 图纸 / 计划（必要时 设计）。',
    '',
    '6) **完整性与一致性不变量（违反即不合格）**：',
    '   - coreSenses 1–4 项，index 从 1 起连续不重复；label 词内唯一（逐字不同），不得近义重复；',
    '   - meaningMap 必须覆盖输入的每个 meaningIndex **恰好一次**；coreSenseIndex 必须指向存在的 coreSense；',
    '   - 每个 coreSense 至少被 1 个含义引用（不得出现没人用的本义）；不得添加输入之外的词/含义；',
    '   - 无法可靠判断时 confidence=low，并在 gloss 里写明「暂按…归并」；不要编造词源。',
    '',
    '7) 只输出 JSON：{"items":[{"headword":"...","coreSenses":[{"index":1,"label":"基础","gloss":"事物的根本或起点","origin":"拉丁 basis=基础","confidence":"high"}],"meaningMap":[{"meaningIndex":1,"coreSenseIndex":1,"steps":["基础","作为支撑的部分"]}]}]}',
    'JSON schema:',
    SEMANTICS_JSON_SCHEMA_V4,
  ].join('\n')
}

/**
 * v4 user prompt（两种调用方式，App 批量 / CLI 单词均可用）：
 * - `buildUserPromptV4(targets)`：批量（targets 数组）；
 * - `buildUserPromptV4(word, meanings)`：单词语义（meanings 按数组顺序 1 起）。
 * 输出统一 `{items:[...]}`；引导模型「先归纳 coreSenses，再逐条映射」。
 */
export function buildUserPromptV4(targets: readonly SemanticsPromptTarget[]): string
export function buildUserPromptV4(
  word: string,
  meanings: ReadonlyArray<{ cn: string; pos?: string; meaningIndex?: number }>,
): string
export function buildUserPromptV4(
  input: readonly SemanticsPromptTarget[] | string,
  meanings?: ReadonlyArray<{ cn: string; pos?: string; meaningIndex?: number }>,
): string {
  const targets: SemanticsPromptTarget[] =
    typeof input === 'string'
      ? [{ headword: input, meanings: (meanings ?? []).map((m) => ({ ...m })) }]
      : [...input]
  return [
    `targets = ${JSON.stringify(targets.map(semanticsTargetPayload))}`,
    '对每个 headword：先通读全部含义，归纳 1–4 个「本义」（coreSenses：index/label/gloss/origin?/confidence；label 必须是 2–6 字含义，禁止写成检查步骤或词源），',
    '再把每个含义映射到 coreSenseIndex（覆盖全部 meaningIndex 且不重复；需要时给 steps 2–4 步含义演变）。',
    '只输出 {"items":[...]}；label 只在 coreSenses 出现一次，不要在每个含义里重复 label。',
  ].join('\n')
}

/** v4 修复提示（输出不合法 JSON / 映射缺失 / label 违规时追加） */
export function buildSemanticsRepairPromptV4(previousUserPrompt: string, errorSummary: string): string {
  const safe = errorSummary.replace(/\s+/g, ' ').slice(0, 300)
  return [
    previousUserPrompt,
    `你的输出不符合 v4 要求（错误：${safe}）。`,
    '请严格只输出符合 schema 的 JSON 对象 {"items":[...]}，并逐条自检：',
    '① coreSenses 1–4 项、index 从 1 起连续、label 2–6 个汉字且是「含义」（不得含 是否/看/检查/源自/希腊/拉丁/箭头 等字样，不得是词源）；',
    '② meaningMap 覆盖每个 meaningIndex 恰好一次，coreSenseIndex 均有效；③ 每个 coreSense 至少被引用一次；',
    '④ origin 若有则 ≤20 字且必须解释含义（如「拉丁 basis=基础」），否则省略；⑤ steps 若有则 2–4 步、每步≤20 字、只写含义演变。',
    '不要 Markdown/解释。',
  ].join('\n')
}


// ============ Prompt F8：生成元 → 含义 引申图（task-148/159） ============

export const PROMPT_VERSION_DERIVATION_MAP = 'v1.5-derivation-map'

/** F8 输入：word + 全部 c（task-159：不再发送 coreSenses/本义集合） */
export interface DerivationMapSource {
  word: string
  /** 含义集合（默认输入） */
  meanings: Array<{
    index: number
    cn: string
    pos?: string
    /**
     * 2026-12-12：该义项**当前已被标记为不常考**（含历史导入/手工/AI）。
     * 必须告诉模型，否则它在「去冗余、选代表」时会把一个已被隐藏的义项
     * 当作代表保留，导致该等价组最终**全被标记**、一个代表都不剩。
     */
    marked?: boolean
  }>
  /**
   * 2026-12-06 用户需求：按本义集合生成时的输入。
   * 传了且 mode='coreSenses' 时，AI 以本义为一等公民归纳生成元并据此分组。
   */
  coreSenses?: Array<{ index: number; label: string; gloss?: string }>
  /** 'meanings'（默认）/ 'coreSenses' */
  sourceSet?: 'meanings' | 'coreSenses'
}

/**
 * 用户提供的 11 个示例原文（task-159：全部放入 prompt，不精简）。
 * 来源 docs/prompts/derivation-map-examples.md；修改示例时同步本常量与 v1.2 文档。
 */
export const DERIVATION_MAP_EXAMPLES = `## 示例格式

- 先写「本义/核心义」= 生成元（构词/词源/意象）
- 再按分组列出实际含义，每组注明引申依据（作用对象 / 使用场景 / 词性 / 抽象程度）
- 可附「逻辑」一句话总结；例句可选
- Mermaid 输出时：根节点 = 生成元；一级节点 = 分组依据；二级节点 = 中文含义（可带英文搭配）

## 示例 1：compose
本义/核心义：com-（一起）+ pose（放置）= 放在一起
- 部分组成整体 → 组成、构成（be composed of）
- 文字/音符放在一起 → 创作、作曲、写作
- 情绪/表情整理归位 → 使平静、镇定（compose oneself）
- 铅字放在一起 → 排版、排字
逻辑：同一个「放在一起」，对象不同：部分、文字音符、情绪表情、字模。

## 示例 2：cunning
本义/核心义：古英语 cunnan（知道、懂得）→ 会来事、有本事
- 聪明用在技艺/做事 → 巧妙的、精巧的
- 聪明用在算计人/谋利 → 狡猾的、狡诈的
- 名词 → 狡猾、狡诈
逻辑：同一个「精明会来事」，语境决定褒贬。

## 示例 3：club
本义/核心义：粗棒/一团、一束 → 聚成一团/一伙
- 物理粗棒 → 棍棒、球杆
- 一束/一团 → 一束（头发）
- 人聚成一伙 → 俱乐部、社团
- 人聚在一起玩的场所 → 夜总会
- 钱聚到一起 → 凑钱、集资（club together）
逻辑：核心「聚成一团/一束/一伙」，分别落到物、人、钱。

## 示例 4：civil
本义/核心义：拉丁 civis（公民）/ civilis（城邦的）
- 属于公民/城邦 → 公民的、国民的（civil rights / civil war）
- 与刑事相对 → 民事的（civil case）
- 公民之间应有的样子 → 有礼貌的、文明的（Be civil.）
- 属于公民社会、非军事 → 文职的、民用的（civil servant / civil aviation）
逻辑：核心「公民/城邦的」，分别落到权利、法律、教养、非军事领域。

## 示例 5：dear
本义/核心义：古英语 dēore = 珍贵的、值钱的、被珍视的
- 东西珍贵/值钱 → 昂贵的（too dear）
- 事物宝贵 → 珍贵的（dear to sb）
- 人被珍视 → 亲爱的、心爱的（Dear Sir / my dear friend）
- 感叹词 → 哎呀（Oh dear!）
逻辑：同一个「珍贵」，分别用在物、事物、人上。

## 示例 6：congress
本义/核心义：con-（一起）+ gress（走）= 走到一起、聚到一起
- 代表们聚在一起 → 代表大会、国会、议会
- 人们走到一起交往 → 交往、接触（旧义/书面义）
逻辑：核心「聚到一起」，分别落到政治代表和人际交往。

## 示例 7：decoration
本义/核心义：拉丁 decorare（装饰、使美观）/ decus（体面、光荣）→ 使体面、增光
- 使环境好看体面 → 装饰、装潢（Christmas decorations）
- 给荣誉/身份增光的佩戴物 → 奖章、勋章（award a decoration）
逻辑：同一个「使体面、增光」，分别落到环境和荣誉身份。

## 示例 8：decree
本义/核心义：拉丁 decernere（分辨清楚后作出决定）→ 权威地决定/裁定
- 人/法院/国王作出决定 → 法令、命令、裁定（royal decree / court decreed）
- 命运/上帝作出决定 → 注定、天命（fate decreed that...）
逻辑：核心「权威决定」，作用对象从人/机构扩展到命运/神。

## 示例 9：discourse
本义/核心义：dis-（来回）+ currere（跑）= 来回跑
- 思路来回推演 → 论述、推理
- 人与人之间来回说 → 话语、言谈、交谈（spoken discourse）
- 正式展开讲 → 论述、演讲、文章（a discourse on ethics）
- 学术语境 → 话语、话语体系（discourse analysis）
逻辑：核心「来回跑」，分别落到思维、言语、文章、学术话语。

## 示例 10：dismay
本义/核心义：dis-（去掉）+ may/might（力量）→ 失去力量、泄气
- 突然受威胁而失胆 → 惊慌、胆寒（be dismayed at）
- 力量被抽走后的低落 → 沮丧、灰心（in dismay）
- 名词 → 惊慌、沮丧、惊愕（to one's dismay）
逻辑：同一个「泄气/失胆」，程度和语境偏惊慌或偏沮丧。

## 示例 11：regard
本义/核心义：re-（加强）+ garder（看守、注意）= 留意地看、注视
- 把目光投向人 → 关心、重视、尊重（regard as important / hold in high regard）
- 把目光投向某点 → 方面、关于（in this regard / with regard to）
- 把目光投向某人表示致意 → 问候（regards）
逻辑：核心「看/把目光投向」，分别落到人（关心/尊重/问候）和事（方面/关于）。

## 汇总规律（必须体现在生成中）

1. 作用对象不同：club（物→人→钱）、dear（物→人）、decoration（环境→荣誉）
2. 使用场景不同：civil（公民权利→民事法律→公民教养→非军事）、congress（政治→人际）、decree（人/机构→命运）
3. 词性不同：dismay（动词→名词）、regard（动词→名词）、cunning（形容词→名词）
4. 抽象程度不同：compose（具体→抽象）、discourse（具体→抽象）、regard（具体→抽象）
核心：本义是一个动作或意象；引申义是它在不同对象、场景、词性、抽象层级上的投影。`

/** F8 system prompt：仿照示例，从单词+全部 c 归纳生成元，按对象/场景/词性/抽象层级引申 */
export function buildDerivationMapSystemPrompt(): string {
  return [
    promptSlot('derivationMap', 'role').replace('v1.5-derivation-map', PROMPT_VERSION_DERIVATION_MAP),
    '',
    promptSlot('derivationMap', 'coreSentence'),
    '',
    // 2026-12-05 新增：含义格式 + 场景词高亮（两条硬性排版要求）
    promptSlot('derivationMap', 'meaningFormat'),
    promptSlot('derivationMap', 'sceneHighlight'),
    '',
    '【生成元取法（最高优先级，务必遵守）】',
    'A) **优先用「词根词缀拼接法」得到生成元**：先把单词拆成 前缀 / 词根 / 后缀，逐段给出含义，再把它们拼成一句可理解的「本义/核心义」。',
    'B) 写法尽量严格照这个格式（每段都要有括号注释；**后缀必须说明是什么后缀、表什么**）：',
    '   本义/核心义：前缀 in-（在上）+ 词根 cid（落）+ 后缀 -ence（名词后缀，表状态）→ 落到身上',
    'C) 逐段要求：',
    '   - 前缀：给出前缀本身 + 括号里的核心含义（如 `re-（回/再）`、`in-（在上/进入）`）；',
    '   - 词根：给出词根 + 括号里的动作/意象（如 `cid（落）`、`port（拿/运）`）；',
    '   - 后缀：术语 + 括号里「什么后缀 + 表什么」（如 `-ence（名词后缀，表状态）`、`-ify（动词后缀，表使变成）`、`-ous（形容词后缀，表充满…的）`）；',
    '   - 最后用 `→` 给出拼起来之后的整体本义/核心义。',
    'D) 只有在**确实无法用词根词缀解释**时才退回词源/意象（如借词、专有名词、无可靠词源），并在该行明确写「（非词根词缀，按词源/意象）」；不要为了套格式硬拆或编造词根。',
    'E) text 的第一行、mermaid 的根节点、rootLabel 必须指向同一个生成元表述，不要一处写词根拼接、另一处写别的说法。',
    '',
    '【硬性要求】',
    '1) 生成元是归纳性解释，不要求唯一标准答案；有可靠词源时可参考词源，但不要声称官方定义；不确定不要编造。',
    `2) ${promptSlot('derivationMap', 'forbidRule')}`,
    '3) text 必须**仿照下方示例格式**：先写「本义/核心义：生成元」，再按分组列出实际含义（每组注明引申依据：作用对象/使用场景/词性/抽象程度），最后写「逻辑：…」一句总结。',
    '4) mermaid 必须**镜像 text 的层级**：根节点=生成元；一级节点=对象/场景/词性/抽象层级分组；二级节点=中文含义（可带英文搭配）。不要把所有 c 平铺成无分组的一层。',
    '',
    '【示例（格式仿照这些示例；覆盖 11 个词，全部保留原文）】',
    DERIVATION_MAP_EXAMPLES,
    '',
    '【输出要求（不变）】',
    '1) 只输出严格 JSON（不要 Markdown 代码块/解释/前后缀）：{"rootLabel":"string","mermaid":"string?","text":"string?","lines":[{"text":"string","meaningIndexes":[number]}]}；',
    '2) rootLabel：2–10 字中文，单一最共性生成元；',
    '3) mermaid：优先 Mermaid mindmap（以 `mindmap` 开头），不可用时用 `flowchart LR`；根节点措辞与 text 首行「本义/核心义」一致；',
    '4) text：按示例格式（本义/核心义 + 分组 → 含义 + 逻辑）；text 中每个以「- 」开头的行都必须有唯一对应的 lines 条目；',
    '5) lines：数组，每条 {text:string, meaningIndexes:number[]}；text 必须与该 `- ` 行内容一致（可省略开头的「- 」）；meaningIndexes 只能取输入 c 的 index，不得编造；错误 c 从 text 与 lines 一起省略；',
    '6) 不得编造输入之外的含义/词性；错误 c 省略不引申；',
    '7) 若无法统一，rootLabel 写最接近的共性生成元，mermaid 用多个分支说明；不要输出空图。',
  ].join('\n')
}

/** F8 user prompt：只发 word + meanings（不发送本义集合） */
export function buildDerivationMapUserPrompt(source: DerivationMapSource): string {
  const byCoreSenses = source.sourceSet === 'coreSenses' && (source.coreSenses?.length ?? 0) > 0
  if (byCoreSenses) {
    const senses = source.coreSenses ?? []
    return [
      `word = ${source.word}`,
      '【本次以「本义集合」为生成依据】',
      'coreSenses（全部本义；index 从 1 起）：',
      JSON.stringify(senses.map((sense) => ({ index: sense.index, label: sense.label, ...(sense.gloss ? { gloss: sense.gloss } : {}) }))),
      // 2026-12-06：明确说明 meanings 可能是**过滤后**的子集，index 不是连续 1..N
      `meanings（可用于映射的中文含义 c；index 为该 c 的原始序号，**可能不连续**；仅用于建立映射，不要另起一套生成元）：`,
      JSON.stringify(
      source.meanings.map((meaning) => ({
        index: meaning.index,
        cn: meaning.cn,
        ...(meaning.pos ? { pos: meaning.pos } : {}),
        ...(meaning.marked ? { marked: true } : {}),
      })),
    ),
      '',
      '【本义模式的结构约束（最高优先级，务必遵守）】**图的终点（叶子节点）必须是本义集合里的本义，不是中文含义 c。**',
      '正确结构（从上到下）：',
      '  根节点 = 生成元（本义/核心义的整体表述）',
      '  → 中间层 = 区分的依据：作用对象 / 使用场景 / 词性 / 抽象层级（这些是**过路节点**，不是终点）',
      '  → 叶子节点 = coreSenses 里的一个本义（用【】包住本义序号，形如「本义一」「本义二」，或直接写该本义的 label）',
      '错误结构（禁止）：把中文含义 c 当叶子节点挂上去（例如「【v.】使通风」这种是含义，不是本义）。',
      '含义 c 的作用：仅用于在 text 里说明「这个本义对应哪几个实际含义」，**不要出现在 mermaid 的叶子节点位置上**。',
      '',
      '具体要求：',
      '1) mermaid 的每个叶子节点都必须能对应到 coreSenses 中的某一项（label 逐字一致，或写「本义N」并保证 N 在 coreSenses 范围内）。',
      '2) 若某个 coreSense 无法从生成元顺理成章推出，仍要作为叶子节点出现，但其父层要写明阻碍（如「需特定语境」「语义已漂移」），不得省略。',
      '3) 中间层节点只写「作用对象为 **X** 」/「使用场景为 **Y** 」/「抽象层级为 **Z** 」这类依据短语，不要把含义写进中间层。',
      '4) text 部分：仍然按「本义/核心义 + 分组的实际含义（带词性）」写，用于给人读含义映射；但**mermaid 图与 text 结构不必逐层镜像**——mermaid 表达「生成元→依据→本义」，text 表达「本义→各中文含义」。',
      '5) lines 按 text 的「- 」行给出 {text, meaningIndexes}，index 取上面 meanings 里的 index（不是 coreSenses，也不是连续序号）。',
      '   **重要**：若某条 text 行讲的含义没有出现在上面 meanings 里（例如它被标记为不常考已排除），该行 meaningIndexes 直接给 **空数组 []**，不要编造 index。这是合法输出。',
      '',
      '6) 生成元仍**从 coreSenses 归纳生成元**（本义是该词最底层来源，优先级高于单个中文含义），不得改用含义反推生成元。',
      '7) lines 的 meaningIndexes **索引来自上面 meanings，不是 coreSenses**——这是两套编号，混用会让映射错位。',
      '',
      '输出仍是 {rootLabel,mermaid?,text?,lines?}；mermaid 用 mindmap 或 flowchart LR。',
    ].join('\n')
  }
  return [
    `word = ${source.word}`,
    'meanings（全部 c；index 从 1 起；若发现某个 c 不属于该词，可省略不引申）：',
    JSON.stringify(
      source.meanings.map((meaning) => ({
        index: meaning.index,
        cn: meaning.cn,
        ...(meaning.pos ? { pos: meaning.pos } : {}),
        ...(meaning.marked ? { marked: true } : {}),
      })),
    ),
    '请仿照系统提示中的示例格式，输出 {rootLabel,mermaid?,text?,lines?}；lines 为 text 中每个「- 」行给出 {text,meaningIndexes}（索引来自上面 meanings）；mermaid 用 mindmap 或 flowchart LR，并镜像 text 的层级。',
  ].join('\n')
}

// ============ 0.23.0：一键标 nc（依据生成元是否能在真实例句里被推断出具体含义） ============

/** 0.23.1：v1.0 过于「宁少勿滥」导致漏标，改为「先构造真实例句再判定 + 拿不准倾向标」 */
export const PROMPT_VERSION_NC = 'v1.2-nc'

/** 用户给定的 nc 定义原文（勿改字；改需同步 README/使用说明） */
export const NC_DEFINITION_TEXT =
  '所谓nc，就是把当前单词的引申图数据中文字部分的那个“本义/核心义”代入大多数情形下的真实阅读理解例句（尤其是考研）中后，不能根据相应例句环境推断得到具体含义/指代的未标记不常考（默认）的含义c。'

export interface NcPromptSource {
  word: string
  /** 可选：调用方用于回填，prompt 不使用 */
  wordId?: string
  /** 生成元 / 本义核心义（**必须与引申图数据一致**，由调用方从 derivationMap 取） */
  rootLabel: string
  /** 引申图文字全文（可选但强烈建议传：避免模型自行改写核心义） */
  rootText?: string
  /** 引申图第一段「本义/核心义」原文（可选） */
  rootFirstParagraph?: string
  /** 候选含义（index 为原始 1 起序号） */
  meanings: Array<{
    index: number
    cn: string
    pos?: string
    /**
     * 2026-12-12：该义项**当前已被标记为不常考**（历史导入/手工/AI 均可能）。
     * 必须告诉模型：否则它在「去冗余、选代表」时可能把一个已被隐藏的义项
     * 当作代表保留，导致该等价组最终**全被标记**、一个可见代表都不剩。
     */
    marked?: boolean
  }>
}

/**
 * 判定「nc（不能从生成元 + 例句语境推断出具体指代）」的含义。
 *
 * v1.1 关键改动（针对「实际有很多 nc 但模型几乎不标」）：
 * - 把用户给的定义原文完整放进 prompt，并明确「默认要标」的倾向；
 * - 强制**逐条先构造 2 句真实考研风格例句**，再判断「陌生人只看生成元+这两句」能否推出该含义；
 * - 给正例（detach 三句 = 非 nc）与**反例**（推不出的 = nc）各一组，纠正单向偏置；
 * - 去掉「宁少勿滥」这类压制性表述，改为「拿不准就标并写明卡在哪一步」；
 * - 要求输出逐条判断 + 理由，便于用户核对，也让模型必须走完推理。
 */
export function buildNcSystemPrompt(): string {
  return [
    promptSlot('nc', 'role').replace('v1.2-nc', PROMPT_VERSION_NC),
    '任务：给定单词 w、它的「生成元（本义/核心义）」以及引申图文字，判断候选中文含义 c 中哪些是 **nc**。',
    '',
    '【用户对 nc 的原始定义（必须严格照此执行）】',
    promptSlot('nc', 'definition') || NC_DEFINITION_TEXT,
    '',
    '换言之：读者只拿着「生成元」这个含义基点，去读**大多数情形下的真实阅读理解例句（尤其考研）**，',
    '如果**看例句本身也推不出**这个具体含义/指代 → 该 c 是 nc；',
    '如果例句里的语境线索（搭配、介词、作用对象、修饰对象、上下文）足以把生成元收窄到这个具体含义 → 非 nc。',
    '',
    '【判定流程（必须对每个候选 c 逐条执行，不许跳步）】',
    '第 1 步：为这个 c **写出 2 句真实考研风格例句**（短句即可，含典型搭配/介词/宾语）。',
    '第 2 步：假设读者只知道「生成元」，看这 2 句里的语境线索，问：能否把生成元收窄到 c？',
    '        - 能：写出「是靠哪个语境线索收窄的」→ 判非 nc。',
    '        - 不能：写出「卡在哪一步（缺什么信息才推得出）」→ 判 nc。',
    '第 3 步：给 c 的判定写一句 reason（中文，<=40 字）。',
    '',
    '【正例：可以推断出来 → 非 nc（用户提供的 detach 三句）】',
    '生成元：分开。',
    '- detach a coupon from the magazine → 物理分开（撕下）：由「coupon」「from the magazine」可定位为把纸片撕下 → 非 nc',
    '- be detached from the world → 抽象分开（超然）：由「from the world」「be detached」可定位为精神上脱离 → 非 nc',
    '- detach a unit to the front → 定向分开（派遣）：由「a unit」「to the front」可定位为把人/单位派出去 → 非 nc',
    '',
    '【反例：推不出来 → 就是 nc（示范「该标」长什么样）】',
    '生成元：跑（快速移动）。',
    '- 含义「经营（run a company）」：由「run」+「a company」可推「让公司跑起来=经营」→ 非 nc',
    '- 含义「（丝袜）抽丝」：例句 a run in her stocking —— 只凭「跑」+「stocking」无法推出「抽丝」这个具体故障义，',
    '  必须预先知道该含义才认得出 → 标 nc',
    '- 含义「（选举中）竞选」：run for president —— 由「for president」可推「为职位而跑=竞选」→ 非 nc',
    '说明：同一生成元下，能靠语境收窄的不标，收窄不了的才标；**不要因为「意思差得远」就标，也不要因为「据说常见」就一律不标**。',
    '',
    '【偏置（很重要，针对实测漏标）】',
    promptSlot('nc', 'biasRule'),
    '',
    '【输出】只输出严格 JSON（不要 Markdown/代码块/解释）：',
    '{"items":[{"index":number,"nc":boolean,"reason":"string","exampleSentence":"string"}]}',
    '- 每个候选 c 都必须出现且只出现一次；index 取自输入，不得编造、不得遗漏；',
    '- exampleSentence：第 1 步构造的例句（可两句合写，<=80 字）；',
    '- reason：判定理由（<=40 字，nc 时写卡点，非 nc 时写收窄线索）。',
  ].join('\n')
}

export function buildNcUserPrompt(source: NcPromptSource): string {
  return [
    `word = ${source.word}`,
    '以下「生成元」来自用户已有的引申图数据，**必须原样使用**，不要自行改写、替换或另造核心义：',
    `生成元（本义/核心义）= ${source.rootLabel}`,
    ...(source.rootFirstParagraph ? [`生成元原文 = ${source.rootFirstParagraph}`] : []),
    ...(source.rootText
      ? [
          '',
          '（可选参考）用户引申图里的推导段落与逻辑总结（**仅供理解词义结构，不得当作「读者能从例句推断」的证据**）：',
          source.rootText,
        ]
      : [
          '',
          '（本次**不提供**引申图的推导段落/逻辑总结。请只按「生成元 + 真实例句语境」判断，不要假设作者已写过推导。）',
        ]),
    '',
    '候选含义 c（index 是原始序号，必须原样使用；请对每一条按判定流程逐条判断）：',
    JSON.stringify(source.meanings.map((meaning) => ({ index: meaning.index, cn: meaning.cn, ...(meaning.pos ? { pos: meaning.pos } : {}) }))),
    '',
    '输出 {"items":[{"index":...,"nc":true/false,"reason":"...","exampleSentence":"..."}]}，覆盖上面全部候选 index。',
  ].join('\n')
}

// ============ 0.3.61：w→生成元 映射助记 / 不常考含义标记 ============

export const PROMPT_VERSION_ROOT_MNEMONIC = 'v1.0-root-mnemonic'

export interface RootMnemonicPromptSource {
  word: string
  rootLabel: string
  /** 右页生成元文字第一段（可为空） */
  firstParagraph?: string
}

/** 生成「单词 w → 生成元」的映射助记（1–3 条中文） */
export function buildRootMnemonicSystemPrompt(): string {
  return [
    `你是英语词汇记忆助手（prompt ${PROMPT_VERSION_ROOT_MNEMONIC}）。`,
    '用户会给一个单词 w、它的「生成元」（最共性核心义/本义），以及生成元说明的第一段。',
    '请生成 1–3 条中文助记，帮助用户把「单词 w」与「生成元」建立牢固映射。',
    '',
    '【要求】',
    '1) 每条助记 10–60 字，中文；可结合词根词缀、谐音、联想、画面、词源（仅在有把握时），但必须指向该生成元，不要编造无关故事。',
    '2) 不要写成字典解释/例句翻译；不要重复生成元定义；优先“怎么记住 w=生成元”的钩子。',
    '3) 宁少勿滥：1–2 条足够；不要为凑数写重复内容。',
    '4) 只输出严格 JSON（不要 Markdown/代码块/解释）：{"mnemonics":[{"text":"string"}]}；数组长度 1–3。',
    '',
    '示例（仅示意格式）：',
    '{"mnemonics":[{"text":"marginal：margin（边缘）+ al，记成“在边缘的”"},{"text":"把 marginal 想成“页边 margin 写的批注”——边缘的、次要的"}]}',
  ].join('\n')
}

export function buildRootMnemonicUserPrompt(source: RootMnemonicPromptSource): string {
  return [
    `word = ${source.word}`,
    `生成元 = ${source.rootLabel}`,
    ...(source.firstParagraph ? [`生成元说明第一段 = ${source.firstParagraph}`] : []),
    '请输出 {"mnemonics":[{"text":"..."}]}（1–3 条中文映射助记）。',
  ].join('\n')
}

export const PROMPT_VERSION_RARE_MEANINGS = 'v1.0-rare-meanings'
export const PROMPT_VERSION_RARE_MEANINGS_CORE = 'v1.1-rare-meanings-core'

export interface RareMeaningsPromptSource {
  word: string
  /** 可选：调用方用于把批量结果映射回词（prompt 不使用） */
  wordId?: string
  meanings: Array<{
    index: number
    cn: string
    pos?: string
    /**
     * 2026-12-12：该义项**当前已被标记为不常考**（历史导入/手工/AI 均可能）。
     * 必须告诉模型：否则它去冗余选代表时，可能选中一个已被隐藏的义项，
     * 导致该等价组最终全被标记、一个可见代表都不剩。
     */
    marked?: boolean
  }>
  /** task-208：全部本义（开关开启时传入，供模型同时标不常考本义） */
  coreSenses?: Array<{ index: number; label: string; note?: string; origin?: string }>
}

/** 标记「考研基本不考/不正式/不常用」的含义；没把握就不标 */
export function buildRareMeaningsSystemPrompt(includeCoreSenses = false): string {
  if (includeCoreSenses) {
    return [
      promptSlot('rareMeaningsCore', 'role').replace('v1.1-rare-meanings-core', PROMPT_VERSION_RARE_MEANINGS_CORE),
      '',
      '【判定原则（两者相同）】',
      promptSlot('rareMeaningsCore', 'principle'),
      '4) 只输出严格 JSON（不要 Markdown/代码块/解释）：',
      '{"rareMeaningIndexes":[number],"rareCoreSenseIndexes":[number]}；index 必须来自输入，不得编造；没有就输出空数组。',
    ].join('\n')
  }
  return [
    promptSlot('rareMeanings', 'role').replace('v1.0-rare-meanings', PROMPT_VERSION_RARE_MEANINGS),
    '',
    '【判定原则】',
    promptSlot('rareMeanings', 'principle'),
    '4) 只输出严格 JSON（不要 Markdown/代码块/解释）：{"rareMeaningIndexes":[number]}；index 必须来自输入 c，不得编造；没有则输出 {"rareMeaningIndexes":[]}。',
  ].join('\n')
}

export function buildRareMeaningsUserPrompt(source: RareMeaningsPromptSource, includeCoreSenses = false): string {
  const parts = [
    `word = ${source.word}`,
    'meanings（全部 c；index 从 1 起）：',
    JSON.stringify(
      source.meanings.map((meaning) => ({
        index: meaning.index,
        cn: meaning.cn,
        ...(meaning.pos ? { pos: meaning.pos } : {}),
        ...(meaning.marked ? { marked: true } : {}),
      })),
    ),
  ]
  /*
   * 2026-12-12 用户指出的关键风险：
   * 若模型不知道哪些义项已被标记，它去冗余时会「选中一个代表保留」，
   * 而那个代表可能恰好是已标记（已被隐藏）的 —— 写回取并集后整组全灭。
   * 因此显式说明 marked 的含义与要求。
   */
  if (source.meanings.some((m) => m.marked)) {
    parts.push(
      '说明：含义中带 "marked":true 的表示**当前已被标为不常考（已隐藏）**。',
      '要求：',
      'a) 若某个语义组内已有 marked 的义项，**必须把该组一个未 marked 的义项留作可见代表**（不要只保留 marked 的）；',
      'b) 若整组都只是低频/生僻义，仍可全部 marked；',
      'c) 最终必须保证：每个语义组至少有一个**未 marked** 的代表（除非整组都是低频义）。',
    )
  }
  if (includeCoreSenses) {
    parts.push(
      'coreSenses（全部本义；index 从 1 起）：',
      JSON.stringify(
        (source.coreSenses ?? []).map((sense) => ({
          index: sense.index,
          label: sense.label,
          ...(sense.note ? { note: sense.note } : {}),
          ...(sense.origin ? { origin: sense.origin } : {}),
        })),
      ),
      '请输出 {"rareMeaningIndexes":[number],"rareCoreSenseIndexes":[number]}；没有不常考含义/本义就对应空数组，不要为标而标。',
    )
  } else {
    parts.push('请输出 {"rareMeaningIndexes":[number]}；没有不常考含义就输出空数组，不要为标而标。')
  }
  return parts.join('\n')
}

// ============ 0.3.65：本义助记（w → 该本义） ============

export const PROMPT_VERSION_SENSE_MNEMONIC = 'v1.1-core-sense-mnemonic'

export interface SenseMnemonicPromptSource {
  word: string
  /** 当前本义 label（2–6 字） */
  label: string
  /** 本义说明（coreSenses.note，可选） */
  gloss?: string
  /** 词源/来源（可选） */
  origin?: string
  /** 全部实际含义 c（帮助对齐与理解） */
  meanings: Array<{ index: number; cn: string; pos?: string }>
}

export const PROMPT_VERSION_MEANING_MNEMONIC = 'v1.0-meaning-mnemonic'

/** 2026-12-13：含义级 AI 助记（谐音/联想奇技淫巧，禁止词源） */
export interface MeaningMnemonicPromptSource {
  word: string
  /** 该条实际含义的中文（如「剪、修剪」） */
  meaningCn: string
  /** 词性（可选） */
  pos?: string
  /** 该词其余含义（帮助模型区分这是哪一条，避免串义） */
  otherMeanings?: string[]
}

/**
 * 2026-12-13 用户明确要求：
 * 「主要方法是谐音等奇技淫巧法，需要确保助记本身的确容易由单词联想到助记中的那个点，
 *   然后进一步借由助记联想到/联系到含义。不要用拉丁/希腊、词源助记。」
 *
 * 因此提示词把「两段联想链」写成硬约束，并显式给出反例，避免模型退回词源式解释。
 */
export function buildMeaningMnemonicSystemPrompt(): string {
  /*
   * 2026-12-13 用户要求：提示词关键片段可在「我的 → 设置」里改。
   * 因此 role/principle 两段改为从 prompt-slot 读取（用户改过就用用户的），
   * 再拼上固定的版本标记与输出格式约束。
   */
  return [
    promptSlot('meaningMnemonic', 'role').replace('v1.0-meaning-mnemonic', PROMPT_VERSION_MEANING_MNEMONIC),
    '',
    promptSlot('meaningMnemonic', 'principle'),
  ].join('\n')
}

export function buildMeaningMnemonicUserPrompt(source: MeaningMnemonicPromptSource): string {
  const parts = [
    `word = ${source.word}`,
    `目标含义 = ${source.meaningCn}${source.pos ? `（${source.pos}）` : ''}`,
  ]
  if (source.otherMeanings && source.otherMeanings.length > 0) {
    parts.push(`该词的其它含义（仅供区分，不要为它们生成助记）：${JSON.stringify(source.otherMeanings.slice(0, 8))}`)
  }
  parts.push('请只针对「目标含义」生成助记，输出 {"mnemonic":"..."}。')
  return parts.join('\n')
}

export function buildSenseMnemonicSystemPrompt(): string {
  return [
    `你是英语词汇记忆教练（prompt ${PROMPT_VERSION_SENSE_MNEMONIC}）。`,
    '给定一个单词 w、它的一个「本义/核心义」（label，可能带说明/词源），以及该词的全部实际含义 c，',
    '请为「单词 w → 该本义」生成 1 条简短、可长期记忆的中文助记。',
    '',
    '【方法优先级（v1.1 去拉丁化）】优先用：拆词（熟悉的英文词/字母组合）、谐音、中文意象/画面、生活场景、词组/近义对比、口诀；',
    '**默认不要用拉丁/希腊/古法语等外语词源**，也不要让学习者额外记外语词源才能记住；',
    '只有词源本身是常见锚点时才可一句话带过，不能作为主要方法；词源不可靠不要编造。',
    '必须帮助把 w 与这个本义绑定，不要只是翻译或抄释义；1–2 句、尽量 ≤80 字；可含英文拆解。',
    '',
    '只输出严格 JSON（不要 Markdown/代码块/解释）：{"mnemonic":"string"}',
  ].join('\n')
}

export function buildSenseMnemonicUserPrompt(source: SenseMnemonicPromptSource): string {
  return [
    `word = ${source.word}`,
    `本义 label = ${source.label}`,
    ...(source.gloss ? [`本义说明 = ${source.gloss}`] : []),
    ...(source.origin ? [`词源/来源 = ${source.origin}`] : []),
    '全部实际含义 c（index/cn/pos）：',
    JSON.stringify(source.meanings.map((meaning) => ({ index: meaning.index, cn: meaning.cn, ...(meaning.pos ? { pos: meaning.pos } : {}) }))),
    '请输出 {"mnemonic":"..."}：为「单词 → 该本义」生成 1 条简短中文助记（1–2 句，可用拆分/谐音/联想）。',
  ].join('\n')
}

// ============ 0.3.72：本义例句 / 词组 ============

export const PROMPT_VERSION_CORE_SENSE_EXAMPLES = 'v1.0-core-sense-examples'
export const PROMPT_VERSION_CORE_SENSE_PHRASES = 'v1.0-core-sense-phrases'

export interface CoreSenseExamplesPromptSource {
  word: string
  label: string
  coreSenseIndex?: number
  gloss?: string
  origin?: string
  /** 映射到该本义的 c（meaningIndex/cn/pos） */
  mappedMeanings: Array<{ meaningIndex: number; cn: string; pos?: string }>
  /** 代表 c（可带现有例句参考） */
  representative?: { meaningIndex: number; cn: string; examples?: Array<{ en: string; cn: string }> }
  /** 生成条数 1–3 */
  count: number
}

export function buildCoreSenseExamplesSystemPrompt(): string {
  return [
    `你是考研英语例句编辑（prompt ${PROMPT_VERSION_CORE_SENSE_EXAMPLES}）。`,
    '给定单词 w、它的一个本义 label（可带说明/词源）、映射到该本义的实际含义 c，以及代表 c，',
    '请生成指定数量的英文例句（en）和自然中文翻译（cn），要求：',
    '1) 例句必须体现「本义」而不是随便造句；语气/难度贴近考研阅读；',
    '2) 句中必须包含目标单词 w（可用其屈折形式），每句长度适中；',
    '3) 不重复、不抄代表 c 已有例句（可参考但不要照抄）；',
    '4) 严格 JSON（不要 Markdown/代码块）：{"examples":[{"en":"...","cn":"..."}]}，条数=count。',
  ].join('\n')
}

export function buildCoreSenseExamplesUserPrompt(source: CoreSenseExamplesPromptSource): string {
  return [
    `word = ${source.word}`,
    `本义 label = ${source.label}`,
    ...(source.gloss ? [`本义说明 = ${source.gloss}`] : []),
    ...(source.origin ? [`词源/来源 = ${source.origin}`] : []),
    `映射 c = ${JSON.stringify(source.mappedMeanings)}`,
    ...(source.representative
      ? [
          `代表 c = ${JSON.stringify({
            meaningIndex: source.representative.meaningIndex,
            cn: source.representative.cn,
            ...(source.representative.examples?.length ? { existingExamples: source.representative.examples } : {}),
          })}`,
        ]
      : []),
    `count = ${source.count}`,
    `请输出 {"examples":[{"en":"...","cn":"..."}]}，共 ${source.count} 条。`,
  ].join('\n')
}

export interface CoreSensePhrasesPromptSource {
  word: string
  label: string
  coreSenseIndex?: number
  gloss?: string
  origin?: string
  mappedMeanings: Array<{ meaningIndex: number; cn: string; pos?: string }>
  representative?: { meaningIndex: number; cn: string; phrases?: Array<{ en: string; cn: string }> }
  count: number
}

export function buildCoreSensePhrasesSystemPrompt(): string {
  return [
    `你是考研英语词组编辑（prompt ${PROMPT_VERSION_CORE_SENSE_PHRASES}）。`,
    '给定单词 w、它的一个本义 label（可带说明/词源）、映射到该本义的实际含义 c，以及代表 c，',
    '请生成指定数量的英文词组/搭配（en）和中文（cn），要求：',
    '1) 词组自然、体现该本义用法，且包含目标单词 w（可屈折）；',
    '2) 不重复、不抄代表 c 已有词组（可参考）；',
    '3) 严格 JSON（不要 Markdown/代码块）：{"phrases":[{"en":"...","cn":"..."}]}，条数=count。',
  ].join('\n')
}

export function buildCoreSensePhrasesUserPrompt(source: CoreSensePhrasesPromptSource): string {
  return [
    `word = ${source.word}`,
    `本义 label = ${source.label}`,
    ...(source.gloss ? [`本义说明 = ${source.gloss}`] : []),
    ...(source.origin ? [`词源/来源 = ${source.origin}`] : []),
    `映射 c = ${JSON.stringify(source.mappedMeanings)}`,
    ...(source.representative
      ? [
          `代表 c = ${JSON.stringify({
            meaningIndex: source.representative.meaningIndex,
            cn: source.representative.cn,
            ...(source.representative.phrases?.length ? { existingPhrases: source.representative.phrases } : {}),
          })}`,
        ]
      : []),
    `count = ${source.count}`,
    `请输出 {"phrases":[{"en":"...","cn":"..."}]}，共 ${source.count} 条。`,
  ].join('\n')
}

// ============ 0.3.73：本义串联助记 ============

export const PROMPT_VERSION_CORE_SENSE_OVERVIEW = 'v1.1-core-sense-overview'

export interface CoreSenseOverviewPromptSource {
  word: string
  /** 全部本义（label 必填；note/origin 可选） */
  coreSenses: Array<{ index: number; label: string; note?: string; origin?: string }>
  /** 各本义映射到的实际含义摘要（帮助说明记忆逻辑） */
  mappedMeanings: Array<{ coreSenseIndex: number; meaningIndex: number; cn: string; pos?: string }>
}

export function buildCoreSenseOverviewSystemPrompt(): string {
  return [
    `你是考研词汇记忆教练（prompt ${PROMPT_VERSION_CORE_SENSE_OVERVIEW}）。`,
    '给定单词 w、它的全部本义集合 coreSenses（label/note/origin）以及映射到各本义的实际含义 c，',
    '请写一段 **60–160 字中文**，把该词的所有本义串成一个有逻辑的记忆整体：',
    '1) 必须覆盖每一个本义（不能漏本义）；',
    '2) 讲清本义之间的引申/派生/隐喻关系与记忆抓手；**优先拆词/谐音/中文意象/场景/词组对比**；',
    '3) **默认不要用拉丁/希腊/古法语词源**，不要要求学习者额外背外语词源；词源只在是常见锚点时一句带过；',
    '4) 不要逐条翻译释义、不要编造词源；语言简洁、可直接复习。',
    '只输出严格 JSON（不要 Markdown/代码块）：{"text":"..."}',
  ].join('\n')
}

export function buildCoreSenseOverviewUserPrompt(source: CoreSenseOverviewPromptSource): string {
  return [
    `word = ${source.word}`,
    'coreSenses（全部本义）：',
    JSON.stringify(
      source.coreSenses.map((sense) => ({
        index: sense.index,
        label: sense.label,
        ...(sense.note ? { note: sense.note } : {}),
        ...(sense.origin ? { origin: sense.origin } : {}),
      })),
    ),
    'mapped meanings（本义→实际含义）：',
    JSON.stringify(source.mappedMeanings),
    '请输出 {"text":"60–160 字中文串联助记"}：覆盖全部本义，讲清记忆逻辑。',
  ].join('\n')
}
