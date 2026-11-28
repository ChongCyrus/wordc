## 0. 交付流程（最高优先级，强制）

每次改动必须按顺序走完三段，缺一段不算完成：

1. **实现**
   - 小步 commit，写清改了什么、影响哪条链路
   - 不夹带无关重构

2. **针对性、相关性审计（到无误为止）**
   - 只审与本次改动相关的链路，不做无边界的全量审查
   - 源码级：逐行核对调用点、参数、超时、事务边界、错误分支、并发/竞态
   - 列「必然失败点」清单（例如：API 用法不允许、路径不存在、异步竞态、超时过短、缓存未刷新）
   - 短测为主：跑相关单测 + 关键路径的定向测试，不跑全量
   - 审计发现问题必须先修完，再进入第 3 段

3. **真机验证**
   - 用 QA 包（`com.wordc.app.qa`）清空重装验证首启/目标路径
   - 记录可量化指标（耗时、行数、counts、截图/DOM 断言）
   - 通过后才允许动日用包

禁止：跳过审计直接打包试错；同一症状连续两次仍失败必须停下来做系统性审计。

# 背单词 APP 项目工作流约定（经验教训）

本文件由 0.15 → 0.16 数据安全攻坚总结，供后续 Agent/自动化复用。

## 1. 数据安全第一原则

- **唯一事实源**：Android APK 内 SQLite；IndexedDB 只是 cache（Web/PWA 除外）。
- 任何“以 IDB 为判据改/删 SQLite”的路径都是高风险，必须显式校验、失败回滚。
- 不允许为了测试通过放宽 readonly / cache fail-closed / 单源门禁。
- 日用包（com.wordc.app）是用户真实数据，**未经完整备份不得清空/导入/回滚**。
- 所有破坏性操作先在 QA 包（com.wordc.app.qa）演练。

## 2. 数据类改动验收门禁

发布/升级前必须全部通过：

1. `tsc --noEmit` 0
2. `tests/data` 全量 0 failed
3. `tests/ui` 全量 0 failed
4. 真机：
   - 替换导入后 states/plans/reviewLogs 与备份精确一致
   - 清空 → 从自动备份恢复 → logs 恢复
   - >20MB 完整备份可导出
   - 首词前进、乐观翻页、save gate、重启无迁移遮罩
5. 0.15→0.16 迁移演练（先 QA，再日用）

## 3. 导入/恢复语义（踩过的坑）

- `merge` 不导入 reviewLogs；用户以为“恢复=完整恢复”会丢历史 → 恢复默认 `replace`。
- `replace` 必须：
  - 按 deck 差集删 stale states
  - plans 先 clear 再写今日
  - reviewLogs 先 clear 再写
  - counts 校验 states/plans/logs 精确；settings 允许设备本地多
- staging 导入前必须 reset `migration_state.legacy-idb`，否则 migrate 直接 skipped。
- migrate 的 `force` 只能内部使用（unsafe + 已 reset），不得作为公开绕过门禁。
- 导入失败必须回滚 SQLite 快照 + content 写源 + cache，不能留三源分叉。

## 4. 备份/恢复

- 空库不得写自动备份（会覆盖/挤掉有效备份）。
- 自动备份恢复必须选“有 states 的有效备份”，不能只看最新。
- restore 成功后必须：
  - 重建 IDB cache（force，以 SQLite 为准）
  - persist learningWriteSource('sqlite')
  - 刷新页面/重启验证
- 原生备份必须 tmp + fsync + rename + 回读校验；禁止直接覆盖截断写。

## 5. 调试方法论（本轮最重要教训）

**不要连续“打一个包试一次”。**

当同一症状连续 3 个版本不消失：

1. 停止盲改。
2. 派**定向审计**：只查一条链，静态还原调用链 + 运行时探针。
3. 要求审计给出：
   - 唯一根因
   - 为什么历次修复无效
   - 最小 diff 级修复
   - 可复现单测
4. 修复后先跑相关单测，再打一个包真机验证。

本轮根因：`cache-rebuild` 的 force 分支被 `conflict = undefined` 弄成不可达，导致 246–255 全部无效；定向审计一次命中。


## 5.1 构建前审计门禁（强制）

**同一症状连续 2 次未消失，禁止继续构建试错。**

构建前必须满足：

1. 对受影响子系统做**系统性审计**，不是单链：
   - 写源状态机（idb/sqlite/readonly/恢复中）全部状态与迁移
   - restore / cache rebuild / epoch / reload / 启动 / 导入 / 清空 / 升级
   - UI cache 与事实源一致性
   - 失败回滚
2. 产出状态迁移表 + 路径覆盖矩阵；每条路径有测试或明确理由。
3. 审计确认不存在：
   - 条件互斥导致的不可达分支
   - 静默 catch 吞错
   - 状态被后续流程覆盖
4. tsc 本地绿；tests/data + tests/ui 全量优先在 GitHub CI 跑绿（本地只跑针对性文件，避免手机 OOM/慢）。
5. 有回滚包/备份。
6. 构建只用于验证，不用于调试。

违反该门禁的构建视为无效构建，必须回退到审计。

## 5.2 决策记录（新决策替换旧决策）

- **测试分层（2026-11-25 起）**：本地只跑 tsc + 针对性短测；全量 tests/data/tests/ui 推到 GitHub Actions `data-tests.yml`（mode=all）跑，不再默认在手机上跑全量。
- **状态机单一所有权**：学习写源恢复只允许一个入口 `requestSourceRecovery()`；禁止多个 effect/按钮各自决策；`diagnose*` 只诊断不改状态。
- **reload 一次性**：页面重载必须“进入快照 vs 当前”比较 + sessionStorage 标记；仅目标状态非 readonly 时刷新。
- **meta=内存 不变量**：`persistLearningWriteSource` 是唯一写源入口；readonly 也必须持久化；禁止裸改内存变量。
- **先审计后构建**：连续 2 次同症状不消失 → 停止构建；系统性审计（状态迁移表+覆盖矩阵+测试）后再一次性修。
- **恢复/缓存顺序**：restore 先 epoch+dirty，再 rebuild，成功后显式 dirty:false；禁止重建后再标脏。
- **CI 优先**：能用 CI 的全量验证不要放在手机；手机只做真机行为和升级验证。

## 6. Agent 团队协作

- 任务必须写清：写作用域、验收标准、禁止事项（不碰日用/不发布）。
- 并发写同一文件前先拆分或串行；写完立即小 commit，避免大 WIP 阻塞 tsc/打包。
- 审计 agent 默认只读；修复 agent 才允许改 src。
- 每个 agent 完成必须回：commit、测试数字、剩余风险。
- 额度紧张时：先落盘草稿，再完善；禁止为了完备拖时间。

## 7. 发布纪律

- 不通过全量回归 + 真机数据终验，不 tag、不发布、不升级日用。
- 发布前保留：
  - 日用完整备份（含 counts/checksum）
  - 上一稳定版 APK
  - 可回退路径
- 对外只说已验证事实；不得宣称“绝对不丢数据”。

## 7.1 GitHub 网络与发布（手机环境）

- github.com 的 443/TLS 会间歇/整体被阻断；`github-fix.sh` 的 hosts 方案只对“DNS 给错 IP”有效，SNI 被阻断时无效。
- **api.github.com 也可能被解析到阻断 IP**（如 `20.205.243.168`），表现为 API 推送传到一半 `SocketError/other side closed`。
- 可用 IP 不是固定的：先用 GitHub meta（`https://api.github.com/meta`）拿网段，再逐个探测；本次可用的是 `140.82.112.5/6`、`140.82.113.5/6`、`140.82.114.5/6`、`140.82.116.5/6`。
- 探测方法：
  - `curl --resolve api.github.com:443:<ip> https://api.github.com/rate_limit`
  - 200 且能稳定传输才可用；301/000 不要用。
- 写入 hosts（hosts 可能被 App/网络重置，发布前先验证）：
  - `140.82.112.5 api.github.com`
- 推送通道优先级：
  1. 正常 `git push`（github.com 通时）
  2. API 增量推送：`tools/github/push-incremental.mjs --repo owner/name --since <tag> --branch main`
  3. API 全量：`tools/github/push-via-api.mjs`（仅小树/必要时）
  4. 大文件/Release 资产走 `api.github.com` 上传
- 发布前必须验证：`getent hosts api.github.com` + `curl api.github.com/rate_limit` 200，再启动长任务。
- 长 API 推送失败不要整段重来：先查远端 ref 是否已更新；push-incremental 可重入。
- 不要在公开仓库/代理处泄露 token；token 只从 `.secrets/github-token` 读入环境变量。

### 7.1.1 公开仓范围：以 sanitize 脚本默认设计为准（强制）

- 修改公开仓「包含/排除哪些目录」前，**先读 `tools/sanitize-public.mjs` 的既有白名单与 `REPLACEMENTS`**，不要凭印象增删。
- 该脚本默认已包含 `tools/apk/`（WebView 壳源码），并通过替换规则做品牌中立化：
  `WordC → WordC`、`com.wordc.app → com.wordc.app`、`商业词表 → 商业词表` 等。
- 因此「公开仓含 APK 壳源码」是**既定设计**，不是泄密；真正要排除的是签名密钥、`toolchain/`、构建产物、seed 内容库、商业词表。
- 手工剔除脚本默认包含的内容属于**偏离设计**，必须先确认理由并记录，否则视为回归。
- 内容授权边界（不可变）：商业词表词表版权归MaiMemo/出版方，**禁止分发**；大纲词表 CC BY-NC-SA 4.0 可分发。

### 7.1.2 发布 Release 前必须按 id 校验目标（强制）

- 更新某个 Release 说明前，**先按 `tag` 精确查询并打印 `id`/`tag_name`**，禁止复用上一次请求里的 id。
- 例：`GET /repos/{owner}/{repo}/releases/tags/{tag}` → 取 `id` → 再 `PATCH /releases/{id}`。
- 一次误改他人 Release 属于对外可见事故：必须立即用原文恢复，并核对三个字段（首行说明、assets、tag）。
- 更新后回读校验：说明首行、资产名与体积、`tag_name` 均符合预期才算完成。

## 7.2 云端弹性执行方案（待配置，用户后续安排）

用户决策（2026-11-26）：>3 秒的任务尽量上云，Agent 只做调度；优先按量/弹性，不先买固定 ECS。

推荐顺序：
1. **GitHub Actions**：仓库 CI/构建/测试首选；公开仓库免费，私有仓库有免费分钟数；REST API 可 dispatch、查 run、下载 artifact/log。
2. **函数计算 FC**：<15 分钟、无 Docker 的小任务；按 CU/调用/秒计费；HTTP/异步触发 + SDK/OpenAPI；日志走 SLS；冷启动数秒。
3. **弹性容器实例 ECI**：Docker/长任务、按秒计费；OpenAPI 创建容器组、查状态、日志；产物走 OSS；无闲置成本。
4. **ECS 按量 + 节省停机/抢占式**：只有需要常驻 Linux/交互式环境时才用；停机只收云盘；OpenAPI + SSH/RunCommand。
5. **无影**：仅在需要图形桌面时考虑；不适合无头构建机。

调度形态：
- 本地 Agent 提交 job（命令/镜像/文件）→ FC/ECI/ECS → 状态/日志轮询 → 产物回传 OSS。
- 优先一次性容器任务，避免长期养机。
- 所有云端凭证用 RAM 最小权限 + 环境变量/密钥文件，不进仓库。

## 8. 常用路径

- 0.16 worktree：`.agents/worktrees/next-0.16`
- QA 包：`com.wordc.app.qa`
- 日用包：`com.wordc.app`
- 产出 APK：`下载/`
- 数据审计报告：`docs/reports/audit-0.16-*.md`
