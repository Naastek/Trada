# 上海实创飞书退役现网盘点与数据清理方案

核查时间：2026-11-27 22:42–22:48（Asia/Shanghai）  
核查对象：生产主机 `111.231.23.215`（当前运行版本 `397be5e7674b-20261127T133008Z-7731`）  
核查方式：**全程只读**（Node `node:sqlite` `{ readOnly: true }` 及脱敏配置读取，未写入或修改任何生产文件与数据库）。  
说明：本报告按本任务明确要求提交于任务分支，供人工一次性核对并确认后再执行生产数据清理与合入上线。

---

## 一、核心结论与待确认风险项

1. **共享身份库与统一入口已提前收敛至广荟**：`/var/lib/passauth/feishu-ingress.json` 与 `/var/lib/passauth/feishu-identity.sqlite` 均**不含任何上海实创飞书配置或身份**，已全部指向广荟（广州）食品有限公司（`tenant_key: 12fd3ab305cc575d`，规范 `app_id: cli_aa13f15511781bdf`）。
2. **上海实创飞书存量集中在 Expenses 与 Seal**：
   - **Expenses**（连接 ID：`primary`，名称：`上海实创`，`app_id: cli_aad671de7f785bb6`）：待清理 1 条连接配置、6 条个人身份绑定、2 条 2026-07 遗留旧事件；系统默认与全部 10 条用户默认目标均**已指向广荟食品**（`feishu-8a11d159-e9e7-4e83-b299-a86943037c57`）。
   - **Seal**（连接 ID：`shichuang`，名称：`上海实创飞书`，`app_id: cli_aad60ee550f85bcf`）：待清理 1 条连接配置、1 条字段/印章映射、3 条个人身份绑定、4 条「跳过绑定」偏好、89 条历史事件队列、9 条失败导入批次与 12 条失败确认记录。
3. **历史已成单据与附件全部保留，且不影响公司法人主体资料**：
   - 保留 Expenses 历史上海实创报销提交记录 **37 条**（关联 35 个批次、358 条明细、52 个附件）、修订记录 1 条及 36 条终态/状态事件记录（确保「飞书报销记录」列表继续正确显示已通过/已拒绝/已撤销状态且可只读打开详情）。
   - 保留 Seal 历史上海实创用印案卷 **105 条**（75 条已归档、28 条已关闭、2 条待盖章 `ready`）、75 条已导入审批批次与 105 条批次附件记录，以及 `/var/lib/seal/files/` 下全部本地文件。
   - **不触碰** Folio、FormDesk、Pacta、Richer 及广荟飞书用印映射中「上海实创食品科技有限公司」「恒伟实创（上海）食品科技有限公司」的业务法人主体资料与印章文件夹映射。
4. **需在删库前知悉的 2 项现网未终结/待处理存量**：
   - **Expenses 有 1 笔上海实创审批仍处于 `PENDING`**：提交人 `tobygeng`（耿静），批次标题 `报销批次 2026-10-25 13:46`，实例编号 `5D3E9E85-7C3E-4833-B6E1-D4512B1164E8`（提交于 2026-10-25，截至 2026-11-27 后台仍在轮询）。清理 `primary` 连接后，本分支代码已保证后台不再轮询报错，该笔单据保持只读可查，但不再自动同步上海实创飞书侧状态变化。
   - **Seal 有 2 笔上海实创导入案卷仍为 `ready` 状态**：操作人均为 `jessie`（金洁华），分别为 `征询函`（2026-09-28，实例 `6BCCD437-41DD-4D95-9034-CA01328E7E60`）与 `运输合同`（2026-09-30，实例 `C5EFE64F-A1AD-4F9B-A137-3237EBA3A4EE`），主体均为「恒伟实创（上海）食品科技有限公司」。文件均已落盘本地，清理 `shichuang` 连接不影响继续打开或归档/关闭。

---

## 二、现网各库表精确盘点

### 2.1 PassAuth 与共享飞书基础设施

| 来源 | 广荟食品飞书 | 上海实创飞书 | 处置结论 |
|---|---:|---:|---|
| `/var/lib/passauth/feishu-ingress.json` | 1 组织（`guanghui` / `cli_aa13f15511781bdf`） | 0 | 无需改动 |
| `feishu-identity.sqlite` · `feishu_identity_connections` | 2（`seal:guanghui`、`expenses:feishu-8a11...`） | 0 | 无需改动 |
| `feishu-identity.sqlite` · `feishu_person_identities` | 6（全部 `active`） | 0 | 无需改动 |
| `feishu-identity.sqlite` · `feishu_identity_conflicts` | 0 | 0 | 无需改动 |
| `/etc/trada/folio.env` & `folio-feishu.json` | `cli_aa13f15511781bdf`（广荟） | 0 | 无需改动 |

### 2.2 Expenses（`/var/lib/expenses/expenses.sqlite`）

| 表名 | 广荟存量 | 上海实创（`primary`）存量 | 处置动作 |
|---|---:|---:|---|
| `expenses_feishu_connections` | 1（启用） | **1**（启用，`cli_aad671de7f785bb6`） | **删除 `primary`（1 行）** |
| `expenses_feishu_identity_links` | 10 | **6**（沈金刚、闻静、阎相辰、金洁华、耿静、王钧宇） | **删除 `primary`（6 行）** |
| `expenses_feishu_user_defaults` | 10 | **0** | 全部已指向广荟，脚本做 0 行兜底清理 |
| `expenses_settings`（`feishu_default_connection`） | 1（广荟） | 0 | 保留不动 |
| `expenses_feishu_connection_drafts` / `v2` | 0 | 0 | 兜底清理 `id='primary'` |
| `expenses_feishu_events`（2026-07 遗留旧表） | 0 | **2**（均 `complete`） | **删除（2 行）** |
| `expenses_feishu_events_v2` | 15（全 `complete`） | **36**（33 `APPROVED` / 1 `CANCELED` / 1 `REJECTED` / 1 `PENDING`，全 `complete`） | **保留**（供历史报销记录展示终态标签；后台轮询代码已跳过无连接记录） |
| `expenses_feishu_submissions` | 15（全 `submitted`） | **37**（36 `submitted` + 1 条 2026-08-03 `failed`） | **保留**（只读历史备查） |
| `expenses_feishu_revisions` | 0 | **1**（2026-09-08，`submitted`） | **保留**（只读历史备查） |
| `expenses_batches` / `items` / `attachments` | 16 批次（3 draft + 13 submitted） | 关联 **35 批次 / 358 明细 / 52 附件**（均已 `submitted`，0 草稿） | **保留**（只读历史备查） |
| `expenses_feishu_canonical_metadata` / `credential_versions` / `legacy_reader_contexts` / `verified_event_inbox` / `shared_identity_projection` | 1 / 1 / 7 / 16 / 6 | 0 | 全部属广荟，保留不动 |

### 2.3 Seal（`/var/lib/seal/seal.sqlite`）

| 表名 | 广荟存量 | 上海实创（`shichuang`）存量 | 处置动作 |
|---|---:|---:|---|
| `seal_feishu_connections` | 1（启用） | **1**（启用，`cli_aad60ee550f85bcf`） | **删除 `shichuang`（1 行）** |
| `seal_feishu_connection_mappings` | 1（含广荟/凝识/恒伟/实创 4 主体印章映射） | **1** | **删除 `shichuang`（1 行）**；广荟映射完整保留 |
| `seal_feishu_identity_links` | 7 | **3**（李子钊、Jessie、Junyu） | **删除 `shichuang`（3 行）** |
| `seal_feishu_binding_preferences` | 0 | **4**（Tom、黄诗敏、Tina、刘晓阳，均为 `skipped`） | **删除 `shichuang`（4 行）** |
| `seal_feishu_events` | 168（111 complete / 57 terminal） | **89**（75 complete / 14 terminal，**0 pending**） | **删除 `shichuang`（89 行）** |
| `seal_feishu_approval_batches`（`status <> 'imported'`） | 44（failed） | **9**（failed，2026-08-03 至 2026-10-26，5 条未绑定 + 4 条 xlsx 格式不支持） | **删除 `shichuang` 失败批次（9 行）** |
| `seal_feishu_import_failure_acknowledgements` | 30（+ 13 条无批次关联） | **12**（关联上述 9 条失败批次） | **删除关联 `shichuang` 失败批次（12 行）** |
| `seal_feishu_approval_batches`（`status = 'imported'`） | 110 | **75** | **保留**（关联历史已成案卷） |
| `seal_feishu_batch_items` | 176 | **105** | **保留**（关联历史已成案卷） |
| `seal_cases` | 176（+ 19 manual） | **105**（75 `archived` / 28 `closed` / **2 `ready`**） | **保留**（只读/历史案卷备查） |
| `seal_shared_identity_projection` / `credential_versions` / `selection` / `usability` / `promotion_receipts` / `verified_event_inbox` / `instance_owners` | 4 / 2 / 1 / 2 / 1 / 161 / 168 | 0 | 全部属广荟，保留不动 |

---

## 三、广荟飞书成员绑定现况与缺口（15 名已启用 Expenses/Seal 账号）

现网共有 18 个共享账号（17 启用、1 停用 `admin`）；剔除仅开通 Stoka 的 2 个外部/仓库账号（`AAstar`、`KPNSG`）后，涉及 Expenses 或 Seal 的活跃账号共 **15 名**：

| 状态分组 | 人数 | 账号明细（用户名 / 姓名 / 已开通模块 / 现况） | 后续建议 |
|---|---:|---|---|
| **已具备有效广荟共享身份** | **6** | `junyu`（王钧宇，平台管理员）、`Tom`（陈秉宏，报销+用印）、`huangshimin`（黄诗敏，报销+用印）、`jessie`（金洁华，报销+用印）、`johnson`（阎相辰，报销+用印）、`wenjing`（闻静，报销+用印） | 无需任何操作，退役后直接无缝使用广荟飞书 |
| **仅有广荟旧本地映射、缺共享 OAuth 验证** | **6** | `avancai`（蔡燕，报销+用印，报销旧映射自绑）、`shenjingang`（沈金刚，报销，管理员维护）、`tobygeng`（耿静，报销，管理员维护）、`Tina`（Tina Zhai，报销+用印，管理员维护+用印旧映射）、`lizizhao`（李子钊，报销+用印，仅用印旧映射）、`liuxiaoyang`（刘晓阳，报销+用印，仅用印旧映射） | 需本人在 PassAuth「飞书集成 → 我的飞书账号」或报销工作台点击一次「验证我的飞书身份 / 绑定飞书账号」完成广荟 OAuth 认证（认证一次即跨报销与用印复用） |
| **完全无广荟飞书映射** | **3** | `fengjunzi`（冯军子，用印，2026-11-19 新建）、`liangpan`（梁潘，报销+用印）、`testservice`（测试账号，报销+用印） | 若需提交报销或接收用印审批，由本人在「我的飞书账号」绑定广荟飞书；测试账号可忽略 |

---

## 四、本分支已备好的前后端退役改动

1. **PassAuth「飞书集成」清理已退役模块入口**：
   - `frontend/apps/platform/src/routes/FeishuIntegration.tsx` 与 `frontend/integrations/feishuIdentity/navigation.ts`：移除已迁回网页录入的 Stoka「计划/供应链」飞书集成标签与路由，旧链接 `?view=feishu&integration=stoka` 自动回退至「我的飞书账号」。
   - `frontend/apps/stoka/src/pages/system/SystemSettingsPage.tsx`：移除向 PassAuth `integration=stoka` 的旧跳转逻辑。
2. **Expenses 前后端收口为单默认广荟飞书**：
   - `backend/apps/expenses/server/feishuEventMaintenance.ts`：`refreshSubmittedStatuses` 与 `resumeQueuedEvents` 仅处理仍在 `expenses_feishu_connections` 中的活跃连接，彻底避免删除 `primary` 后后台轮询历史未终结单据报错。
   - `backend/apps/expenses/server/feishuFormHelpers.ts`：移除历史上海实创专用的「活动经费类型：其他 → 招待费」兼容特判。
   - `backend/apps/expenses/server/feishuRoutes.ts`：下线硬编码指向 `primary` 的无参旧回调路由 `POST /api/integrations/feishu/events`（保留带 `:connectionId` 的路由及统一入口）。
   - `frontend/apps/expenses/src/components/WorkbenchFeishuTarget.tsx`：当系统仅剩单一已启用飞书连接（广荟食品）且当前批次已指向该连接时，直接固定展示广荟报销流程，不再显示多飞书切换下拉框。
   - `frontend/apps/expenses/src/components/FeishuIntegrationPage.tsx`：单一可用飞书连接下隐藏「默认报销流程」下拉切换与「设为默认报销流程」按钮。
3. **Seal 前端文案收口**：
   - `frontend/apps/seal/src/workspaces/FeishuAdminWorkspace.tsx`：更新连接列表提示文案为「当前统一使用广荟食品飞书连接」。
4. **一次性生产数据清理脚本（默认只读 dry-run）**：
   - `trada/tooling/scripts/ops/retire-shichuang-feishu.mjs`（附单元测试 `retire-shichuang-feishu.test.mjs`）：默认 `--dry-run` 只读输出待删与保留统计；执行必须同时显式传入 `--execute --confirm-retire-shichuang-feishu`，并先校验广荟连接存在且已启用，单事务原子清理。生产执行完毕后按仓库约定删除本一次性脚本及测试。

---

## 五、待确认的生产退役与上线执行步骤

待您确认以上盘点结果（含 1 笔 `tobygeng` 待审报销单与 2 笔 `jessie` 待盖章案卷的处置）后，将按以下顺序一次性落地：

1. **前置检查与在线备份**：执行 `npm run deploy:status`、`npm run deploy:plan`，并使用 SQLite `.backup` 为 `/var/lib/expenses/expenses.sqlite` 与 `/var/lib/seal/seal.sqlite` 生成 pre-retirement 备份快照。
2. **合入 `main` 并发布前后端代码**（确保新后端已跳过已删连接的后台轮询）。
3. **在维护窗口执行只读预演与正式数据清理**：
   ```bash
   # 1) 只读预演核对精确行数
   node trada/tooling/scripts/ops/retire-shichuang-feishu.mjs \
     --expenses-sqlite /var/lib/expenses/expenses.sqlite \
     --seal-sqlite /var/lib/seal/seal.sqlite

   # 2) 确认无误后执行清理
   node trada/tooling/scripts/ops/retire-shichuang-feishu.mjs \
     --expenses-sqlite /var/lib/expenses/expenses.sqlite \
     --seal-sqlite /var/lib/seal/seal.sqlite \
     --execute --confirm-retire-shichuang-feishu
   ```
4. **线上核验**：
   - PassAuth「飞书集成」仅保留「我的飞书账号 / 用印归档 / 费用报销」，无「计划」标签，无上海实创组织；
   - Expenses 工作台默认固定广荟食品流程，历史上海实创报销单据与附件正常只读打开；
   - Seal 仅保留广荟飞书连接，历史 105 条上海实创用印案卷正常只读查阅；
   - `expenses` / `seal` 服务日志无轮询报错；
   - 确认完成后删除一次性清理脚本。

---

## 六、生产执行结果回执（2026-11-27）

- **Pre-retirement 在线备份**：`/var/lib/passauth/manual-backups/shichuang-retirement-20261127T150007Z/`（`expenses.sqlite` 2,916,352 B、`seal.sqlite` 2,363,392 B，均通过 `PRAGMA integrity_check = ok`，权限 `0600`）。
- **代码发布**：`npm run deploy:production -- --confirm-production-head bf57d81d00597fe0e70ff189c508f755d017e198 --confirm-risky-change` 发布成功（backend `expenses` + 全站 11 个前端工作区）。
- **生产数据清理结果**：
  - `expenses.sqlite`：删除 `primary` 连接 1 条、个人身份绑定 6 条、遗留旧事件 2 条；保留广荟连接（启用）及历史 37 条报销提交记录、1 条修订记录、36 条状态事件记录与全部批次/附件。
  - `seal.sqlite`：删除 `shichuang` 连接 1 条、字段/印章映射 1 条、个人身份绑定 3 条、跳过偏好 4 条、历史事件 89 条、失败导入批次 9 条、失败确认记录 12 条；保留广荟连接（启用，含上海实创/恒伟实创法人主体映射）及历史 105 条用印案卷（含 2 条 `ready`）、75 条已导入批次与 105 条批次附件记录。
- **事后清理**：一次性清理脚本 `trada/tooling/scripts/ops/retire-shichuang-feishu.mjs` 及测试已按仓库约定移除。
