/**
 * AI 提示词「可编辑片段」注册表（2026-12-04）
 *
 * 设计目标：让用户能改 prompt 里最常调的部分，又不会改坏结构化输出约定。
 *
 * 为什么不是「整段可编辑」：
 *   每个 system prompt 里都夹着 JSON schema 描述、编号规则、字段名约定。
 *   这些一旦被改坏，模型输出会解析失败，用户只会看到报错而不知道该改回什么。
 *   所以只把「语义要求」抽成具名片段（如语气、长度上限、禁用项、示例条数），
 *   结构约定仍由代码固定拼接。
 *
 * 存储：`ai.promptOverrides`（SettingsMap 里的 JSON 字符串，默认 '{}'）
 *   { "<sceneKey>.<slotKey>": "用户改写的文本" }
 * 未覆盖的槽位一律使用代码里的默认文案，因此清空该键 = 全部恢复默认。
 */

/** 槽位定义：一段可编辑文本 */
export interface PromptSlotSpec {
  /** 槽位 key（同一 scene 内唯一） */
  key: string
  /** 设置页展示名 */
  label: string
  /** 一句话说明这个片段影响什么 */
  hint: string
  /** 默认文本（代码里的原值） */
  defaultValue: string
  /** 是否需要多行编辑（较长片段） */
  multiline?: boolean
  /** 最大长度（字符），防止用户贴入超长内容炸上下文 */
  maxLength?: number
}

/** 场景定义：一个 prompt 场景（对应一个 buildXxxSystemPrompt） */
export interface PromptSceneSpec {
  /** 场景 key（稳定，存进 overrides 里） */
  key: string
  /** 设置页展示名 */
  label: string
  /** 说明：这个场景在什么时候被调用 */
  hint: string
  /** prompt 版本号（代码里的 PROMPT_VERSION_XXX） */
  version: string
  /** 该场景可编辑的槽位 */
  slots: PromptSlotSpec[]
}

/**
 * 全部可编辑场景。
 *
 * ⚠️ 这里的 defaultValue 必须与 `prompts.ts` 里实际拼接的字符串**逐字一致**，
 * 否则「默认值」与「实际发送」会分叉。`tests/data/prompt-slots.test.ts` 有断言锁定。
 */
export const PROMPT_SCENES: PromptSceneSpec[] = [
  {
    key: 'basic',
    label: '基础内容生成',
    hint: 'AI 补内容：例句 / 词组 / 助记',
    version: 'v1',
    slots: [
      {
        key: 'role',
        label: '角色设定',
        hint: '告诉模型它是什么角色，影响语气与专业度',
        defaultValue:
          '你是英语学习内容编辑（prompt v1）。给定一批单词/含义，生成【例句/词组/助记】。',
      },
      {
        key: 'exampleRule',
        label: '例句要求',
        hint: '控制例句的自然度、数量与翻译要求',
        defaultValue:
          '例句：英文自然、必须包含目标词原形或其变形，附准确中文翻译；每个目标 1–2 条；',
      },
      {
        key: 'phraseRule',
        label: '词组要求',
        hint: '控制词组是否要贴合指定含义',
        defaultValue:
          '词组：英文短语 + 中文释义；若给定 meaningIndex，词组必须表达该含义；否则给常用义；',
      },
      {
        key: 'mnemonicRule',
        label: '助记要求',
        hint: '控制助记的类型与长度',
        defaultValue: '助记：type ∈ {"root","assoc","story"}，text 简洁（≤60 字中文）；',
      },
      {
        key: 'forbidRule',
        label: '禁止事项',
        hint: '明确不要做的事，如编造生僻义、输出已有内容',
        defaultValue:
          '不得编造生僻义/错误翻译；不得输出已有内容（会提供 existing 计数，尽量换个角度）；',
        multiline: true,
        maxLength: 500,
      },
    ],
  },
  {
    key: 'mnemonic',
    label: '单词→含义 助记',
    hint: '为指定「单词 + 具体含义」生成一条助记',
    version: 'v3.0-mnemonic-c',
    slots: [
      {
        key: 'role',
        label: '角色设定',
        hint: '告诉模型它是什么角色',
        defaultValue:
          '你是英语词汇助记编辑（prompt v3.0-mnemonic-c）。给定一批「单词 + 指定含义 c（含 meaningIndex/词性/中文）」，为每个 c 生成 1 条助记。',
      },
      {
        key: 'goal',
        label: '核心目标',
        hint: '助记到底要帮用户记住什么',
        defaultValue:
          '目标：帮助学习者记住「这个单词 w → 这个具体含义 c」的映射，不是只解释词根。',
      },
      {
        key: 'allowedForms',
        label: '允许的助记形式',
        hint: '列出可用的助记手法',
        defaultValue:
          '允许形式（贴合该词即可，可混合）：①词根/构词拆解 + 一句话桥接到中文含义（如 ad(向)+dress(引导) → 把话引向某人 → 致辞）；②自然谐音/近音；③形象/场景故事（把拼写片段与含义绑定）；④与易混词/同词其它 c 对比；',
        multiline: true,
        maxLength: 800,
      },
      {
        key: 'forbidRule',
        label: '禁止事项',
        hint: '明确不要做的助记写法',
        defaultValue:
          '禁止：只写词源/词根解释而没有「→ 该 c 中文含义」的桥接；只重复中文释义；与目标 c 无关的通用助记；编造词源；',
        multiline: true,
        maxLength: 500,
      },
      {
        key: 'lengthRule',
        label: '长度限制',
        hint: '控制助记长短',
        defaultValue: '长度：1–2 句、≤60 字，中文为主，可含英文词根/单词；每个 target 仅 1 条；',
      },
    ],
  },
  {
    key: 'semantics',
    label: '本义链推演（semantics）',
    hint: '从单词本义推演到各实际含义（核心功能）',
    version: 'v4.0-semantics-grouped',
    slots: [
      {
        key: 'role',
        label: '角色设定',
        hint: '告诉模型它是什么角色',
        defaultValue:
          '你是英语词义结构标注编辑（prompt v4.0-semantics-grouped）。给定一个英文单词及其中文释义列表（含义下标从 1 起），',
      },
      {
        key: 'labelRule',
        label: '本义命名规则',
        hint: '本义 label 必须是什么、禁止什么。改坏会导致本义质量下降',
        defaultValue:
          'label 必须是「含义」：2–6 个汉字，能独立回答「这个词的这一个本义是什么意思」（名词/动词/形容词性短语均可）。禁止包含以下字样：是否、看、检查、源自、源古、来自、出自、词源、词根、希腊、拉丁、英语、法语、德语、→、->、推导、判断、确认、核对；禁止以「的」堆叠，禁止标点/编号/引号。',
        multiline: true,
        maxLength: 800,
      },
      {
        key: 'stepsForbidden',
        label: '引申链禁用词',
        hint: 'steps 里不能出现的元推理词（这些会让步骤变成推理日志）',
        defaultValue:
          '禁止元推理词（通读、义项、定名、归并、其中、综上、判断、可见、分类、统计、归纳、标注、映射、判定、推断、总结、首先、其次、然后、释义、归为、归入、判为、分为、区分、其余、归类、拆分、划为）。',
        multiline: true,
        maxLength: 600,
      },
      {
        key: 'splitRule',
        label: '拆合规则',
        hint: '一个词该有几个本义、什么时候要拆细',
        defaultValue:
          '一个词 1–4 个本义；若某本义覆盖 ≥6 个含义，含义跨词性、具体↔抽象、语义域明显不同、引申路径不同 → 必须拆成 2–4 个更细本义；同一词性、同一语义角色内的近义含义不要拆碎；同义/直接近义的 label 必须合并。',
        multiline: true,
        maxLength: 800,
      },
      {
        key: 'forbidRule',
        label: '禁止事项',
        hint: '其他不允许的输出',
        defaultValue: '无法可靠判断时 confidence=low，并在 gloss 里写明「暂按…归并」；不要编造词源。',
        multiline: true,
        maxLength: 500,
      },
    ],
  },
  {
    key: 'nc',
    label: 'nc（不常考/难以推断）标记',
    hint: '判断哪些含义无法由本义自然推出',
    version: 'v1.2-nc',
    slots: [
      {
        key: 'role',
        label: '角色设定',
        hint: '告诉模型它是什么角色',
        defaultValue: '你是考研英语词义编辑（prompt v1.2-nc）。',
      },
      {
        key: 'definition',
        label: 'nc 的定义',
        hint: '这是nc 判定的根本依据，改动会直接改变标注结果',
        defaultValue:
          '所谓nc，就是把当前单词的引申图数据中文字部分的那个“本义/核心义”代入大多数情形下的真实阅读理解例句（尤其是考研）中后，不能根据相应例句环境推断得到具体含义/指代的未标记不常考（默认）的含义c。',
        multiline: true,
        maxLength: 600,
      },
      {
        key: 'biasRule',
        label: '判定偏置',
        hint: '模型容易漏标时，用这段推动它默认倾向标 nc',
        defaultValue:
          '1) **默认倾向标 nc**：只有当你能明确指出「靠例句里哪个语境线索收窄到 c」时才判非 nc；\n   找不到这样的线索、或必须预先知道 c 才认得出 → 就判 nc，不要因为「这个义看起来常见」而放过。\n2) 判定依据是**能否从生成元与例句推出**，不是「这个义考不考」「常不常见」。常见义若推不出，同样是 nc。\n3) 拿不准时：判 nc，并在 reason 里写清卡点（例如「只凭 running 无法区分跑步/经营/抽丝」）。\n4) 若某 c 明显不是该词的正确含义（词库错误、挂错短语/派生词），也判 nc。\n5) 候选里若只有 1 个含义，也要按上述流程走一遍再判。\n6) **只凭生成元判定**：如果输入里额外给了「引申图推导段落/逻辑」（把 X 导向 Y → 某含义），\n   那只说明作者写得出推导，**不能**当作「读者看例句就能推出来」的证据；\n   判断依据始终是：真实例句里有没有足够的语境线索。不要因为作者写了推导就判非 nc。',
        multiline: true,
        maxLength: 1200,
      },
      {
        key: 'forbidRule',
        label: '禁止事项',
        hint: '明确不要做的判定方式',
        defaultValue:
          '不要因为「意思差得远」就标，也不要因为「据说常见」就一律不标；不得遗漏候选、不得编造 index。',
        multiline: true,
        maxLength: 600,
      },
    ],
  },
  {
    key: 'derivationMap',
    label: '引申图生成',
    hint: '生成「生成元 → 各含义」的映射关系图',
    version: 'v1.5-derivation-map',
    slots: [
      {
        key: 'role',
        label: '角色与任务',
        hint: '告诉模型它是什么角色、要产出什么',
        defaultValue:
          '你是英语词义结构编辑（prompt v1.5-derivation-map）。给定一个单词和它的全部中文含义 c，请根据这些信息归纳一个最能统一解释它们的「生成元」（最共性、最底层的本义/动作/意象），并说明如何按作用对象、使用场景、词性、抽象层级引申出各个实际含义。',
        multiline: true,
        maxLength: 600,
      },
      {
        key: 'coreSentence',
        label: '核心句',
        hint: '一句话说明引申的本质',
        defaultValue:
          '【核心句】本义是一个动作或意象；引申义是它在不同对象、场景、词性、抽象层级上的投影。',
      },
      {
        key: 'meaningFormat',
        label: '含义书写格式（重要）',
        hint: '控制 mermaid/text 里每个含义的呈现格式。注意两层括号不同（Mermaid 语法限制）',
        defaultValue:
          '【含义书写格式（硬性）】每个含义都要带词性前缀，但**两层写法不同**：\n· text 部分（纯 Markdown）：用半角方括号，形如 `- [v.] 分配`、`- [n.] 分派安置`。\n· mermaid 部分（Mermaid mindmap 语法）：**必须**用全角方括号「【】」，形如 `【v.】分配`、`【n.】分派安置`。**严禁**在 mermaid 节点里写半角 `[`/`]`——那是 Mermaid 的节点形状语法，会导致整张图解析失败（SPACELIST 报错）。\n词性取值：取输入里该含义的 pos（v./n./adj./adv. 等）；输入未给词性时按词义合理判断，不得编造与词义矛盾的值。',
        multiline: true,
        maxLength: 1000,
      },
      {
        key: 'sceneHighlight',
        label: '场景词高亮（重要）',
        hint: '控制分组里「场景词」的强调写法。注意：text 支持加粗，mermaid 不支持（只能纯文本）',
        defaultValue:
          '【场景词高亮（硬性）】分组里用于区分的那个**具体场景词**（例如「资源与任务」「位置或地点」「人」「时间」）要做强调，并**前后各加一个空格**隔开，便于一眼看到：\n· text 部分（支持 Markdown）：用加粗包裹场景词，形如 `- 作用对象为 **资源与任务** → [v.] 分配`。只加粗场景词本身，不要加粗「作用对象为」这类连接词，也不要加粗整行。\n· mermaid 部分（不支持 Markdown/HTML，加粗标记会显示成星号）：**不要**在节点文字里写 `**`；改为把场景词单独作为一个子节点分支，把它与含义节点分开，让它在图上独立可见。例如：分组节点「作用对象」下再分出「资源与任务」「位置或地点」两个分支。',
        multiline: true,
        maxLength: 1200,
      },
      {
        key: 'forbidRule',
        label: '禁止事项',
        hint: '明确不要做的写法',
        defaultValue:
          '若发现某个 c 不是该 w 的正确含义（例如词库错误、把短语/派生词的含义挂错），**不要为它硬凑引申**：直接从 text/mermaid 中省略该 c，不要编造；也不必覆盖输入的全部 c。不要编造输入之外的含义/词性；不要输出空图；不确定的词源不要编造，退回意象并注明「（非词根词缀，按词源/意象）」。',
        multiline: true,
        maxLength: 600,
      },
    ],
  },
  {
    key: 'rareMeanings',
    label: 'AI 标记不常考（只标含义）',
    hint: '注释面「AI 标记不常考」：判断哪些中文含义考研基本不考/不正式/不常用',
    version: 'v1.0-rare-meanings',
    slots: [
      {
        key: 'role',
        label: '角色设定',
        hint: '告诉模型它是什么角色、要标什么',
        defaultValue:
          '你是考研英语词义编辑（prompt v1.0-rare-meanings）。给定 word 的全部中文含义 c（index/cn/pos），请标出其中属于「考研基本不考 / 不正式（俚语/口语化过头）/ 不常用（生僻、废弃或仅专业小众）」的含义。',
        multiline: true,
        maxLength: 800,
      },
      {
        key: 'principle',
        label: '判定原则',
        hint: '这段直接决定标得准不准：什么该标、什么不该标',
        defaultValue:
          '1) **没有就不标，不要为标而标**；全部常用/正式/教材常考 → 对应数组输出空。\n2) 只按下述来标记，**一定要自己想好了、想全了再标记（重要），尤其是仔细检查，确保未标记的含义们中不存在语义重复/语义冗余/语义几乎等价/语义几乎可平替的两个含义（例如不要同时存在 “义愤，愤慨，愤愤不平”，不要同时存在“必要，不可缺少”，......，只保留一个即可）！！！**：\n- 标记考研阅读中几乎不会出现的意思。（重点）\n- **标记所给意思中冗余的、含义非常接近/等价（即几乎可以平替）的意思**。（重点）\n\n使得对于应对考研，我只记忆你不标记的那些即可。',
        multiline: true,
        maxLength: 1200,
      },
    ],
  },
  {
    key: 'rareMeaningsCore',
    label: 'AI 标记不常考（含义 + 本义）',
    hint: '同上，但同时判断本义（coreSenses）里哪些也属于不常考范围',
    version: 'v1.1-rare-meanings-core',
    slots: [
      {
        key: 'role',
        label: '角色设定',
        hint: '告诉模型它是什么角色、要标哪两类',
        defaultValue:
          '你是考研英语词义编辑（prompt v1.1-rare-meanings-core）。给定 word 的全部中文含义 c（index/cn/pos）与它的本义集合 coreSenses（index/label/note/origin），请分别标出：①属于「考研基本不考 / 不正式 / 不常用」的**实际含义 c**；②属于同类不常考范围的**本义**。',
        multiline: true,
        maxLength: 900,
      },
      {
        key: 'principle',
        label: '判定原则',
        hint: '含义与本义用同一套原则',
        defaultValue:
          '1) **没有就不标，不要为标而标**；全部常用/正式/教材常考 → 对应数组输出空。\n2) 只按下述来标记，**一定要自己想好了、想全了再标记（重要），尤其是仔细检查，确保未标记的含义们中不存在语义重复/语义冗余/语义几乎等价/语义几乎可平替的两个含义（例如不要同时存在 “义愤，愤慨，愤愤不平”，不要同时存在“必要，不可缺少”，......，只保留一个即可）！！！**：\n- 标记考研阅读中几乎不会出现的意思。（重点）\n- **标记所给意思中冗余的、含义非常接近/等价（即几乎可以平替）的意思**。（重点）\n\n使得对于应对考研，我只记忆你不标记的那些即可。',
        multiline: true,
        maxLength: 1200,
      },
    ],
  },
  {
    key: 'meaningMnemonic',
    label: 'AI 含义助记（谐音/联想）',
    hint: '注释面「AI 含义助记」：为某一条含义生成谐音/联想型助记，禁止词源',
    version: 'v1.0-meaning-mnemonic',
    slots: [
      {
        key: 'role',
        label: '角色与硬性要求',
        hint: '这段决定助记质量：必须构成「单词→锚点→含义」两段联想，缺一不可',
        defaultValue:
          '你是英语单词谐音/联想记忆教练。给定一个英文单词与它的**某一条具体中文含义**，请只针对这条含义生成 1 条中文助记。\n\n【硬性要求：必须构成两段联想链，缺一不可】\n第 1 段：单词（读音或拼写外观）→ 助记里的锚点。必须说清「听到/看到这个词会想到这个锚点」。\n第 2 段：锚点 → 该条中文含义。必须说清「从这个锚点怎么自然推到这条含义」。\n两段都要让读者一看就懂，不需要额外背景知识。',
        multiline: true,
        maxLength: 1000,
      },
      {
        key: 'principle',
        label: '方法与禁止项',
        hint: '可用方法、禁止事项与篇幅要求',
        defaultValue:
          '【可用的方法】谐音、拆成熟悉的英文字母组合、中文谐音梗、画面/场景、荒诞但好记的联想、近义词对比、口诀。\n\n【禁止】\n- 禁止使用拉丁语/希腊语/古法语/古英语等词源或构词法解释；\n- 禁止只把中文释义换个说法（那是翻译，不是助记）；\n- 禁止编造听不懂的专业词源；\n- 如果这条含义确实想不出可靠联想，请返回空字符串（宁可没有，不要硬凑）。\n\n篇幅：1–2 句，尽量 ≤60 字，口语化，能直接背。\n只输出严格 JSON（不要 Markdown/代码块/解释）：{"mnemonic":"string"}',
        multiline: true,
        maxLength: 1000,
      },
    ],
  },
]

/** 按 key 取场景 */
export function findPromptScene(sceneKey: string): PromptSceneSpec | undefined {
  return PROMPT_SCENES.find((scene) => scene.key === sceneKey)
}

/** overrides map 的键：`<sceneKey>.<slotKey>` */
export function slotStorageKey(sceneKey: string, slotKey: string): string {
  return `${sceneKey}.${slotKey}`
}

/**
 * 解析 overrides（容错：非法 JSON / 非对象 → 空对象；只保留字符串值）
 */
export function parsePromptOverrides(raw: string | undefined | null): Record<string, string> {
  if (!raw) return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out: Record<string, string> = {}
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === 'string') out[k] = v
    }
    return out
  } catch {
    return {}
  }
}

/**
 * 取某槽位的生效文本：有覆盖且非空 → 用覆盖；否则用默认。
 * 空字符串视为「未覆盖」，避免用户误清空后 prompt 缺失该段。
 */
export function resolvePromptSlot(
  overrides: Record<string, string>,
  sceneKey: string,
  slot: PromptSlotSpec,
): string {
  const raw = overrides[slotStorageKey(sceneKey, slot.key)]
  if (typeof raw === 'string' && raw.trim().length > 0) {
    const max = slot.maxLength ?? 1000
    return raw.length > max ? raw.slice(0, max) : raw
  }
  return slot.defaultValue
}

/** 某场景当前被覆盖了几个槽位（用于设置页显示「已改 N 项」） */
export function countOverriddenSlots(
  overrides: Record<string, string>,
  scene: PromptSceneSpec,
): number {
  let n = 0
  for (const slot of scene.slots) {
    const raw = overrides[slotStorageKey(scene.key, slot.key)]
    if (typeof raw === 'string' && raw.trim().length > 0 && raw !== slot.defaultValue) n += 1
  }
  return n
}

/** 导出为可读 JSON（用于「导出配置」） */
export function exportPromptOverrides(overrides: Record<string, string>): string {
  const scenes: Record<string, Record<string, string>> = {}
  for (const scene of PROMPT_SCENES) {
    const values: Record<string, string> = {}
    for (const slot of scene.slots) {
      const raw = overrides[slotStorageKey(scene.key, slot.key)]
      if (typeof raw === 'string' && raw.trim().length > 0) values[slot.key] = raw
    }
    if (Object.keys(values).length > 0) scenes[scene.key] = values
  }
  return JSON.stringify(
    {
      format: 'momo-ai-prompt-overrides',
      formatVersion: 1,
      exportedAt: new Date().toISOString(),
      scenes,
    },
    null,
    2,
  )
}

/**
 * 从 JSON 导入 overrides。
 * 只接受已知 scene/slot（未知键忽略），避免脏数据进入 prompt。
 */
export function importPromptOverrides(
  raw: string,
): { ok: true; overrides: Record<string, string>; accepted: number; ignored: number } | { ok: false; error: string } {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { ok: false, error: '不是合法 JSON' }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: '顶层必须是对象' }
  }
  const doc = parsed as { format?: unknown; scenes?: unknown }
  const scenes = doc.scenes
  if (!scenes || typeof scenes !== 'object' || Array.isArray(scenes)) {
    return { ok: false, error: '缺少 scenes 字段' }
  }
  if (doc.format != null && doc.format !== 'momo-ai-prompt-overrides') {
    return { ok: false, error: `不支持的格式：${String(doc.format)}` }
  }
  const overrides: Record<string, string> = {}
  let accepted = 0
  let ignored = 0
  for (const [sceneKey, slotValues] of Object.entries(scenes as Record<string, unknown>)) {
    const scene = findPromptScene(sceneKey)
    if (!scene || !slotValues || typeof slotValues !== 'object' || Array.isArray(slotValues)) {
      ignored += 1
      continue
    }
    for (const [slotKey, value] of Object.entries(slotValues as Record<string, unknown>)) {
      const slot = scene.slots.find((s) => s.key === slotKey)
      if (!slot || typeof value !== 'string') {
        ignored += 1
        continue
      }
      const max = slot.maxLength ?? 1000
      overrides[slotStorageKey(sceneKey, slotKey)] = value.slice(0, max)
      accepted += 1
    }
  }
  return { ok: true, overrides, accepted, ignored }
}

// ============================================================================
// 运行时注入（保持 buildSystemPromptXXX() 无参同步调用不变）
// ============================================================================

/**
 * 模块级 overrides 缓存。
 *
 * 为什么用缓存而不是让 buildSystemPrompt 变成 async：
 *   12 个 build*SystemPrompt 都被同步调用（见 generate.ts:413 等），
 *   改成 async 会波及所有调用点与全部相关测试，收益不成比例。
 *   改为「启动时/设置变更时把 overrides 灌进缓存」，构造时同步读取。
 */
let cachedOverrides: Record<string, string> = {}

/** 设置层在加载/保存后调用，把最新 overrides 灌进缓存 */
export function setPromptOverridesCache(raw: string | undefined | null): void {
  cachedOverrides = parsePromptOverrides(raw)
}

/** 测试用：读当前缓存 */
export function getPromptOverridesCache(): Record<string, string> {
  return cachedOverrides
}

/** 取某场景某槽位的生效文本（供 prompts.ts 拼接） */
export function promptSlot(sceneKey: string, slotKey: string): string {
  const scene = findPromptScene(sceneKey)
  const slot = scene?.slots.find((s) => s.key === slotKey)
  if (!scene || !slot) return ''
  return resolvePromptSlot(cachedOverrides, sceneKey, slot)
}
