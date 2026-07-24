# Fapiao → Expenses 退役准备

状态：**准备中，禁止切换**。Expenses 是 Fapiao 的 2.0 后继实现；在下列决策、演练和验收完成前，Fapiao 继续使用技术键 `fapiaorule`、路由 `/trada/fapiao/`、独立授权、独立 SQLite、独立上传目录、构建、部署、备份和生产 smoke check。

本文和 `scripts/ops/audit-fapiao-expenses-retirement.mjs` 是可删除的临时退役准备物，不是跨 App 共享接口。它们不导入两个 App 的 repository，也不改变生产脚本、授权、路由或数据。

## 边界

- 新功能只在 Expenses 演进，Fapiao 进入功能冻结；安全、数据完整性和阻断性缺陷仍可修复。
- Seal 和 Expenses 使用不同飞书 App、权限范围与业务流程。**飞书原生账号、身份映射、连接、密钥、草稿、审批提交和事件只属于 Expenses**，不从 Fapiao 推导，也不抽成共享飞书模块。
- 本阶段禁止迁移或删除数据、复制上传文件、修改 `module_grants`、增加跳转、停止服务、修改备份集合，或移除 smoke check。
- 审计结果中的 `inspectionOk` 仅表示只读检查执行成功且未发现结构性冲突；`cutoverReady` 固定为 `false`，不得据此自动切换。

## 阶段

| 阶段 | 允许动作 | 完成门槛 |
| --- | --- | --- |
| 0. 冻结边界（当前） | 标记 Fapiao `retiring`；保留全部运行面；Expenses 独立演进 | manifest 和静态门禁通过 |
| 1. 只读盘点（当前） | 对明确提供的 5 个路径运行审计；保存不含敏感值的结果 | SQLite、schema、引用、上传、授权与 owner 盘点完成 |
| 2. 用户决策 | 对本文 12 个未决项逐项形成可审计结论 | 12 项均有 owner、结论、时间和验收条件 |
| 3. 可回滚演练 | 在隔离副本上设计和演练一次性迁移；核对计数与 hash | 两次可重复演练结果一致，回滚演练成功 |
| 4. 明确授权的切换 | 另行审批后执行迁移、授权和路由切换 | 用户验收、监控窗口和回滚点均确认 |
| 5. 退役与删除 | 保留期结束后另行审批停服、归档和删除 | 审计/备份保留政策满足，零引用，用户再次确认 |

阶段 0–3 的工作不能隐式获得阶段 4–5 的权限。

## 数据矩阵

| 数据面 | Fapiao 当前来源 | Expenses 当前来源 | 准备阶段处理 | 切换前必须决定 |
| --- | --- | --- | --- | --- |
| 自定义分类与开票项目 | `custom_rule_categories`、`custom_item_types` | 同名表，但由 Expenses 独立演进 | 比较内容 hash、仅左/仅右/内容冲突数 | 合并优先级与冲突裁决 |
| 规则备份与设置 | `fapiaorule_rule_backups`、`fapiaorule_settings` | `expenses_rule_backups`、`expenses_settings` | 只统计 schema/归属；不读取或输出快照内容 | 历史保留与设置选择 |
| 审计日志 | `fapiaorule_audit_logs` | `expenses_audit_logs` | 保持各自不可变边界 | 留存期限、查询入口、是否只读归档 |
| 工作批次 | `fapiaorule_batches` | `expenses_batches` | 统计 owner、ID 冲突、两边合计批次数 | 迁移范围、ID 策略、超过 3 批次的处理 |
| 批次项目与例外 | `fapiaorule_batch_items`、`fapiaorule_exceptions` | Expenses 对应表 | 检查孤儿引用、配对引用和跨 App ID 冲突 | 状态映射和重复项策略 |
| 上传原件 | Fapiao 独立 storage root | Expenses 独立 storage root | 普通文件、无 symlink、root 内、size/hash 只读校验 | 复制方式、校验、失败回滚和保留期 |
| App 授权 | PassAuth `module_grants.module_key='fapiaorule'` | `module_key='expenses'` | 对全部 PassAuth 账号分别输出“存储 grant”“grant 可用访问”和“最终有效访问”四象限；最终有效访问计入符合登录条件的平台管理员 bypass | grant 转换与管理员处理 |
| Owner 身份 | 批次 `owner_auth_user_id` → PassAuth | 同左 | 统计 active/admin/forced-password/disabled/missing | 缺失、停用或待强制改密 owner 的归属 |
| 飞书连接与密钥 | 不属于 Fapiao | `expenses_feishu_connections`、drafts | 仅输出 configured/enabled 和数量/状态 | 不迁移；继续由 Expenses 独立管理 |
| 飞书身份与原生账号 | 不属于 Fapiao | `expenses_feishu_identity_links` | 仅输出布尔和状态计数，不输出值/密文/真实长度 | 不迁移；确认未绑定用户体验 |
| 飞书审批提交与事件 | 不属于 Fapiao | `expenses_feishu_submissions`、events | 仅输出状态计数并检查批次引用 | 切换窗口内 in-flight 处理 |

## 12 个未决用户决策

以下项目目前全部为“未决定”；任何 Agent 不得猜测答案：

1. **最终入口与旧 URL 行为**：继续保留 `/trada/fapiao/`、跳转到 Expenses，还是在保留期后返回明确退役页；生效时间为何。
2. **规则基准和冲突优先级**：同名规则不一致时以 Fapiao、Expenses、更新时间或逐项人工裁决为准；是否导入 Fapiao-only 规则。
3. **规则备份与设置保留**：Fapiao 的规则快照、PDF 导出设置和其他 settings 是迁入、只读归档还是按期限保留。
4. **批次迁移范围**：迁移全部、仅未完成、按日期、按用户选择，还是 Fapiao 批次只读归档。
5. **批次/项目/例外 ID 冲突策略**：保留原 ID、生成新 ID 并保存映射，或冲突批次不迁移；映射留存多久。
6. **每用户批次数上限**：两边合并后超过 `MAX_USER_BATCH_COUNT=3` 的用户如何处理，是否临时豁免、归档旧批次或逐用户选择。
7. **上传文件迁移策略**：复制还是移动、目录布局、校验算法、并发写入冻结、失败后的清理与源文件保留期限。
8. **未完成/异常工作状态**：`draft`、`exporting`、`deleting`、open exception、行程单配对及缺失文件如何映射，哪些必须人工处理。
9. **授权转换规则**：Fapiao-only、Expenses-only、both、neither 四象限分别如何处理；新 App 默认关闭原则是否继续适用。
10. **Owner 异常处理**：PassAuth 中缺失、停用或仍需强制改密的 owner、平台管理员以及未来账号删除请求如何归属、冻结或匿名化。
11. **审计与合规保留**：Fapiao 审计、操作者显示名、规则备份、退役证据和数据库/上传备份的保留期限、访问者和删除审批。
12. **切换窗口与验收/回滚阈值**：写入冻结时长、in-flight Expenses 飞书提交/事件处理、验收样本、监控期、失败阈值和最终回滚负责人。

每项决策记录至少要包含：决策人、日期、选择、被拒绝方案、数据影响、验证方法和回滚条件。

## 只读审计

脚本没有默认生产路径，五个路径都必须显式提供，并且必须通过 `--confirm-frozen-snapshot` 明确确认输入是**离线、冻结、已复制的检查集**。禁止将运行中的生产 SQLite 或上传目录直接传给脚本。路径缺失、文件不存在、symlink、SQLite sidecar（`-wal`、`-shm`、`-journal`）、`quick_check` 失败或 schema 不一致时 fail-closed，且不会创建 SQLite 文件。数据库通过 SQLite `immutable=1` + `readOnly` 打开并设置 `PRAGMA query_only=ON`，避免即使数据库保留 WAL journal mode 也在检查路径旁创建 sidecar。

```bash
node scripts/ops/audit-fapiao-expenses-retirement.mjs \
  --confirm-frozen-snapshot \
  --fapiao-sqlite /explicit/path/fapiaorule.sqlite \
  --fapiao-storage /explicit/path/fapiao/uploads \
  --expenses-sqlite /explicit/path/expenses.sqlite \
  --expenses-storage /explicit/path/expenses/uploads \
  --passauth-sqlite /explicit/path/passauth.sqlite
```

“已冻结”意味着调用方已阻止 Fapiao、Expenses 和 PassAuth 写入，并在同一受控冻结窗口内，用各应用认可的备份/复制流程生成三个独立 SQLite 文件及两套完整 storage root；复制完成并验证 sidecar 已被正确合并后，才可以解除源端写冻结。脚本自身不会创建这个一致性点，也不能证明三个数据库和两套目录具有全局原子性。它在审计前后重新采集每个数据库的 identity/content hash 与每套 storage root 的完整递归 inventory/content hash，只能发现检查期间发生的变化，不能弥补检查前已不一致的副本。

Schema 门禁要求当前用户表集合完全一致（缺表和未知额外表都失败），并与代码内人工维护的可信结构基线逐表比对：列顺序、类型、规范化 default、not-null、主键位置、CHECK、唯一/普通索引、索引列方向与 collation、partial index WHERE predicate、外键、STRICT/WITHOUT ROWID 选项均受约束。`schemaFingerprint` 来自数据库全部当前用户 schema 的实际 `sqlite_schema`/PRAGMA 结果，`expectedShapeFingerprint` 来自可信基线；只有逐项相等才会输出 `schemaMatchesExpected=true`。Expenses 范围包含当前飞书连接、身份、草稿、提交和事件表（包括现有 Verification Token、原生账号来源等关键列），但报告只输出 fingerprint、计数、布尔/固定状态桶，不输出业务值。规则 JSON 必须是字符串数组；对象键会稳定排序，数组顺序作为业务语义保留，格式错误直接失败。

授权部分的 `storedGrantQuadrants` 只反映 `module_grants.enabled=1`；`grantEligibleAccessQuadrants` 要求账号 active 且 `must_change_password=0`，但不计管理员 bypass；`effectiveAccessQuadrants` 在同一登录条件上再按当前 PassAuth 规则计入平台管理员绕过单账号 grant 的有效访问。强制改密账号即使保存了 grant 或是平台管理员，也归入最终有效访问的 neither。三者不得互相替代。

静态门禁还独立锁定 Fapiao 自身 `auth.ts` 的模块访问 key 与 permission-debug cookie key 均为 `fapiaorule`，并锁定 systemd 中 `PLATFORM_AUTH_MODE=required`、PassAuth 校验地址和 `passauth_session` cookie；不得因 Expenses 是后继版本而提前替换成 Expenses 身份。

输出只包含计数、布尔/固定状态、hash 和冲突信息。禁止在报告、日志或工单中补充 App Secret、Verification Token、加密值、飞书原生账号、飞书用户值或其真实长度。包含 hash 也不代表可用它代替备份或迁移验收。`snapshotBoundary.globalAtomicSnapshot` 和 `databaseAndStorageCapturedAtomically` 固定为 `false`；`inspectionOk=true` 仍不代表可切换，`cutoverReady` 固定为 `false`。

## 冻结条件

出现任一情况立即停止后续阶段，Fapiao 保持现状并重新盘点：

- 任一数据库 `quick_check` 或必需 schema 检查失败；
- 未明确确认输入为离线冻结副本、存在 SQLite sidecar，或任一数据库/storage 的审计前后 fingerprint 变化；
- 孤儿批次/项目/例外/飞书提交引用，或跨 App ID 冲突尚未裁决；
- 上传路径逃逸 storage root、symlink、非普通文件、缺失、size 或 SHA-256 不一致；
- 批次 owner 在 PassAuth 缺失、停用或仍需强制改密，且尚未决定处理方式；
- 任何静态门禁表明 Fapiao 的技术键、路由、运行、授权、构建、部署、备份或 smoke surface 被提前移除；
- 12 项决策未全部完成，或演练结果不可重复；
- Expenses 存在进行中的飞书提交/事件且未满足决策 12 的窗口策略；
- 审计输出包含敏感值，或审计工具需要写入数据库/文件才能继续。

## 回滚原则

- 阶段 0–2 没有业务写入；回滚即删除临时报告，保留 Fapiao 当前服务面。
- 阶段 3 只能使用隔离副本，丢弃副本不影响生产；每次演练必须从同一经校验备份重新开始。
- 未来阶段 4 必须先建立 Fapiao、Expenses、PassAuth 和两套上传目录的一致回滚点，记录 manifest/hash，并证明恢复流程。不能用运行期裸复制 SQLite 主文件作为备份。
- 切换失败时恢复数据库和上传目录必须作为同一回滚单元，同时恢复原授权和路由；不能只回滚前端跳转。
- 阶段 5 的停止服务和删除不可由本文授权，必须在保留期结束、零引用证明和用户再次确认后单独执行。
