# Folio 合同删除、30 天可恢复与到期自动物理清理设计方案

## 1. 背景、核心结论与只读架构基线

### 1.1 任务目标与已确认业务前提

1. **核心诉求**：在 Folio（资料）补齐合同删除能力；删除后 **30 天内可恢复**，满 **30 天即不可恢复并自动彻底清理**（含数据库主从记录、自动同步空镜像、自身变更审计与零引用物理附件，清理后仅能通过历史数据库备份查找）。
2. **引用保护红线（用户已确认）**：凡已被其他业务使用过的合同（关联了 Pacta 订单/履约——含已取消的历史分配或批次、Richer 财务/结算/归组/费用、FormDesk 制单，或被其他合同选作前序合同——含回收站内尚未物理清理的子合同）一律禁止删除，并在界面按当前账号权限提示关联原因与引用处；不再继续执行的已使用合同引导使用「归档」。
3. **操作权限边界（用户已确认）**：在 Folio 具备合同编辑权限的账号（`canEdit && records.edit`）均可在 Folio 删除无引用合同，并在未满 30 天内执行恢复。
4. **备份保留策略（已确认）**：宿主机日常备份保留周期后续落地时固定调整为 **`60` 天**（`trada_daily_keep = 60`），确保合同满 30 天从数据库物理清理后，仍可在最近 60 个可验证业务日的历史数据库备份快照中查找回溯。

### 1.2 存量数据形态分类与虚构样例对照（不含真实生产明细）

为避免将任何真实合同编号、合同名称、客商名称或单据笔数写入 Git 仓库历史（否则即使数据库满 30 天物理清理后仍可从代码库检索），此处仅提炼只读盘查确认的四类存量数据形态，并全部使用**虚构样例**说明判定边界：

| 存量数据形态分类 | 虚构样例（非真实数据） | 下游关联形态特征 | 可删判定与处理方式 |
|---|---|---|---|
| **已归组或已配对协议** | `FC-000101` 示例年度采购框架协议 | 已在管理会计划入合同归组（`trade_deals`）或建立采销背靠背配对（`contract_links`） | **禁删**（已有业务归组与配对关系，完结后走「归档」） |
| **早期从 FormDesk 迁入的历史合同** | `FC-000102` 示例历史迁入采购合同 | 在 `pacta.contract_allocations` 中存在历史制单/发运分配记录（无论分配或批次当前为有效还是已取消） | **禁删**（已被真实制单/履约业务使用，完结后走「归档」） |
| **已产生履约与核算的正式合同** | `FC-000103` 示例采购合同 DEMO-A | 同时关联 Pacta 履约分配与 Richer 订单执行核算（`executions`） | **禁删**（已有履约与财务核算事实） |
| **零业务引用的误录或重复建档合同** | `FC-000104` 示例误录合同<br>`FC-000105` 示例采购合同 DEMO-A（重复单） | 全站无前序子合同、无任何 Pacta 分配记录（含已取消）、无 Richer 实质业务记录，仅含系统自动生成的 1:1 初始空镜像 | **可删除**（移入 30 天回收站，满 30 天自动物理清理） |

### 1.3 五项关键架构校准与隐患修复

1. **关于 FormDesk 历史残留与 `folio_source_bindings`（回答待确认问题 3）**：
   - 核查确认：Core PG（`public.folio_source_bindings`、`stoka.folio_source_bindings`）与 FormDesk SQLite（`folio_source_bindings`、`folio_source_availability`、`formdesk_contract_customers`、`user_master_data_preferences`、`master_data_visibility_configurations`）中**关于 `contracts` 的记录数全部为 `0`**——`folio_source_bindings` 从未纳管过合同，不存在特殊历史绑定表阻碍。
   - FormDesk 运行于 Core PG 直读模式（`backend/apps/formdesk/server/coreFolioReader.ts`），仅读取 `folio.contracts WHERE status = 'active'`，已旁路本地 SQLite 旧表 `contracts`；早期从 FormDesk 迁入核心库的历史合同凡已关联发运批次者均受引用保护不可删除，而全站零引用的误录/重复建档合同可直接软删除。
   - **同名重复单歧义解除**：当存在一份未使用的同名重复合同（如虚构样例 `FC-000105` 与正在履约的 `FC-000103` 同名）时，FormDesk 同步至 Pacta 的制单在 `matchContractByRef` 匹配中会因命中多份 `active` 合同报 `ambiguous`（歧义）而落入 `pending_attribution`（待归属）。将无引用的重复单软删除并移出活跃匹配池后，即可消除该同名匹配歧义。
2. **Richer 1:1 自动空镜像不能误判为「已被业务使用」**：
   - `syncFolioContractsToRicher`（`backend/apps/richer/server/folioContractSync.ts`）会在查询时把所有活跃/归档的 `folio.contracts` 自动 1:1 镜像到 `public.legal_contracts`（含初始 `legal_contract_revisions`、`legal_contract_products`、`contract_lines`、同步附件 `documents`），因此从未发生任何业务关联的新建合同也存在 `public.legal_contracts` 初始行。
   - 引用检查严格区分**「系统自动同步的 1:1 初始空镜像」**与**「真实业务/财务使用证据」**（归组、配对、执行、对账、成本、法律事件、附加金额、人工多轮修订/调价）；到期物理清理时在同一事务内先删除该 1:1 空镜像树，再删除 `folio.contracts`。
3. **修补 Richer 旧删除接口的「删后自动复活」缺陷**：
   - 现行 `repo_deleteLegalContract`（`backend/apps/richer/server/postgresContracts.ts`）删除 `public.legal_contracts` 时未处理 `folio.contracts`，导致下一次调用 `listLegalContracts` 触发 `syncFolioContractsToRicher` 时把刚删掉的合同重新插回 `legal_contracts`。本次改造将其对已绑定 `folio_contract_id` 的合同统一收口至共享核心库软删除逻辑（或明确拒绝旁路单删并引导至 Folio 软删除）。
4. **修补 `FC-xxxxxx` 序列号未调用边界、并发发号与物理清理后的回退隐患**：
   - 现行 `syncSequencesToMax`（`packages/trada-core-db/src/sequences.ts`）存在两处隐患：一是无条件 `setval` 会在末尾合同（如虚构样例 `FC-000199`）物理清理且服务重启后把序列倒拨回旧值；二是若仅简单比较 `maxVal > last_value`，当全新序列处于未调用初始态（`last_value = 1, is_called = false`）且表内已有 `FC-000001` 时会漏做校准，且读取水位与 `setval` 之间未与 `nextval` 互斥。方案通过**未调用态折算公式 + 同键事务咨询锁**彻底闭环（详见 4.3 节）。
5. **宿主机日常备份保留周期：现行 `7` 天与落地确定值 `60` 天**：
   - **现行线上配置**：`/etc/shared-project-backup-policy.conf` 当前值为 `trada_daily_keep = 7`（保留最近 7 个可验证业务日快照）。
   - **已确认目标配置**：后续实施上线时，同步将 `/etc/shared-project-backup-policy.conf` 中的 `trada_daily_keep` 调整为确定值 **`60`** 天。合同在第 `0` 天软删除、第 `30` 天自动从数据库与附件目录物理清理后，仍可在最近 `60` 个业务日的 restic 块级去重数据库备份快照中查找（可查窗口覆盖至删除后约第 `90` 天）。

---

## 2. 状态生命周期、锁与数据库结构设计

### 2.1 合同生命周期状态机与 30 天硬截止语义

```mermaid
flowchart LR
    New(["新建合同 (单调递增 FC-xxxxxx)"]) --> Active["正常 (active)"]
    Active -- "编辑改为归档" --> Archived["归档 (archived)"]
    Archived -- "编辑改回正常" --> Active
    Active -- "Folio 删除 (FOR UPDATE + 0 引用)" --> Deleted["回收站可恢复态 (status='deleted' 且未满 30 天)"]
    Archived -- "Folio 删除 (FOR UPDATE + 0 引用)" --> Deleted
    Deleted -- "未满 30 天恢复 (还原 pre_delete_status)" --> Active
    Deleted -- "未满 30 天恢复 (原为归档)" --> Archived
    Deleted -- "满 30 天 (now() >= deleted_at + 30d)" --> Expired["到期不可恢复待清理态 (拒绝恢复 + 回收站隐藏)"]
    Expired -- "后台巡检二次复核 0 引用后单事务擦除" --> Purged(["已物理清理 (仅历史备份可查)"])
```

- **30 天硬截止以时间戳为准，不依赖每小时巡检是否已跑完**：
  - 合同的恢复截止时间严格定义为 `purge_at = deleted_at + interval '30 days'`。
  - 只要数据库事务当前时间满足 `now() >= deleted_at + interval '30 days'`（即 `deleted_at <= now() - interval '30 days'`），即使每小时运行一次的后台物理清理任务尚未扫描到该行，**Folio 回收站列表立即不再展示该行，且恢复接口在持有行锁后立即返回 `410 Gone` 拒绝恢复**。

### 2.2 `folio.contracts` 增量表结构（只增不删、强约束防脏写）

在 `packages/trada-core-db/src/schema.ts` 与 `packages/trada-core-db/src/sequences.ts`（`ensureCoreSchema`）中以幂等迁移扩展 `folio.contracts`：

1. **新增列**：
   - `deleted_at timestamptz NULL`：首次移入回收站的精确时间戳；未删除时固定为 `NULL`，幂等重试删除时**绝不覆盖**。
   - `deleted_by_auth_user_id text NULL`：执行删除的操作人 `authUserId`。
   - `deleted_by_display_name text NULL`：执行删除的操作人显示名快照。
   - `pre_delete_status text NULL`：进入回收站前的原始状态（仅允许 `'active'` 或 `'archived'`，绝不允许写入 `'deleted'`）。
2. **约束与索引更新**：
   - 扩展 `chk_folio_contracts_status`：`CHECK (status IN ('active', 'archived', 'deleted'))`；
   - 新增状态、原状态与时间戳联合强一致约束 `chk_folio_contracts_deleted_state`：
     ```sql
     CHECK (
       (status = 'deleted' AND deleted_at IS NOT NULL AND pre_delete_status IN ('active', 'archived'))
       OR (status IN ('active', 'archived') AND deleted_at IS NULL AND pre_delete_status IS NULL)
     )
     ```
     从数据库约束层彻底禁止把 `'deleted'` 写进 `pre_delete_status`，也禁止 `active`/`archived` 状态残留历史 `deleted_at`。
   - 新增局部索引 `idx_folio_contracts_deleted_at`：`CREATE INDEX IF NOT EXISTS idx_folio_contracts_deleted_at ON folio.contracts (deleted_at) WHERE status = 'deleted'`。

### 2.3 跨应用附件清理队列表 `folio.file_cleanup_jobs` 与重传互斥协议

三端（Folio、Pacta、Richer）合同附件均采用确定性内容寻址文件名 `${sha256}${ext}`（Richer 独立业务单据另有 `YYYY-MM-DD/<uuid>.bin` 并按 basename 镜像至 Folio 目录）。若仅在入队前统计引用计数，一旦物理清理提交后、异步消费者删盘前有用户重传同一原件，新合同会复用同一磁盘键，旧清理任务随后执行 `unlink` 就会误删新合同原件。

为此设计**带唯一任务 ID 的清理队列表 + 基于 Core PG 事务级咨询锁的上传/清理互斥与所有权核验协议**：

```sql
CREATE TABLE IF NOT EXISTS folio.file_cleanup_jobs (
  job_id text PRIMARY KEY,
  storage_key text NOT NULL UNIQUE,
  base_name text NOT NULL,
  sha256 text NOT NULL,
  folio_cleaned boolean NOT NULL DEFAULT false,
  pacta_cleaned boolean NOT NULL DEFAULT false,
  richer_cleaned boolean NOT NULL DEFAULT false,
  attempts integer NOT NULL DEFAULT 0,
  last_error text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_folio_file_cleanup_jobs_sha256 ON folio.file_cleanup_jobs (sha256);
```

1. **统一文件锁键函数 `acquireFileStorageLocks(client, storageKey, sha256)`**：
   - 计算两个规范锁键：`folio:file-sha256:${sha256}` 与 `folio:file-base:${path.basename(storageKey)}`（若 `storageKey` 含子目录，再加 `folio:file-key:${storageKey}`），**按字典序排序后**依次调用 `SELECT pg_advisory_xact_lock(hashtextextended($1, 0))` 获取事务级排他锁，直至事务 `COMMIT` / `ROLLBACK` 才释放，杜绝死锁与跨进程竞态。
2. **上传与文件复用路径（`saveAndUpsertFolioFile`，收口 Folio / Pacta / Richer 全部上传入口）**：
   - 开启 Core PG 事务 `BEGIN` → 首先调用 `acquireFileStorageLocks(client, storageKey, sha256)`；
   - **撤销同键待清理任务**：执行 `DELETE FROM folio.file_cleanup_jobs WHERE storage_key = $1 OR base_name = $2 OR sha256 = $3`，立即作废任何尚未消费完的旧清理任务；
   - **持锁原子写盘**：在仍持有咨询锁的状态下将字节流原子写入当前应用 `storageDir`（写临时文件后 `rename`，若挂载了 `folioStorageDir` 同步写齐，确保即使此前某端目录已被旧任务清理也能立即自愈补齐）；
   - 在同一事务内执行 `folio.files` 的查询复用或插入（若复用已有行且 `storage_key` 历史后缀不同，同步按返回行的 `storage_key` 写齐磁盘文件并清除其挂起任务），最后 `COMMIT` 释放锁。
3. **到期物理清理入队路径（Folio 清理器）**：
   - 在单份到期合同的清理事务内，对候选附件先调用 `acquireFileStorageLocks(client, file.storage_key, file.sha256)`，重查全站 5 类文件引用源确认引用数为 `0` 后删除 `folio.files` 行，并写入新的 `job_id` 记录（`ON CONFLICT (storage_key) DO UPDATE` 刷新 `job_id` 并重置三端 `*_cleaned = false`）。
4. **三端独立消费与删盘前所有权复核（`consumeAppFileCleanupJobs`）**：
   - Folio、Pacta、Richer 各自轮询本端 `*_cleaned = false` 的候选任务，逐条开启短事务 `BEGIN`：
     1. 先调用 `acquireFileStorageLocks(client, job.storage_key, job.sha256)`（若此时任一应用正在上传同一文件，自动阻塞等待上传事务提交；反之上传也会等待本次删盘事务完成）；
     2. 按任务唯一主键加锁复核：`SELECT * FROM folio.file_cleanup_jobs WHERE job_id = $1 FOR UPDATE`——若该 `job_id` 已被并发重传删除，直接 `COMMIT` 退出，**绝不触碰磁盘**；
     3. **实时活跃引用二次核实**：在锁内查询 `folio.files`（匹配 `storage_key = $1 OR path_basename = $2 OR sha256 = $3`）、`public.documents`（匹配 `storage_key`、`basename` 或 `sha256`）及 `public.input_draft_attachments`（匹配 `storage_key` 或 `basename`）。只要任一表存在存活记录，说明该文件已被新业务重新持有，立即执行 `DELETE FROM folio.file_cleanup_jobs WHERE job_id = $1` 并 `COMMIT`，**绝不删除磁盘文件**；
     4. 仅当 `job_id` 仍有效且实时活跃引用计数严格为 `0` 时，**在当前锁事务提交前**删除本应用专属 `storageDir` 下的物理文件（文件不存在视同成功），更新本端 `*_cleaned = true`；若三端均为 `true` 则在同一事务内 `DELETE FROM folio.file_cleanup_jobs WHERE job_id = $1`，最后 `COMMIT` 释放咨询锁。

---

## 3. 全站引用保护规则与服务端权限裁剪

在 `packages/trada-core-db` 封装权威引用检查函数 `inspectFolioContractReferences(client, contractId)`，供 **Folio 删除前预检**、**软删除写接口行锁后校验**与 **30 天物理清理二次安全复核**三处共同调用。

### 3.1 阻拦删除的 10 类真实业务引用

只要命中以下任一条件，`deletable` 返回 `false`（**严格执行财务脱敏：任何情况下绝不查询或输出单价、合同额、成本金额或经营毛利**）：

| 类别代码 | 业务含义 | 数据库判定条件（全量覆盖有效与历史作废关联） | 具备对应查看权限时的明细样例（虚构样例） |
|---|---|---|---|
| `child_contracts` | 被其他合同选作前序合同（含回收站内子合同） | `folio.contracts child WHERE child.parent_contract_id = $1`（**不过滤 `child.status`**，同时涵盖 `active`、`archived` 与 `deleted` 状态的子合同） | 被 1 份合同选作前序合同：`FC-000108 示例补充协议`（状态：`已删除，回收站可恢复期内`） |
| `pacta_allocations` | 已关联订单/发运履约（含已取消分配与已取消批次） | `pacta.contract_allocations ca JOIN pacta.fulfillment_lines fl ON fl.id = ca.fulfillment_line_id JOIN pacta.dispatch_batches db ON db.id = fl.dispatch_batch_id WHERE ca.folio_contract_id = $1`（**涵盖全部状态**，包括 `ca.allocation_status = 'cancelled'` 及 `db.fulfillment_status = 'cancelled'`） | 已关联 Pacta 发运/制单批次 5 笔（有效 4 笔、已取消历史 1 笔，如 `PD-000901`、`PD-000902`） |
| `pacta_pending_unique_ref` | 待归属或历史制单原始合同号唯一匹配 | `pacta.dispatch_batches`（含有效及已取消批次，排除 `attribution_status = 'uncontracted_confirmed'` 且尚未建立 `contract_allocations` 的记录），其 `raw_upstream_contract_number` 或 `raw_downstream_contract_number` 在未删除合同池中经 `matchContractByRef` 仅唯一命中当前合同（若存在另一份同名有效合同如 `FC-000103` 承接该单号，则不阻拦删除重复单 `FC-000105`） | 被 1 笔待归属制单批次（`PD-000905`）填写为唯一匹配合同号 |
| `deal_grouped` | 已划入合同归组（业务项目） | `public.legal_contracts lc JOIN public.trade_deals td ON td.id = lc.deal_id WHERE lc.folio_contract_id = $1` | 已划入合同归组「示例客户集团 · 示例产品组」（`TD-000101`），请先移出归组 |
| `contract_links` | 已建立采销背靠背配对 | `public.contract_links WHERE purchase_contract_id = lc.id OR sale_contract_id = lc.id` | 已在管理会计建立 1 组采销背靠背配对关系 |
| `executions` | 已产生订单履约核算快照 | `public.executions WHERE purchase_contract_id = lc.id OR sale_contract_id = lc.id` | 已产生 3 笔管理会计订单核算记录 |
| `settlements` | 已建立对账结算期间 | `public.settlement_periods WHERE legal_contract_id = lc.id` | 已关联 1 个对账结算期间 |
| `other_costs` | 已登记业务杂费/其他成本 | `public.other_cost_items WHERE contract_id = lc.id OR contract_link_id = ANY(linkIds)` | 已登记 2 笔合同业务杂费/其他成本 |
| `legal_events_or_amounts` | 已登记终止/解约法律事件或违约补偿 | `lc.status = 'terminated'` 或存在 `public.contract_legal_events` / `public.contract_amount_items` | 已登记合同终止/解约事件或附加金额，属法律历史不可删除 |
| `revisions_or_price_history` | 已产生正式修订或多期调价区间 | `lc.current_revision > 1` 或存在 `public.execution_bases WHERE entry_status IN ('completed', 'applied')` 或 `public.contract_lines` 含分段有效期（`valid_from IS NOT NULL OR valid_to IS NOT NULL`） | 已产生正式修订或多期调价历史记录，请改用「归档」保留历史 |

- **前序/子合同闭环不变量说明**：
  1. `createFolioContract` 与 `updateFolioContract` 强制校验：当传入非空 `parentContractId` 时，目标前序合同必须存在且 `status IN ('active', 'archived')`（严禁指向 `deleted` 合同）；
  2. `child_contracts` 引用检查覆盖 `folio.contracts` 全部状态（含 `deleted`）：只要子合同尚未满 30 天被物理清除，父合同即被阻拦删除，并在预检结果中明确标出每个子合同的当前状态（`正常`、`归档`、`已删除（回收站可恢复期内）` 或 `已满 30 天待自动清理`）。若用户误录了一对父子合同需立即同时删除，可先将回收站内的子合同恢复、编辑清空其「前序合同」后再分别删除；由此从根源杜绝“子合同恢复后指向已隐藏父合同”或“父合同到期清理被回收站子合同卡住”。
- **已取消履约关联保留说明**：
  - Pacta 中已取消的分配（`allocation_status = 'cancelled'`）或所属批次已取消（`fulfillment_status = 'cancelled'`）的记录同样证明该合同曾参与业务制单/排车流转，因此纳入 `pacta_allocations` 阻拦删除并如实展示有效笔数与已取消笔数；后台物理清理器**绝不删除任何 `pacta.contract_allocations` 记录**，`pacta_contract_allocations_folio_contract_id_fkey`（`NO ACTION`）继续作为数据库层兜底外键防线。

### 3.2 明确不阻拦删除的技术伴生记录

仅以下由系统录入或跨库同步自动生成的纯技术伴生记录不视为外部业务引用（30 天物理清理时随合同主档同事务清除）：
- `syncFolioContractsToRicher` / `ensureRicherLegalContractRow` 自动生成的未归组（`deal_id IS NULL`）、仅含初始修订（`current_revision = 1`）且无任何 3.1 节业务事实的 `public.legal_contracts` 1:1 初始空镜像及其子表（初始 `legal_contract_revisions`、`legal_contract_products`、`legal_contract_revision_products`、无分段有效期的同步 `contract_lines`、同步生成的 `documents` / `document_links` / `contract_document_heads`、`folio_reference_snapshots`、仅含 `entry_status = 'draft'` 的草稿 `execution_bases`）；
- `folio.contract_drafts` / `public.input_drafts` 中指向该合同的已完成录入草稿；
- `folio.record_changes`、`folio.audit_logs` 与 `public.audit_events` 中关于该合同自身的创建/修改日志。

### 3.3 预检与删除冲突响应的服务端下游权限裁剪

Folio 编辑者未必同时开通 Pacta / Richer 模块授权，或仅拥有部分客户集团 / 本人及下属的数据范围。为防止越权泄露下游业务单据号与归组名称，服务端在返回 `blockers` 前执行**按调用方下游查看权限的分级裁剪（Fail-Closed）**：

1. **接口前置权限**：`GET /api/contracts/:id/delete-check` 与 `DELETE /api/contracts/:id` 统一要求调用方具备 Folio `records.edit` 与 `records.view` 能力（仅具备只读查看、无删除权限的账号不开放删除预检探测）。
2. **基础阻拦信息始终保留**：每条 `blocker` 始终向调用方返回 `{ category, label, count, summary }`（例如 `label: "Pacta 订单与制单履约"`、`count: 5`、`summary: "已关联 5 笔发运/制单批次（有效 4 笔、已取消 1 笔）"`），确保操作人明确知晓不可删除的业务原因与所属系统。
3. **明细标识（`references`：具体单据号 `PD-xxxxxx`、归组编号 `TD-xxxxxx` 与归组名称）按服务端实时核验的下游查看权限裁剪**：
   - **`child_contracts`（Folio 域内）**：调用方已通过 Folio `records.view` 校验，直接返回子合同 `{ code, title, statusLabel }`。
   - **`pacta_allocations` / `pacta_pending_unique_ref`（Pacta 域）**：
     - 服务端使用调用方当前会话向 PassAuth 请求 `GET /internal/passauth/module-access/pacta`（系统管理员 `actor.isPlatformAdmin` 直接放行；请求失败或返回 `403` 视为无 Pacta 访问权），并在同库只读核对 `pacta.user_profiles` 中该 `authUserId` 的有效权限（须含 `pacta.fulfillment.read`，且对每笔关联批次的 `customer_group_id` 具备 `pacta.customer_scope.all` 或命中 `customer_group_ids`）；
     - 仅对通过上述校验的批次返回 `PD-xxxxxx` 单据编号；未开通 Pacta 或不在该客户集团范围内的批次从 `references` 中剔除并计入 `redactedCount`（文案提示「共关联 5 笔批次，其中部分或全部单据不在当前账号 Pacta 查看范围内」）。
   - **Richer 7 类引用（`deal_grouped` 等管理会计域）**：
     - 服务端使用调用方会话向 PassAuth 请求 `GET /internal/passauth/module-access/richer`（获取开通状态与组织树下属 `subordinateAccountIds`；系统管理员直接放行），并在同库只读核对 `public.richer_profiles`（`status = 'active'`，且具备 `data.scope.global` 或目标归组/合同的 `owner_auth_user_id` 属于 `[actor.authUserId, ...subordinateAccountIds]`）；
     - 仅当调用方具备该记录的 Richer 查看权限时才返回归组名称与 `TD-xxxxxx` 编号；否则服务端隐去具体归组名称与编号，仅保留汇总笔数与阻拦类别说明。

---

## 4. 30 天可恢复期的跨应用隔离、查重与发号规则（回答待确认问题 1）

### 4.1 全站五应用显示与读写隔离矩阵

| 应用 / 模块 | 软删除期间（`status = 'deleted'`）行为 | 实现要点 |
|---|---|---|
| **Core DB 公共查询层** | `listFolioContracts`、`listPriceFreeFolioContracts`、`getFolioContract` **默认过滤 `c.status <> 'deleted'`**；仅当显式传入 `status: 'deleted'`（自动附加 `AND c.deleted_at > now() - interval '30 days'`）或清理器专用参数时才读取已删除行；`updateFolioContract`、`upsertFolioContractProductQuotas`、`upsertFolioContractFromRicher` 遇到 `deleted` 合同直接拒绝写入 | 源头默认关闭（Fail-Closed），且满 30 天的待清理记录在业务查询层立即不可见 |
| **Folio（资料）** | 常规列表（「正常」「归档」「全部」）均**隐藏**已删除合同；仅在合同目录状态筛选器显式切换至 **「已删除」** 视图时展示**未满 30 天**（`deleted_at > now() - interval '30 days'`）的回收站合同，支持只读查看详情、下载原件核对与点击「恢复合同」；其他合同的「前序合同」下拉及保存校验严格排除 `deleted` | 满 30 天那一刻起立即从回收站列表消失，杜绝超期误恢复 |
| **Pacta（合同履约）** | 100% 隐藏隔离：合同台账、待归组合同、制单台选合同、订单分配、跨合同拆分、FormDesk 导出自动匹配（`matchContractByRef`）、原件查重全部不可见；`/api/contract-editor/contracts/:id` 对 `deleted` 合同返回 `404` | `pactaBusinessStore.listDealsWorkspace` 增加 `COALESCE(fc.status, 'active') <> 'deleted'`；`ensureRicherLegalContractRow` 拒绝 `deleted` 合同 |
| **Richer（管理会计）** | 100% 隐藏隔离：合同台账、全局台账、经营分析全部过滤关联 `fc.status = 'deleted'` 的 `legal_contracts` 镜像；`syncFolioContractsToRicher` 跳过 `fc.status = 'deleted'`；`/api/contract-editor/contracts/:id` 返回 `404` | `postgresRepositoryHelpers.loadContracts` 增加 `NOT EXISTS (SELECT 1 FROM folio.contracts fc WHERE fc.id = lc.folio_contract_id AND fc.status = 'deleted')` |
| **FormDesk（制单）** | 100% 隐藏隔离：`loadCoreContracts` 原生限定 `WHERE c.status = 'active'`；将 `fetchCoreBootstrapVersion` 水位纳入活跃合同计数与 `MAX(updated_at)`，使软删除/恢复后制单端缓存即时刷新 | 无需改动 FormDesk 前端或本地 SQLite |
| **Stoka（计划）** | 100% 隐藏隔离：`listContractFulfillmentSummaries` 底层调用 `listPriceFreeFolioContracts`，天然排除 `deleted` | 零业务表改动 |

> **主数据完整性保证**：在 30 天可恢复期内，已删除合同仍通过外键关联我方主体、签约相对方、客户集团与产品（`folio.contract_parties` / `folio.contract_products`），确保未满 30 天恢复时所有关联主体与产品必定完整有效。

### 4.2 合同原件 SHA-256 查重与服务端裁剪规则

上传合同原件（`POST /api/contract-editor/attachments`）时的 SHA-256 查重在服务端按调用应用与账号权限严格裁剪，**绝不向 Pacta、Richer 或无查看权限账号返回已删除或超范围合同的 `id`、`code`、`title`**：

1. **底层查询 `findFolioContractByFileSha256(client, sha256, options?: { includeDeleted?: boolean })`**：
   - **`includeDeleted: false`（默认值）**：SQL 限定 `WHERE f.sha256 = $1 AND c.status IN ('active', 'archived') ORDER BY CASE WHEN c.status = 'active' THEN 0 ELSE 1 END, cf.sort_order ASC, c.created_at ASC LIMIT 1`——从 SQL 层完全排除所有已删除合同。
   - **`includeDeleted: true`（仅限 Folio 内部传参）**：SQL 限定 `WHERE f.sha256 = $1 AND (c.status IN ('active', 'archived') OR (c.status = 'deleted' AND c.deleted_at > now() - interval '30 days'))`，按 `active (0) -> archived (1) -> deleted (2)` 排序（已满 30 天待物理清理的记录同样排除）。
2. **三端服务端响应裁剪矩阵**：
   - **Pacta 上传接口**：固定调用 `findFolioContractByFileSha256(store.pool, sha256, { includeDeleted: false })`。
     - 若仅回收站存在同原件已删除合同：查询结果为 `null`，响应返回 `duplicateContract: null`（网络包内零已删除合同信息，完全符合下游 100% 隔离承诺，且不阻拦重录）；
     - 若命中 `active` / `archived` 合同：服务端进一步校验 `hasPactaPermission(actor, 'pacta.contracts.read') && store.canActorAccessCustomerGroup(actor, duplicate.customerGroupId)`——通过时返回 `duplicateContract: { id, code, title, status }`，超出该账号客户集团范围时仅返回 `duplicateContract: null, duplicateProtected: true`（提示「系统内已存在相同原件的有效合同（不在当前账号查看范围内）」而不泄露合同名称、编号或 ID）。
   - **Richer 上传接口**：固定调用 `findFolioContractByFileSha256(pool, sha256, { includeDeleted: false })`。
     - 对已删除合同同样返回 `duplicateContract: null`；
     - 对 `active` / `archived` 合同校验当前 `RicherActor` 的查看范围（`hasRicherGlobalScope(actor)` 或命中本人/下属负责范围），无查看权限时仅返回 `duplicateContract: null, duplicateProtected: true`。
   - **Folio 上传接口**：先校验 `repository.allowsCapability(actor, 'records.view')`：
     - 具备 `records.view` 时调用 `findFolioContractByFileSha256(repository.pool, sha256, { includeDeleted: true })`：命中未满 30 天的 `deleted` 合同时返回 `duplicateContract: { id, code, title, status: 'deleted' }`，前端提示「『已删除』回收站中存在相同原件的合同 `FC-xxxxxx`，可直接恢复，或继续保存为新合同」（不阻拦保存）；
     - 不具备 `records.view`（仅开通 `attachments.upload`）时，不返回任何合同 `id`、`code` 或 `title`。

### 4.3 `FC-xxxxxx` 编号占用、未调用序列边界与并发保证

1. **编号单调不复用原则**：
   - **30 天软删除期间**：原记录保留在 `folio.contracts` 中，原 `FC-xxxxxx` 编号锁定不变；未满 30 天恢复后原编号 100% 保持不变。
   - **满 30 天物理清理后**：**旧 `FC-xxxxxx` 编号永久退役、绝不重用**，后续新建合同继续递增分配新号，避免新合同与历史数据库备份中的已清理合同产生“同号不同合同”的审计混淆。
2. **未调用序列边界与并发安全协议（改造 `packages/trada-core-db/src/sequences.ts`）**：
   - **未调用初始态相等边界**：PostgreSQL 新建序列初始状态为 `last_value = 1, is_called = false`（此时下一次 `nextval` 返回 `1` 而非 `2`，即**已发出的最大序号水位 `effectiveAllocated` 为 `last_value - 1 = 0`**）；调用过或执行 `setval(..., val, true)` 后为 `is_called = true`（此时 `effectiveAllocated = last_value`，下一次 `nextval` 返回 `last_value + 1`）。因此统一定义序列当前已分配水位公式为：`effectiveAllocated = is_called ? last_value : (last_value - 1)`。
     - 当全新未调用序列（`effectiveAllocated = 0`）遇到表内已有 `FC-000001`（`maxVal = 1`）时：`1 > 0` 成立，执行 `setval(seq, 1, true)`，确保下一次 `nextval` 正确返回 `2`（`FC-000002`），消除撞号隐患；
     - 当全新未调用序列遇到空表（`maxVal = 0`）时：`0 > 0` 不成立，保持未调用状态，下一次 `nextval` 正常返回 `1`（`FC-000001`）；
     - 当末尾最大号合同（如 `FC-000199`）物理清理后表内最大号变为 `198`（而序列 `effectiveAllocated = 199`）时：`198 > 199` 不成立，绝不回拨序列，下一次 `nextval` 返回 `200`（`FC-000200`）。
   - **校准与正常发号之间的并发互斥保证**：
     - 在 `nextFolioCode(client, kind)` 与 `syncSequencesToMax(poolOrClient)` 中对同一 `sequenceName` 统一加同一把事务级咨询锁：
       `SELECT pg_advisory_xact_lock(hashtextextended('folio:seq:' || $1, 0))`；
     - `syncSequencesToMax` 按每个 `kind` 开启独立短事务：先获取该序列咨询锁 → 扫描当前事务快照下的表内 `maxVal` → 用单条原子 SQL 推进水位后立即 `COMMIT`：
       ```sql
       SELECT CASE
         WHEN $1::bigint > (CASE WHEN s.is_called THEN s.last_value ELSE s.last_value - 1 END)
         THEN setval($2::regclass, $1::bigint, true)
         ELSE (CASE WHEN s.is_called THEN s.last_value ELSE s.last_value - 1 END)
       END AS effective_watermark
       FROM public.folio_seq_fc s;
       ```
     - `nextFolioCode` 在业务建档事务内同样先获取 `folio:seq:${sequenceName}` 咨询锁再执行 `SELECT nextval(...)`：若并发建档先持锁，`syncSequencesToMax` 会等待建档事务提交（届时新合同 `code` 与序列 `last_value` 均已落盘一致）后再校准；若 `syncSequencesToMax` 先持锁，建档发号会等待微秒级校准提交后再取下一个递增号，彻底杜绝“读取旧水位后 `setval` 覆盖并发 `nextval`”的并发回退窗口。

---

## 5. 30 天到期自动物理清理与备份保留机制（回答待确认问题 2）

### 5.1 后台自动巡检机制选型

采用**应用内置定时巡检器 + PostgreSQL 事务级咨询锁**（与现行 `startPactaExportSyncWorker` 及 Richer `runPendingDocumentCleanup` 同构）：

1. **主清理入口（Folio 服务端）**：
   - 在 `backend/apps/folio/server/index.ts` 启动 `startExpiredContractPurgeWorker({ pool, storageDir, intervalMs: 3_600_000 })`（服务启动 30 秒后执行首次巡检，此后每 1 小时巡检一次，`timer.unref()` 不阻塞优雅退出）。
   - 巡检器查询 `WHERE status = 'deleted' AND deleted_at <= now() - interval '30 days' ORDER BY deleted_at ASC LIMIT 50`，每份到期合同在独立数据库事务内处理，并获取 `pg_advisory_xact_lock(hashtextextended('folio:expired-contract-purge:' || contractId, 0))` 保证多实例幂等安全。
2. **跨三端附件目录清理消费（Folio / Pacta / Richer）**：
   - Folio 在数据库清理事务提交后立即按 2.3 节互斥协议消费本端 `FOLIO_STORAGE_DIR` 清理任务；
   - Pacta 与 Richer 在服务启动及每小时定时巡检中调用同一核心库辅助函数 `consumeAppFileCleanupJobs`，在文件级咨询锁与实时引用核验保护下清理各自 `PACTA_STORAGE_DIR` / `RICHER_STORAGE_DIR` 下的零引用物理副本。

### 5.2 单份到期合同的原子物理清理拓扑流程

```mermaid
flowchart TD
    A["扫描到期合同 (status='deleted' 且 deleted_at <= now() - 30d)"] --> B["开启事务 + 文件/清理咨询锁 + SELECT FOR UPDATE SKIP LOCKED"]
    B --> C{"复核仍为 deleted、已满 30 天且全站 0 引用?"}
    C -- "任一条件不满足" --> D["中止物理删除、保留现场并输出脱敏告警"]
    C -- "确认满 30 天且 0 引用" --> E["1. 删除 Richer public 侧 1:1 初始空镜像树、关联草稿、幂等记录与对应审计"]
    E --> F["2. 收集附件列表后删除 Folio 合同主从表、已完成草稿与自身变更/审计记录"]
    F --> G["3. 对每个候选文件加文件级咨询锁并核查 5 处引用计数"]
    G --> H["4. 删除零引用 folio.files 并写入带唯一 job_id 的 folio.file_cleanup_jobs 后 COMMIT"]
    H --> I["5. 三端消费者持同一文件咨询锁复核 job_id 与实时 0 引用后安全删除各自磁盘文件"]
```

### 5.3 数据库各层清理明细与历史/审计边界

1. **Richer `public.*` 1:1 空镜像清理顺序**（针对 `lc.folio_contract_id = fc.id`）：
   - 记录关联文档 ID：`SELECT document_id FROM public.document_links WHERE linked_type = 'legal_contract' AND linked_id = lc.id` 及 `contract_revision_id` 关联文档；
   - 依次删除：`contract_document_heads` → `document_links (linked_type='legal_contract')` → `direct_costs` → `price_intervals` → `execution_bases` → `folio_reference_snapshots (owner_type='legal_contract_revision')` → `legal_contract_revision_products` → `legal_contract_products` → `contract_lines`；
   - 对关联 `public.documents`：加文件级咨询锁（2.3 节），仅当该文档不再被任何其他 `document_links`、`execution_bases`、`price_intervals`、`contract_legal_events`、`other_cost_entries`、`contract_amount_items` 引用时执行 `DELETE FROM public.documents` 并将其 `storage_key` 纳入清理任务；若仍被其他业务共享引用，仅将 `contract_revision_id` 置 `NULL`；
   - 删除 `legal_contract_revisions`；
   - 删除 `completed_resource_id = lc.id` 或 `target_id = lc.id` 的 `input_draft_requests`、`input_draft_attachments`（零引用文件入队清理）、`folio_reference_snapshots (owner_type='input_draft')`、`input_drafts`，以及 `idempotency_requests (resource_id = lc.id)`；
   - 删除 `public.audit_events WHERE target_type = 'legal_contract' AND target_id = lc.id`（及本次一并删除的孤立 `document` 对应审计行）；
   - 最后删除 `public.legal_contracts WHERE id = lc.id`。
2. **Pacta `pacta.*` 零删除保护**：
   - 因 3.1 节已将有效及已取消的全部 `pacta.contract_allocations` 纳入禁删保护，物理清理器**不执行任何针对 `pacta.*` 表的 `DELETE` 语句**；若出现异常数据残留，二次引用复核与数据库外键 `pacta_contract_allocations_folio_contract_id_fkey`（`NO ACTION`）双重拦截回滚，绝不抹除履约历史。
3. **Folio `folio.*` 主从表、草稿与变更/审计记录清理**：
   - 收集原件列表（`SELECT f.id, f.sha256, f.storage_key FROM folio.contract_files cf JOIN folio.files f ON f.id = cf.file_id WHERE cf.contract_id = fc.id`）；
   - 删除 `folio.contract_files`、`folio.contract_parties`、`folio.contract_products`；
   - 删除 `folio.contract_drafts WHERE completed_contract_id = fc.id`（清除草稿 `payload` JSONB 内的合同表单快照）；
   - **审计与变更历史边界**：
     - 软删除与未满 30 天恢复阶段：正常记录 `folio.record_changes`（`action = 'deleted' | 'restored'`）与 `folio.audit_logs`（`contract.soft_deleted` / `contract.restored`），便于 30 天内追溯操作人与时间；
     - **满 30 天自动物理清理阶段**：严格落实「30 天后自动清理，包括数据库内，只有数据库备份查找才有」，在同一事务内同步执行：
       - `DELETE FROM folio.record_changes WHERE kind = 'contracts' AND record_id = fc.id`
       - `DELETE FROM folio.record_revisions WHERE record_id = fc.id`
       - `DELETE FROM folio.audit_logs WHERE target_type = 'contracts' AND target_id = fc.id`
       确保物理清理提交后，PostgreSQL 内任何业务表与审计历史表均不残留该合同的编号、名称或条款快照，进程日志仅打印脱敏计数（`[folio-contract-purge] purgedCount=1`）。
   - 删除 `folio.contracts WHERE id = fc.id`。
4. **共享附件 5 处引用计数与加锁入队**：
   - 对收集到的每个 `folio.files` 行先获取 2.3 节 `acquireFileStorageLocks(client, f.storage_key, f.sha256)`，核查以下 5 处是否仍有存活引用：
     1. `folio.contract_files WHERE file_id = f.id`（其他存活或未满 30 天回收站合同共用原件）；
     2. `pacta.fulfillment_line_receipt_files WHERE file_id = f.id`（签收回单共用）；
     3. `folio.contract_drafts WHERE status = 'editing' AND payload::text LIKE '%' || f.id || '%'`（在编未提交合同草稿）；
     4. `public.documents WHERE storage_key = f.storage_key OR sha256 = f.sha256`（Richer 其他存活单据共用）；
     5. `public.input_draft_attachments WHERE storage_key = f.storage_key`（Richer 在编草稿共用）。
   - 仅当以上 5 处引用全部为 `0` 时，执行 `DELETE FROM folio.files WHERE id = f.id`，并生成新 `job_id` 写入 `folio.file_cleanup_jobs`。

### 5.4 宿主机日常备份保留配置落地（`trada_daily_keep: 7 → 60`）

- **现状配置**：宿主机 `/etc/shared-project-backup-policy.conf` 当前配置为 `trada_daily_keep=7`（保留最近 7 个可验证业务日快照），生命周期脚本 `trada/tooling/host-maintenance/project-backup-lifecycle.py` 原生校验合法范围为 `1..90` 天，底层采用 restic v2 块级去重仓库。
- **落地执行确定值**：功能上线部署时，运维步骤固定将 `/etc/shared-project-backup-policy.conf` 中的 `trada_daily_keep` 更新为 **`60`**（保留 `trada` 项目最近 60 个可验证业务日的每日快照，其他共享项目保留策略不变）。调整后：
  - 第 `0～30` 天（回收站可恢复期）：可在 Folio「已删除」视图直接一键恢复，同时存在于每日数据库备份中；
  - 第 `30` 天（自动物理清理）：数据库与三端附件目录彻底清除，库内零残留；
  - 第 `30～90` 天（物理清理后 60 个业务日内）：仅管理员可通过 restic 历史数据库备份快照定向提取查找。

---

## 6. 权限校验、行锁状态条件、API 契约与前端交互设计

### 6.1 权限口径

复用 Folio 现行细分能力与 PassAuth 只读模拟守卫：

- **查看未满 30 天的「已删除」回收站列表与只读详情**：登录且具备 Folio `records.view`；
- **查询删除预检（`GET /delete-check`）、执行软删除（`DELETE`）、执行 30 天内恢复（`POST /restore`）**：必须通过 `requireEditor(request)`（`actor.canEdit === true` 且非只读模拟会话）且同时具备 Folio `records.edit` 与 `records.view` 能力；被显式禁用 `records.edit` 或处于只读模拟会话时服务端强制返回 `403`。

### 6.2 Folio 后端接口契约与行锁状态/时间条件

在 `backend/apps/folio/server/createCoreApp.ts`、`capabilityPolicy.ts` 与 `postgresRepository.ts` 新增 3 个合同生命周期接口，并扩展 `/api/bootstrap`：

1. **`GET /api/contracts/:id/delete-check`**（所需能力：`requireEditor` + `records.edit` + `records.view`）
   - 先核查目标合同存在且未超过 30 天清理线，调用 `inspectFolioContractReferences` 后经 3.3 节 `redactContractReferenceBlockers` 按当前操作人下游查看权限裁剪明细；
   - 响应 `200 OK`（虚构样例）：
     ```json
     {
       "deletable": false,
       "contract": { "id": "contract-demo-102", "code": "FC-000102", "title": "示例历史迁入采购合同", "status": "active" },
       "retentionDays": 30,
       "blockers": [
         {
           "category": "pacta_allocations",
           "label": "Pacta 订单与制单履约",
           "count": 5,
           "summary": "已关联 5 笔发运/制单批次（有效 4 笔、已取消历史 1 笔）",
           "references": [
             { "code": "PD-000901", "status": "有效" },
             { "code": "PD-000902", "status": "已取消" }
           ],
           "redactedCount": 0
         }
       ]
     }
     ```
2. **`DELETE /api/contracts/:id`**（所需能力：`requireEditor` + `records.edit` + `records.view`）
   - 请求体（可选）：`{ "expectedVersion": 1 }`；
   - 服务端开启事务并执行 `SELECT *, (deleted_at + interval '30 days') AS purge_at, (deleted_at <= now() - interval '30 days') AS is_expired FROM folio.contracts WHERE id = $1 FOR UPDATE`，持有排他行锁后按严格状态与时间分支处理：
     - **行不存在**：返回 `404 Not Found`（`合同不存在`）；
     - **当前已是 `status === 'deleted'` 且 `is_expired === true`（`deleted_at <= now() - interval '30 days'`）**：返回 `410 Gone`（`合同删除已满 30 天，已进入自动清理队列`），**绝不修改 `deleted_at` 或 `pre_delete_status`**；
     - **当前已是 `status === 'deleted'` 且 `is_expired === false`（未满 30 天的重复/重试请求）**：**幂等返回 `200 OK`**，原样返回既有 `{ record, deletedAt: existing.deleted_at, purgeAt: existing.purge_at, alreadyDeleted: true }`——**绝不重置 `deleted_at`（严格保留首次删除产生的 30 天截止时间）、绝不改写 `pre_delete_status`（保持原有的 `'active'` 或 `'archived'`）、不递增 `version`、不重复写审计日志**；
     - **当前为 `status IN ('active', 'archived')`**：
       1. 若传入了 `expectedVersion` 且 `existing.version !== expectedVersion`，返回 `409 Conflict`（`合同已被其他人修改，请刷新后重试`）；
       2. 在同一行锁事务内执行 `inspectFolioContractReferences(client, id)`：若 `!deletable`，回滚并返回 `409 Conflict`（携带经 3.3 节权限裁剪后的 `{ message, blockers }`）；
       3. 若无任何业务引用，执行带状态卫兵的更新：
          ```sql
          UPDATE folio.contracts
          SET status = 'deleted',
              pre_delete_status = status,
              deleted_at = now(),
              deleted_by_auth_user_id = $2,
              deleted_by_display_name = $3,
              version = version + 1,
              updated_at = now()
          WHERE id = $1 AND status IN ('active', 'archived')
          RETURNING deleted_at, (deleted_at + interval '30 days') AS purge_at, version;
          ```
       4. 写入 `folio.record_changes`（`action = 'deleted'`）与 `folio.audit_logs`（`contract.soft_deleted`），提交事务并返回 `{ record, deletedAt, purgeAt, alreadyDeleted: false }`。
3. **`POST /api/contracts/:id/restore`**（所需能力：`requireEditor` + `records.edit` + `records.view`）
   - 服务端开启事务并执行 `SELECT *, (deleted_at <= now() - interval '30 days') AS is_expired FROM folio.contracts WHERE id = $1 FOR UPDATE`，持有排他行锁后按严格状态与时间分支处理：
     - **行不存在**：返回 `404 Not Found`（`合同不存在或已到期彻底清理`）；
     - **当前已是 `status IN ('active', 'archived')`（重复点击/幂等重试）**：**幂等返回 `200 OK`**，直接返回当前 `{ record, alreadyRestored: true }`，不递增 `version`、不重复写日志；
     - **当前是 `status === 'deleted'` 但 `is_expired === true`（`deleted_at <= now() - interval '30 days'`，即已满 30 天而每小时清理任务尚未运行）**：**严格拒绝恢复，返回 `410 Gone`**（`合同删除已满 30 天，无法恢复`）；
     - **当前是 `status === 'deleted'` 且 `is_expired === false`（`deleted_at > now() - interval '30 days'`，未满 30 天）**：执行带时间条件卫兵的更新：
       ```sql
       UPDATE folio.contracts
       SET status = pre_delete_status,
           deleted_at = NULL,
           deleted_by_auth_user_id = NULL,
           deleted_by_display_name = NULL,
           pre_delete_status = NULL,
           version = version + 1,
           updated_at = now()
       WHERE id = $1
         AND status = 'deleted'
         AND deleted_at > now() - interval '30 days'
       RETURNING status, version, updated_at;
       ```
       写入 `folio.record_changes`（`action = 'restored'`）与 `folio.audit_logs`（`contract.restored`），提交事务并返回恢复后的 `{ record, alreadyRestored: false }`。
4. **`GET /api/bootstrap` 与详情读取边界**：
   - Folio `repository.listRecords()` 仅将 `status = 'active' | 'archived'` 及 **`status = 'deleted' AND deleted_at > now() - interval '30 days'`** 的合同纳入返回列表（`availability: 'deleted'`，携带 `deletedAt`、`purgeAt`、`deletedByDisplayName`、`preDeleteStatus`）；已满 30 天待物理清理的合同在 `listRecords`、`getRecord` 与 `/api/contract-editor/contracts/:id` 中统一按 `404` 隐藏；`getBootstrapWatermark()` 同步纳入活跃/回收站合同水位。

### 6.3 前端界面与交互体验（Folio + 共享组件）

1. **Folio 合同页状态筛选器（`folioTable.ts` + `FolioCatalogTable.tsx`）**：
   - 非合同资料页维持现行 `正常 / 归档`（及不限「全部」）；
   - **合同（`contracts`）目录**：状态下拉提供 **`正常`（默认）/ `归档` / `已删除`**（当存在未满 30 天的已删除合同时显示计数如 `已删除 (2)`）；选「全部」时仅展示 `正常 + 归档`，**仅显式选择「已删除」时进入回收站列表**。
   - 在「已删除」列表下，「资料状态」列显示 `已删除（剩 N 天）`，操作列按钮对有编辑权限者显示 **「恢复」**（只读权限者显示「查看」）。
2. **表格行右键菜单（复用 `@trada/ui/contextMenu`）**：
   - 正常/归档行：`编辑合同`（或 `查看合同`）、`删除合同`（危险态，`canEdit && records.edit` 可见）；
   - 已删除行：`查看详情`、`恢复合同`（`canEdit && records.edit` 可见）。
3. **合同编辑弹窗（`ContractEditorModal.tsx`）**：
   - 新增可选回调属性（仅 Folio 宿主传入，不影响 Pacta/Richer 调用方）：`onRequestDelete?: (contract) => void`、`onRequestRestore?: (contract) => void`、`deletedInfo?: { deletedAt: string; purgeAt: string; deletedBy?: string | null } | null`；
   - **未删除合同（Folio 编辑态）**：底部操作栏左侧放置危险态按钮 **「删除合同」**；
     - 点击后调用 `GET /api/contracts/:id/delete-check`：
       - **不可删**：弹出「无法删除合同」提示框，逐项展示经服务端权限裁剪后的 `blockers` 汇总与可见单据明细，并提示「已被业务使用的合同请将资料状态改为『归档』」（若唯一阻拦项为回收站内的子合同，同步提示可恢复子合同解除前序关联后再删）；
       - **可删除**：弹出二次确认框，明确说明「删除后将在全站隐藏，30 天内可在 Folio『合同 → 已删除』中恢复；满 30 天即不可恢复并将自动从数据库与附件目录彻底清理（仅保留在最近 60 天的历史数据库备份中）」，确认后调用 `DELETE /api/contracts/:id`。
   - **已删除合同（Folio 查看态）**：弹窗顶部展示提示条「该合同已于 YYYY-MM-DD 删除，将于 YYYY-MM-DD 截止恢复并自动彻底清理」，表单全部只读（允许预览/下载原件核对），底部提供主操作按钮 **「恢复合同」**。

---

## 7. 后续落地实施文件清单与验证矩阵

### 7.1 涉及改动模块与配置清单

| 层级 | 文件 / 配置路径 | 改动职责 |
|---|---|---|
| 核心库 Schema 与序列 | `packages/trada-core-db/src/schema.ts`<br>`packages/trada-core-db/src/sequences.ts` | `folio.contracts` 新增软删除四列与 `chk_folio_contracts_deleted_state` 联合强约束、局部索引；新增带 `job_id` 的 `folio.file_cleanup_jobs`；修复 `syncSequencesToMax` 未调用序列相等边界（`is_called`）并与 `nextFolioCode` 加同键事务咨询锁 |
| 核心库合同生命周期与附件互斥 | `packages/trada-core-db/src/contracts.ts`<br>`packages/trada-core-db/src/contractDeletion.ts`（新建并登记至 `trada/tooling/scripts/path-ownership.mjs`）<br>`packages/trada-core-db/src/index.ts` | 默认过滤 `deleted`；`createFolioContract` / `updateFolioContract` 禁止将 `deleted` 合同设为前序合同；`findFolioContractByFileSha256` 支持 `includeDeleted` 开关与 30 天窗口过滤；`saveAndUpsertFolioFile` 与 `consumeAppFileCleanupJobs` 通过文件级咨询锁 + `job_id` + 实时引用核验实现上传与删盘严格互斥；实现 `inspectFolioContractReferences`（含全状态子合同与已取消 Pacta 分配）、下游权限裁剪辅助函数、`softDeleteFolioContract`、`restoreFolioContract`、`purgeExpiredDeletedContracts` |
| Folio 后端 | `backend/apps/folio/server/capabilityPolicy.ts`<br>`backend/apps/folio/server/postgresRepository.ts`<br>`backend/apps/folio/server/createCoreApp.ts`<br>`backend/apps/folio/server/registerContractEditorRoutes.ts`<br>`backend/apps/folio/server/index.ts` | 开放 `GET /delete-check`、`DELETE /contracts/:id`、`POST /contracts/:id/restore`（强制行锁与 30 天时间卫兵，接入 PassAuth 下游权限核验裁剪 `blockers`）；上传原件按 `records.view` 裁剪 `duplicateContract`；挂载每小时到期物理清理 Worker |
| Pacta 后端 | `backend/apps/pacta/server/pactaBusinessStore.ts`<br>`backend/apps/pacta/server/pactaStore.ts`<br>`backend/apps/pacta/server/registerContractEditorRoutes.ts`<br>`backend/apps/pacta/server/index.ts` | 台账与编辑器过滤/拦截 `deleted` 合同；原件上传查重固定 `includeDeleted: false` 并按客户集团权限裁剪 `duplicateContract`；全部附件写入走 `saveAndUpsertFolioFile`；挂载 Pacta 附件目录清理消费循环 |
| Richer 后端 | `backend/apps/richer/server/folioContractSync.ts`<br>`backend/apps/richer/server/postgresRepositoryHelpers.ts`<br>`backend/apps/richer/server/postgresContracts.ts`<br>`backend/apps/richer/server/registerContractEditorRoutes.ts`<br>`backend/apps/richer/server/documentCleanup.ts`<br>`backend/apps/richer/server/index.ts` | 同步与查询过滤 `deleted` 合同；收口旧 `repo_deleteLegalContract` 防删后复活；原件上传查重固定 `includeDeleted: false` 并按 Richer 数据范围裁剪 `duplicateContract`；接入 `saveAndUpsertFolioFile` 与 `consumeAppFileCleanupJobs` |
| FormDesk 后端 | `backend/apps/formdesk/server/coreFolioReader.ts` | `fetchCoreBootstrapVersion` 水位纳入活跃合同数与 `updated_at`，确保软删除/恢复后缓存即时刷新 |
| 共享与 Folio 前端 | `frontend/integrations/folioCatalog/api.ts`<br>`frontend/integrations/folioCatalog/folioTable.ts`<br>`frontend/integrations/folioCatalog/FolioCatalogTable.tsx`<br>`frontend/integrations/folioCatalog/FolioCatalogWorkspace.tsx`<br>`frontend/integrations/contractEntry/ContractEditorModal.tsx`<br>`frontend/integrations/contractEntry/ContractEntryForm.tsx`<br>`frontend/apps/folio/src/App.tsx` | 合同目录 `正常 / 归档 / 已删除` 筛选、行右键菜单、详情弹窗「删除合同」预检与二次确认、已删除只读预览与「恢复合同」、Folio 端 SHA-256 命中回收站合同提示 |
| 业务文档与宿主机备份配置 | `docs/domain/folio-rules.md`<br>宿主机 `/etc/shared-project-backup-policy.conf` | 同步更新 Folio 业务规则文档；上线部署时将宿主机 `trada_daily_keep` 由 `7` 更新为已确认的目标值 **`60`** |

### 7.2 必测回归验证矩阵

1. **行锁幂等与 30 天硬截止验证**：
   - 对同一合同重复调用 `DELETE`：断言返回 `200` 且 `deleted_at`、`purge_at`、`pre_delete_status`（`'active'` 或 `'archived'`）、`version` 保持首次删除值不变，绝不延长 30 天期限或触发 `pre_delete_status = 'deleted'` 约束错误；
   - 将 `deleted_at` 设为 `now() - interval '30 days'`（模拟满 30 天但每小时清理器尚未运行）：断言 Folio 回收站列表立即隐藏该合同，`POST /restore` 与重复 `DELETE` 均返回 `410 Gone` 拒绝操作。
2. **全量业务引用阻拦验证（含已取消分配与回收站子合同）**：
   - 构造 `allocation_status = 'cancelled'` 的分配行，以及 `fulfillment_status = 'cancelled'` 但分配未取消的批次行：断言预检与 `DELETE` 均阻拦删除并报告有效/已取消笔数，且物理清理器从不删除 `pacta.contract_allocations`；
   - 构造子合同处于 `active`、`archived` 及 `deleted`（已入回收站）三种状态：断言父合同均被 `child_contracts` 阻拦删除并标明子合同状态；断言新建或修改合同时将 `deleted` 合同选为 `parentContractId` 被服务端拒绝。
3. **服务端下游权限裁剪与跨端查重隔离验证**：
   - 在 Pacta、Richer 上传与回收站已删除合同同 SHA-256 的原件：断言 HTTP 响应体 `duplicateContract` 为 `null`（不含任何已删除合同的 `id`、`code`、`title`）；命中超数据范围的有效合同时亦不泄露名称与 ID；
   - 使用未开通 Pacta/Richer 或无对应客户集团/归组权限的 Folio 编辑账号调用 `GET /delete-check` 与 `DELETE`：断言返回阻拦类别与汇总笔数，但响应体中服务端已隐去无权查看的 `PD-xxxxxx` 单据号与 `TD-xxxxxx` 归组名称/编号，且全程不含任何单价、金额或毛利。
4. **附件重传与异步清理队列并发互斥验证**：
   - 构造合同到期物理清理提交（生成 `folio.file_cleanup_jobs` 待消费任务）后、三端消费者运行前，在任一端重新上传同一 `${sha256}${ext}` 原件建新合同，随后运行三端清理消费者：断言旧 `job_id` 被撤销/拦截，新合同在三端磁盘的原件字节完整可读、零误删。
5. **序列未调用边界、并发发号与防回退验证**：
   - 在全新未调用序列（`last_value = 1, is_called = false`）下预置 `FC-000001` 后运行 `syncSequencesToMax()`：断言下一次 `nextFolioCode` 返回 `FC-000002` 而非撞号返回 `FC-000001`；
   - 并发执行 `nextFolioCode` 与 `syncSequencesToMax()`，以及物理清理最大号合同后重启服务运行 `syncSequencesToMax()`：断言序列严格单调递增、零重号、零回拨。
6. **满 30 天自动物理清理与宿主机 60 天备份核验**：
   - 未满 30 天运行清理器分毫无损；满 30 天运行清理器后，`folio.contracts`、关联子表、已完成草稿、`folio.record_changes`、`folio.record_revisions`、`folio.audit_logs`、Richer 1:1 空镜像树与对应 `audit_events` 及独占磁盘附件全部清零，与其他存活业务共用 SHA-256 的附件保留不删；
   - 上线后核验宿主机 `/etc/shared-project-backup-policy.conf` 中 `trada_daily_keep=60` 生效且 `project-backup-lifecycle.py` 校验通过。
