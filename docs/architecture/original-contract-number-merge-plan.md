# 从数据库层将「合同原编号」合入「合同名称」的影响调研与迁移方案

## 一、核心结论与风险直判

1. **数据库键约束结论：可彻底合入，无外键或唯一键硬阻塞**
   - 核心库 `folio.contracts`（`packages/trada-core-db/src/schema.ts:109-176`）仅在 `id`（UUID 主键）和 `code`（`FC-xxxxxx` 系统编号，`UNIQUE`）上建有唯一约束；`original_contract_number` 既无外键指向它，也无 `UNIQUE` 唯一索引。
   - Pacta 合同分摊（`pacta.contract_allocations.folio_contract_id`）、Richer 1:1 合同映射（`public.legal_contracts.folio_contract_id`）与 Stoka 订单投影均通过 UUID 主键关联，删去 `original_contract_number` 不会破坏任何外键引用关系。
2. **业务链路结论：`original_contract_number` 绝非纯展示字段，合入时须同步收口 5 条业务链路**
   - 代码逐行核查确认，若仅把数据库里的原编号拼进 `title` 并让原读取处简单回退到系统编号 `FC-xxxxxx`，会直接引发两类线上业务故障：
     1. **对外《提货委托书》印错合同号**：制单台导出的《提货委托书（汽车自提）》左下角「关联上游采购合同编号」及《送货单》「下游销售合同编号」会印出内部流水号 `FC-000015`，而上游工厂/港口仓门卫只认双方签署的纸面合同号（如 `2026112003`），会导致司机提货受阻。
     2. **派车文字识别与 Pacta 订单自动核销断链**：业务员在微信/飞书派车单粘贴 `合同号：2026112003` 或从 FormDesk 导出 PDF 同步至 Pacta 时，现有匹配器只比对 `original_contract_number` 和 `code`（不比对 `title`），所有填真实合同号的单据都会 100% 掉入「待归属单据」而无法自动扣减合同余量。
   - 此外还需同步衔接 **Richer 管理会计主标识对齐**、**千问 AI 合同识别双字段回填** 以及 **Stoka 客户订单归属合同展示**。本文第三节给出了不加新表新列、一次收口的极简衔接设计。
3. **数据库迁移结论：强烈推荐「先合入清零并切全栈代码，稳态后再物理删列」两步走**
   - Trada 全量发布器（`docs/runbooks/scoped-release.md:76-78`）在健康检查失败时**只自动回退服务进程与容器镜像、不自动还原业务数据库**。若在同一发布批次直接 `DROP COLUMN original_contract_number`，一旦任一后端探活波动触发自动回退，旧版 FormDesk、Pacta、Richer、Folio、Stoka 的 SQL 均显式 `SELECT original_contract_number`，回退后会全线报 `42703 column does not exist` 500 错误。
   - 采用第 1 步「合入 `title` + 写入 `folio.record_changes` 前后快照 + 将 `original_contract_number` 置 `NULL` + 全栈代码彻底停读停写该列」，即使极端回退旧代码也既不报错、界面也不会再次双行拼接；上线稳态后第 2 步物理 `DROP COLUMN` 即可零风险收官。
4. **两处前置实测补充与勘误**
   - **范围补充**：除任务说明列出的 `@trada/core-db` 与 5 个子应用外，还涉及共享前端组件 `frontend/integrations/contractEntry`（含云端草稿表 `folio.contract_drafts.payload` JSON）、`frontend/integrations/folioCatalog` 以及制单领域包 `packages/formdesk-domain` + `frontend/integrations/logisticsDocumentPreview`。
   - **文档勘误**：`docs/user/stoka-user-guide.md:171` 仍写有“Stoka 读取合同原编号和合同关联的唯一客户集团”，但实测 Stoka 迁移 `0061_peaceful_psylocke.sql:24-29` 早已下线飞书多维表订单同步；当前 Stoka 仅在客户订单页展示与搜索合同，不参与任何库存/计划/缺口计算，实施时顺手清理该句过期文档即可。

---

## 二、存量数据四类形态盘点与合入规则（回应待明确问题 1）

### 2.1 存量合同数据的历史成因

综合代码库历史归并逻辑与线上实测记录（#172、#188、#270、#312），`folio.contracts` 存量行的 `title` 与 `original_contract_number` 来自四条写入路径：
1. **FormDesk 合同收拢（`packages/trada-core-db/src/formdeskConsolidation.ts:2143`）**：当旧制单表 `description` 为空时，自动生成了 `title = "采购合同 2026101203"` 且同时写入 `original_contract_number = "2026101203"`（如线上 `FC-000005`～`FC-000012`），导致 Folio 列表再次拼接出 `采购合同 2026101203 (2026101203)`。
2. **Richer 历史合同归并（`packages/trada-core-db/src/migration.ts:435-446`、`richerContractSimplification.ts:406-418`）**：有主件 PDF 时取去扩展名文件名作 `title`，框架合同占位符 `"0"` / `"1"` 已清洗为 `original_contract_number = null`（如 `FC-000003`、`FC-000004`）。
3. **共享合同编辑器手工/AI 录入（`frontend/integrations/contractEntry/ContractEntryForm.tsx:314, 691, 1020`）**：上传附件自动带入文件名作 `title`，或人工分别填写 `title` 与 `original_contract_number`。
4. **人工录入笔误导致不一致（线上真实案例 `FC-000014`，见 #312）**：李子钊录入时 `title` 填了 `"采购合同2026112003"`，`original_contract_number` 手误打反为 `"2026110203"`（6 分钟后重录了正确的 `FC-000015`：`original_contract_number = "2026112003"`）。

### 2.2 四类存量记录判定与合入规则

定义归一化包含判定 `containsNormalized(title, orig)`：对两端做 `NFKC` 标准化、去全部空白与外层括号后转小写，判断 `normTitle.includes(normOrig)`。

| 存量分类 | 判定条件 | 典型真实样例（迁移前） | 合入后 `title` 结果 | 规则说明 |
|---|---|---|---|---|
| **类型 A：名称已含原编号（或原编号为空）** | `orig` 为空，或 `containsNormalized(title, orig) === true` | `title`: `"采购合同 2026101203"`<br>`orig`: `"2026101203"`（`FC-000005`～`12`） | `"采购合同 2026101203"` | **原样保留 `title` 不变**，绝不重复追加。 |
| **类型 B：名称未含原编号，且名称无冲突编号串** | `title` 与 `orig` 均非空、未包含，且 `title` 内不含其他 ≥6 位连续字母数字编号串 | `title`: `"爱味客采购合同"`<br>`orig`: `"2026110502"` | `"爱味客采购合同 2026110502"` | **以单个半角空格拼接 `${title.trim()} ${orig.trim()}`**（与存量 `FC-000005` 风格统一，不套圆括号；超出 200 字符上限时保留完整编号并截断前缀描述）。 |
| **类型 C：名称已含另一段编号且与原编号不一致** | `title` 与 `orig` 均非空、未包含，且 `title` 已含 ≥6 位字母数字编号串（如 `/[A-Za-z0-9]{6,}/`） | `FC-000014`：<br>`title`: `"采购合同2026112003"`<br>`orig`: `"2026110203"` | 预检高亮确认：<br>① 已知笔误单保留 `"采购合同2026112003"`（或直接归档重复错单）；<br>② 未单独排除项默认拼为 `"采购合同2026112003 2026110203"` 交业务员自改 | 迁移脚本 `--dry-run` **单独列出全部类型 C 记录**供执行前肉眼一眼拍板；默认兜底**不静默丢弃非空字段**，同时将原始值写入 `folio.record_changes` 审计表备查。 |
| **类型 D：合同名称为空，仅有原编号（或两者均空）** | `title.trim() === ''` | `title`: `""`<br>`orig`: `"XS-2026-01"` | `"XS-2026-01"`（若 `orig` 也空则兜底为 `code` 如 `"FC-000016"`） | **直接以 `orig.trim()` 作为 `title`**，不强加系统拼凑前缀，保证“纯粹是用户录入的内容”。 |

### 2.3 同一事务需一并对齐的两处伴随存储

1. **云端未提交合同草稿 `folio.contract_drafts`（`packages/trada-core-db/src/contracts.ts:1564-1692`）**
   - 对 `status = 'editing'` 的草稿行，按上述完全相同的规则将 `payload->>'originalContractNumber'` 合入 `payload->>'title'` 及表级 `title` 列，并删去 JSON 内的 `originalContractNumber` 键，避免业务员后续继续编辑旧草稿时丢失已填的原编号。
2. **Richer 1:1 合同镜像表 `public.legal_contracts`（`backend/apps/richer/server/folioContractSync.ts:613, 753`）**
   - 合入完成后同事务同步刷新已绑定 `folio_contract_id` 的 `legal_contracts.title = fc.title`；对于尚未锁定已确认结算单（`settlement_periods.status <> 'confirmed'`）且非已终止的记录，同步将 `legal_contracts.contract_number` 对齐为 `fc.title`（详见 3.4 节）。

### 2.4 迁移前只读全表预检 SQL（本机与线上通用，零副作用）

由于全库合同总数极小（数十条量级），正式执行迁移前先跑一条只读 SQL 即可全盘看清每一条记录的合入前后对比：

```sql
WITH classified AS (
  SELECT
    code,
    status,
    title AS title_before,
    original_contract_number AS orig_before,
    regexp_replace(lower(coalesce(title, '')), '[\s()（）]+', '', 'g') AS norm_title,
    regexp_replace(lower(coalesce(btrim(original_contract_number), '')), '[\s()（）]+', '', 'g') AS norm_orig
  FROM folio.contracts
)
SELECT
  code,
  status,
  CASE
    WHEN norm_orig = '' THEN 'A_无原编号_保持不变'
    WHEN norm_title = '' THEN 'D_名称为空_直接取原编号'
    WHEN position(norm_orig IN norm_title) > 0 THEN 'A_名称已含原编号_保持不变'
    WHEN title_before ~ '[A-Za-z0-9]{6,}' THEN 'C_疑似编号不一致_人工核对'
    ELSE 'B_名称未含原编号_空格拼接'
  END AS merge_category,
  title_before,
  orig_before,
  CASE
    WHEN norm_orig = '' THEN btrim(title_before)
    WHEN norm_title = '' THEN btrim(orig_before)
    WHEN position(norm_orig IN norm_title) > 0 THEN btrim(title_before)
    ELSE btrim(title_before) || ' ' || btrim(orig_before)
  END AS title_after_preview
FROM classified
ORDER BY code ASC;
```

---

## 三、跨底座与五子应用影响面及衔接方案（回应待明确问题 2）

### 3.1 跨应用数据流向与改造衔接全景图

```mermaid
flowchart LR
  Entry["合同录入 contractEntry + 千问 AI 识别"] --> Core["Core PG folio.contracts (code: FC-xxxxxx + title: 合同名称)"]
  Core --> Folio["Folio 资料库 & 内嵌目录: 纯展示 title"]
  Core --> PactaLedger["Pacta 合同台账 & 详情: 单行展示 title"]
  Core --> Draft["FormDesk & Pacta 制单台: 选单与《提货委托书》纸面印号"]
  Draft --> Sync["PDF 导出同步 & 待归属匹配: code / title / 唯一编号段"]
  Core --> Richer["Richer 管理会计: 1:1 同步 title 与 contract_number"]
  Core --> Stoka["Stoka 客户订单页: 销售合同展示 title + FC 编号"]
```

### 3.2 各库唯一键、外键与匹配角色核查表

| 模块 / 存储 | 是否外键 / 唯一键 | 当前实际承担的职责 | 移除 `original_contract_number` 后的衔接方式 |
|---|---|---|---|
| **Core PG `folio.contracts`** | 否（无索引、无唯一约束） | 存纸面原合同号；`listFolioContracts` 关键词搜索 | 合入 `title`，搜索 `code / title / notes` 即可完全覆盖 |
| **Folio（资料）** | 否（`catalog.ts` 选填文本） | 列表拼成 `${合同名称} (${合同原编号})`；通用表单字段 | 删去 `合同原编号` 目录字段与前端括号拼接，纯展示 `合同名称` |
| **FormDesk（制单）** | Core PG 否；仅冻结离线 SQLite 回退表有 `UNIQUE` | ① 填充 `ContractRecord.contractNumber`；② 制单下拉选值 `value`；③ **印上《提货委托书》/《送货单》纸面**；④ 派车文字识别匹配；⑤ 导出必填门禁 | 下拉文案去重并防同名冲突；纸面印号按 3.3.1 拍板规则回填；离线 SQLite 回退表仅保留给纯本地测试不动 |
| **Pacta（合同履约）** | 否（分摊表 `pacta.contract_allocations` 绑 `folio_contract_id` UUID） | ① 台账双行展示与复制；② 制单草稿带出纸面合同号；③ **FormDesk 导出入库、`auto_rematch`、待归属打分、Excel 批量录单匹配** | 台账改单行纯 `title`；匹配函数升级为“`code` 全等 → `title` 全等 → `title` 词边界唯一包含编号段”（3.3.2） |
| **Richer（管理会计）** | 否（`0035` 迁移已删旧唯一索引，现靠 `folio_contract_id` 1:1 唯一绑定） | ① `folioContractSync` 将 `orig || code` 写入非空列 `legal_contracts.contract_number`；② 全站 20+ 处结算单/提醒/报表主标识；③ 千问 AI 识别输出 `contractTitle` + `contractNumber` | `legal_contracts` **不删列**，同步层令 `contract_number = title || code`（校验放宽至 200 字符）；AI「全部填入」合并双字段至 `title` |
| **Stoka（计划）** | 否（额度归集走 `folioContractId` UUID） | 仅 `CustomerOrdersPage.tsx` 订单明细列、展开子表、搜索与 CSV 导出展示销售合同号 | `saleContractAllocations` 补返 `fc.title` 替代 `originalContractNumber`，防止展示与导出退化为 `FC-000001` |
| **Seal（用印）** | 无关 | 仅读 `folio.signing_assets`，零处引用 `folio.contracts` | **零改动** |

### 3.3 五大关键业务链路的具体衔接设计

#### 3.3.1 FormDesk & Pacta《提货委托书》/《送货单》纸面印号与下拉选单
- **现状痛点**：
  - `backend/apps/formdesk/server/coreFolioReader.ts:283` 与 `backend/apps/pacta/server/pactaStore.ts:2719`、`frontend/apps/pacta/src/draftLaunch.ts:67` 均将 `ContractRecord.contractNumber` 设为 `original_contract_number || code`。
  - FormDesk `useDraftWorkbench.tsx:339-343` 直接把 `contract.contractNumber` 作为 `<SelectField>` 的 `value` 写入 `draft.upstreamContractNumber`，并由 `documentHtml.ts:123-124` 印到《提货委托书》「关联上游采购合同编号」栏（以及《送货单》「下游销售合同编号」栏）。
- **改造方案**：
  1. **防同名覆盖与下拉去重**：
     - `draftChoicePresentation.ts:14-18` 下拉标签改为：若 `description`（`title`）已包含 `contractNumber` 则只展示 `${title}（${folioCode}）`，不再拼出 `采购合同 2026101203（采购合同 2026101203）`。
     - 当存在两份同名有效合同时，尾缀带上 `folioCode`（`FC-xxxxxx`）确保 FormDesk 下拉 `value` 唯一不互串。
  2. **纸面「合同编号」回填策略（两套互斥选项供拍板，详见第六节决策 1）**：
     - **方案 1A（推荐 · 自动提取干净编号段，兼顾纯名称）**：提供共享纯函数 `resolvePrintableContractRef(title, code)`——若 `title` 中含有明确的合同编号 token（如从 `"采购合同 2026112003"` 提取 `"2026112003"`、从 `"购销协议 XS-2026-01"` 提取 `"XS-2026-01"`，排除纯年份如 `2026年` 或规格如 `10kg`），自动将该干净编号填入《提货委托书》/《送货单》纸面；若 `title` 为纯中文（如 `"星双耀年度框架协议"`）或业务员本来就只填了 `"2026112003"`，则原样填入 `title.trim() || code`，且纸面保持点击直接手改能力。这样对外提货单依然印出干净的 `2026112003`，上游仓库核验零摩擦。
     - **方案 1B（极简直填）**：不做提取，选中合同后直接将 `title.trim() || code` 原样填入纸面「合同编号」栏；若业务员希望提货单只印号码，则将合同名称直接维护为纯合同号或在纸面手改。

#### 3.3.2 派车文字识别与 Pacta 订单自动归属核销（`pacta.ts` / `pactaStore.ts` / `autoFill.ts` / `batchOrderModel.ts`）
- **现状痛点**：
  - `packages/trada-core-db/src/pacta.ts:1737-1741`（FormDesk 导出同步）、`backend/apps/pacta/server/pactaStore.ts:2286-2289, 2430-2433`（待归属推荐与一键重匹配）仅判断 `normalizeContractNumberForMatch(c.originalContractNumber) === norm || normalizeContractNumberForMatch(c.code) === norm`。
  - `packages/formdesk-domain/src/intake.ts:455` 从派车原文 `"合同号：2026112003"` 提取出 `"2026112003"`，若合同 `title` 为 `"采购合同 2026112003"`，简单全等比较会失配。
- **改造方案（统一收敛为 `@trada/core-db` / `@trada/formdesk-domain` 确定性唯一匹配函数）**：
  - 按优先级分三档在同方向激活合同中查找，**仅当某档唯一命中 1 份合同时采纳**（命中 >1 份仍返回 `'命中多份合同候选'` 进入待归属人工确认，绝不误扣余量）：
    1. **第 1 档（系统编号全等）**：`normalizeContractNumberForMatch(c.code) === norm`；
    2. **第 2 档（合同名称全等）**：`normalizeContractNumberForMatch(c.title) === norm`；
    3. **第 3 档（词边界编号段唯一包含）**：当输入 `raw` 归一化后长度 ≥ 4（如 `2026112003`、`XS-2026-01`），检查同方向激活合同中是否**恰好只有 1 份**合同的 `c.title` 在非字母数字边界上完整包含该编号串（`(?<![A-Za-z0-9])...(?![A-Za-z0-9])`，防止短号误匹配长号前缀）。
  - **收益**：`pacta.dispatch_batches` 表中历史已落库的 `raw_upstream_contract_number` / `raw_downstream_contract_number` **无需改表或清洗**，新旧派车单、FormDesk 导出同步、Excel 批量粘贴录单（`batchOrderModel.ts:376-399`）与「一键重新匹配」100% 平滑衔接。

#### 3.3.3 共享合同录入（`contractEntry`）与千问 AI 视觉识别
- **表单精简（`frontend/integrations/contractEntry/ContractEntryForm.tsx`）**：
  - 保留顶部「签约信息」区的只读 `Folio 编号` 与 `合同名称` 输入框（占位提示更新为 `请填写合同名称或对方合同号`）；
  - 删除底部「补充信息（选填）」区的 `合同原编号` 输入框（`L1020-1026`），同步移除 `ContractFormState.originalContractNumber` 与提交载荷字段；
  - 后端 `packages/trada-core-db/src/contractEditor.ts:272-277` 移除 `originalContractNumber`，当 `title` 留空时回退为 `${类型}合同`（或前端设为必填）。
- **AI 识别双字段合并回填（`ContractEntryForm.tsx:359-443`）**：
  - 千问后端 `contractRecognition.ts` 可保持提取 `contractTitle`（封面标题）与 `contractNumber`（正文合同编号）两项原始证据，无需冒风险改大模型 JSON Schema；
  - 前端点击「**全部填入**」时：
    - 若 `contractTitle` 与 `contractNumber` 均非空且互不包含 → 合成为 `${contractTitle} ${contractNumber}` 写入 `form.title`（直接覆盖上传文件时临时带入的原始文件名）；
    - 若仅有一项非空 → 直接将该项写入 `form.title`；
  - 单项点击「填入」时：点「合同名称」更新标题，点「合同编号」若当前标题未包含该编号则空格追加（若当前标题仍等于上传文件名则直接替换为「文件名 + 编号」或该编号），业务员随后可在单一「合同名称」框内任意删改。

#### 3.3.4 Richer（管理会计）双向同步收敛（零表结构删改）
- **现状关键发现**：`public.legal_contracts` 同时有 `contract_number`（`NOT NULL`）和 `title`（可空），修订表 `legal_contract_revisions` 与执行依据 `execution_bases.basis_number` 只有非空的 `contract_number` / `basis_number`，且 Richer 前端 20+ 个组件（结算单、收付款提醒、经营毛利报表、删除影响提示、审计日志）全量展示 `contract.contractNumber`。
- **极简无损收敛**：
  - **不动 Richer 数据库表结构**（PostgreSQL 底层 `contract_number` 已是无长度限制的 `text` 类型）；
  - 将 Richer 后端 TS 层对 `contractNumber` 的 `120` 字符上限统一放宽至与 Folio `title` 一致的 **`200` 字符**（`postgresContracts.ts:462, 592, 690`、`inputDrafts.ts:121`）；
  - 在 `folioContractSync.ts:613, 753`、`pactaBusinessStore.ts:493, 764` 及 `postgresContracts.ts:501-555` 中，统一令 `legal_contracts.title = fc.title` 且 `legal_contracts.contract_number = fc.title.trim() || fc.code`；
  - **连锁正收益**：Richer 合同台账（`ContractsView.tsx:406-412`）、合同详情（`ContractDetails.tsx:60-66`）和业务树（`DealTreeWorkspace.tsx:738`）原本仅在 `title !== contractNumber` 时渲染副行，对齐后**自动消除重复副行**，仅干净展示「合同名称 + `FC-xxxxxx`」，同时全站结算单与收付款提醒直接显示可读的合同名称而不会退化成 `FC-000001`；同步清理 `WorkflowModalContent.tsx:648, 738` 残留的独立编号输入框。

#### 3.3.5 Folio、Pacta、Stoka 界面去拼接与补齐
1. **Folio 与内嵌目录**：
   - `backend/apps/folio/server/catalog.ts:59` 移除 `text('合同原编号')`；`postgresRepository.ts:70, 409, 516` 移除映射；
   - `frontend/apps/folio/src/App.tsx:1060-1066`、`frontend/integrations/folioCatalog/FolioCatalogWorkspace.tsx:932-939` 删除 ` (${record.fields['合同原编号'].trim()})` 拼接，直接返回 `name`；`EntityEditorFields.tsx:19` 移除 `'合同原编号'`。
2. **Pacta 台账与订单视图**：
   - `frontend/apps/pacta/src/components/ContractsOrdersPage.tsx:1375-1411`：「合同名称」列删除副行 `origNo` 与 `isDuplicateReference` 判断，纯粹单行渲染 `contract.title`（保留轻量复制图标复制 `contract.title`）；
   - `ContractsOrdersPage.tsx:335-342` 与 `ContractDetailTabPanel.tsx:251-256`：子标签页与详情大标题改为优先取 `contract.title || contract.code`；
   - `OrdersPage.tsx:396-402`、`PendingAttributionPage.tsx:101, 229, 265`、`BatchOrderEntryPanel.tsx:94`、`draftBuilder.ts:50`：原 `originalContractNumber || code` 统一改为 `title || code`；
   - `backend/apps/pacta/server/pactaStore.ts:1708`：批次搜索词将 `a.originalContractNumber` 替换为 `a.contractTitle`（来自 `fc.title`）。
3. **Stoka 客户订单页**：
   - `packages/trada-core-db/src/pacta.ts:2183-2219`（`listStokaCustomerOrdersProjection`）与 `backend/apps/stoka/server/modules/actualPickup/pactaOrderReader.ts:17-25, 85-90`：将 `fc.original_contract_number` 替换为 `fc.title AS contract_title`；
   - `frontend/apps/stoka/src/pages/entry/CustomerOrdersPage.tsx:102, 133, 322, 548-551`：归属销售合同列、CSV 导出、关键词搜索与展开子表改为使用 `c.title || c.contractCode`（主行显示合同名称，副行显示 `FC-xxxxxx`）。

---

## 四、全仓受影响源码与测试文件清单

| 工作区 / 模块 | 需修改的生产源码文件 | 需同步更新的测试文件（共 56 个） |
|---|---|---|
| **`@trada/core-db`** | `src/schema.ts`, `src/sequences.ts`, `src/contracts.ts`, `src/contractEditor.ts`, `src/pacta.ts`（注：历史一次性脚本 `migration.ts`、`formdeskConsolidation.ts`、`richerContractSimplification.ts` 可按规则退役清理或同步去字段） | `src/coreDb.test.ts`, `src/pacta.test.ts`, `src/formdeskConsolidation.test.ts` |
| **共享集成与制单领域包** | `frontend/integrations/contractEntry/{api.ts,model.ts,ContractEntryForm.tsx,ContractEntryPage.tsx,ContractEditorModal.tsx}`、`frontend/integrations/folioCatalog/{EntityEditorFields.tsx,FolioCatalogWorkspace.tsx,api.ts}`、`packages/formdesk-domain/src/{autoFill.ts}` | `packages/formdesk-domain/src/productDisplay.test.ts`（其余由消费端 App 测试覆盖） |
| **Folio** | `backend/apps/folio/server/{catalog.ts,postgresRepository.ts}`、`frontend/apps/folio/src/App.tsx` | `backend/apps/folio/server/postgresRepository.test.ts`、`frontend/apps/folio/src/{folioContracts.test.tsx,App.test.tsx,FolioCatalogTable.test.tsx}` |
| **Pacta** | `backend/apps/pacta/server/{pactaStore.ts,pactaBusinessStore.ts}`、`frontend/apps/pacta/src/{types.ts,App.tsx,draftBuilder.ts,draftLaunch.ts,batchOrderModel.ts}`、`frontend/apps/pacta/src/components/{ContractsOrdersPage.tsx,ContractDetailTabPanel.tsx,OrdersPage.tsx,PactaDraftWorkbenchPage.tsx,PendingAttributionPage.tsx,BatchOrderEntryPanel.tsx,DealTabPanels.tsx}` | `backend/apps/pacta/server/createApp.test.ts`、`frontend/apps/pacta/src/{ContractEntryPage.test.tsx,ContractsOrdersPage.test.tsx,OrdersPage.test.tsx,batchOrderModel.test.ts,draftLaunch.test.ts,App.test.tsx,dataCache.test.tsx,formatAndSettings.test.tsx}` |
| **FormDesk** | `backend/apps/formdesk/server/coreFolioReader.ts`、`frontend/apps/formdesk/src/features/draft/{draftChoicePresentation.ts,useDraftWorkbench.tsx,useDraftWorkbenchBase.tsx}` | `backend/apps/formdesk/server/{coreFolioReader.test.ts,pactaExportSync.test.ts,coreSigningAssets.test.ts,createAppContracts.test.ts,createAppExportEvidence.test.ts,createAppExportPresentation.test.ts,createAppRealPdf.test.ts,createAppSchema.test.ts,documentPdfRenderer.test.ts}`、`shared/{autoFill.test.ts,documentResolver.test.ts,draftModel.test.ts}`、`frontend/apps/formdesk/src/{App.folioFusion.test.tsx,features/draft/draftChoicePresentation.test.ts}` |
| **Richer** | `backend/apps/richer/server/{folioContractSync.ts,postgresContracts.ts,memoryContracts.ts,inputDrafts.ts,createApp.ts}`、`frontend/apps/richer/src/{api.ts,InputDraftList.tsx,workflows/workflowModalModel.ts,workflows/WorkflowModalContent.tsx,workflows/useWorkflowModalContent.tsx,workflows/useWorkflowModalState.tsx,workflowDraftFieldKeys.ts}` | `backend/apps/richer/server/{coreDbContracts.test.ts,contractRecognition.test.ts,contractRecognitionRoutes.test.ts,inputDrafts.test.ts,inputDraftRoutes.test.ts,inputDraftPostgres.test.ts,businessRepository.test.ts,businessRoutes.test.ts,postgresIntegration.test.ts,folioMasterDataSync.test.ts,pactaFulfillment.test.ts,contractAnalysis.test.ts,reporting.test.ts,subordinateVisibility.test.ts}`、`frontend/apps/richer/src/{App.folioFusion.test.tsx,DealsTreeAndContracts.test.tsx,workflows/workflowModalModel.test.ts,workflowDraftState.test.ts,App.pactaFulfillment.test.tsx,BusinessContractPairs.test.tsx,BusinessDealRecords.test.tsx,DeleteResolution.test.tsx,api.test.ts,appTestFixtures.ts}` |
| **Stoka** | `backend/apps/stoka/server/modules/actualPickup/pactaOrderReader.ts`、`frontend/apps/stoka/src/{types.ts,pages/entry/CustomerOrdersPage.tsx}`、`docs/user/stoka-user-guide.md` | `backend/apps/stoka/server/modules/actualPickup/pactaOrderReader.test.ts`、`frontend/apps/stoka/src/pages/entry/CustomerOrdersPage.test.tsx` |

---

## 五、数据库迁移策略、风险剖析与执行步骤（回应待明确问题 3）

### 5.1 线上与本机正式库迁移的三大真实风险

1. **生产发布自动回退引发全站 500 崩溃风险（最高危）**
   - 机制实测：`docs/runbooks/scoped-release.md:76-78` 规定，全量发布时按 `FormDesk / Pacta / Seal -> Richer / Stoka -> Folio` 顺序启动，且所有连 Core PG 的服务启动时都会调用 `ensureCoreSchema(pool)`；**若中途任一服务或容器健康检查失败，发布器会自动切回旧版进程与旧镜像，但不会自动用备份覆盖数据库**。
   - 后果：若将 `ALTER TABLE folio.contracts DROP COLUMN original_contract_number` 混在第一次代码切换中执行，一旦触发自动回退，旧版 5 个后端所有显式 `SELECT original_contract_number` 的查询将立即抛 `column "original_contract_number" does not exist`（SQLSTATE `42703`），导致全站合同、制单、履约全面瘫痪。
2. **本机开发环境与并行分支互踩风险**
   - 本机多分支开发或回归测试若连同一套本地库，直接物理删列会让尚未合并新代码的并行分支立即报错。
3. **历史文本合并后单条核对与逆向回退成本**
   - 若直接删列且不留逐行变更记录，后续想核查某份合同合并前的原值就只能解包整库 `pg_dump` 快照。

### 5.2 两套数据库落地路径比选

| 维度 | 路径甲（强烈推荐）：两步平滑演进（先合入清零切全栈，稳态后再物理删列） | 路径乙（备选）：单次维护窗口合入并立即 `DROP COLUMN` |
|---|---|---|
| **第 1 步动作** | ① 单事务将 `original_contract_number` 合入 `title`，在 `folio.record_changes` 写入逐行前后快照，并将 `original_contract_number` 置为 `NULL`（暂留可空物理列）；<br>② 全栈 5 应用与 `@trada/core-db` 彻底移除对该列的一切读写与 UI 展示。 | 在同一次 `--full --confirm-risky-change` 维护窗口内停服备份、合入 `title`、直接执行 `ALTER TABLE folio.contracts DROP COLUMN original_contract_number` 并切换全部服务。 |
| **第 2 步动作** | 线上稳定运行确认无误后，补一次极简收尾：执行 `DROP COLUMN IF EXISTS original_contract_number`，删去 `schema.ts`/`sequences.ts` 列定义并清理一次性迁移脚本。 | 无第 2 步。 |
| **发布失败回退安全性** | **100% 零崩溃、零界面回潮**：万一发布中途回退旧代码，物理列仍在故 SQL 不报错，且值已为 `NULL` 故旧界面也只显示合并后的纯 `title`。 | **脆弱**：一旦中途容器探活失败触发自动回退旧镜像，旧版 5 应用全线报 SQL 500，须人工介入恢复 `pg_dump`。 |
| **业务体感差异** | **无差异**（第 1 步上线后，所有界面、接口与新数据就已经 100% 只有纯粹的 `title`）。 | **无差异**。 |

### 5.3 标准执行与回滚步骤（按推荐路径甲）

1. **前置只读预检（本机 + 生产）**：
   - 运行 2.4 节只读预检 SQL，输出全部 `FC-xxxxxx` 合同的分类与合并前后对照清单，核对类型 C（如 `FC-000014`）处置方式。
2. **代码改造与本地验证**：
   - 完成第四节所列模块的去 `original_contract_number` 改造与配套衔接；
   - 在 `@trada/core-db` 的 `ensureCoreSchema` 中加入幂等数据合入函数 `ensureOriginalContractNumberMerged(client)`（带事务级 `pg_advisory_xact_lock`，仅处理 `original_contract_number IS NOT NULL AND btrim(original_contract_number) <> ''` 的存量行，逐行写入 `folio.record_changes` 的 `before/after` 证据后将该列置 `NULL`）；
   - 运行 `npm run check:boundaries` 与 `npm run verify:affected -- --base origin/main`，并在本地隔离环境走通「合同录入（含 AI 识别）→ 合同台账/Folio 列表纯名称展示 → 制单台导出《提货委托书》并自动归属核销 Pacta 余量 → Richer 合同台账与 Stoka 订单展示」全闭环。
3. **备份与上线（须经主理人一次确认后执行）**：
   - 先对本机库与生产 Core PG 做单事务一致性 `pg_dump -Fc` 快照备份；
   - 按 `npm run deploy:status` → `npm run deploy:plan` 执行 `npm run deploy:production -- --confirm-production-head <SHA> --full --confirm-risky-change`。
4. **单条修正与整批回滚方式**：
   - 若个别合同名称不合意：业务员直接在 Pacta「合同台账」或 Folio「合同」点开编辑改名即可，或按 `folio.record_changes` 留存的 `field_changes` 精确还原单行；
   - 极端整批回滚：从发布前停写备份（`<release-id>-quiesced`）执行 pre-restore 备份后还原。
5. **稳态收尾（物理删列 + 即用即清）**：
   - 确认线上稳定后，移除 `ensureOriginalContractNumberMerged` 一次性迁移函数，执行 `ALTER TABLE folio.contracts DROP COLUMN IF EXISTS original_contract_number` 并更新 `schema.ts` / `sequences.ts`（同时可一并清理早已完成历史使命的 `formdeskConsolidation.ts` 与 `richerContractSimplification.ts` 一次性脚本）。

---

## 六、进入开发前请主理人拍板的 3 个决策点

1. **制单台选中合同后，《提货委托书》/《送货单》纸面上的「合同编号」栏如何自动带入？**
   - **推荐（方案 1A）：优先从「合同名称」自动提取干净编号段（如从 `采购合同 2026112003` 提取 `2026112003`），无编号段时带入完整合同名称，且纸面随时可手改**。这样上游仓库门卫在《提货委托书》上看到的依然是纯正的对方合同号，不改变现有制单与提货习惯。
   - **备选（方案 1B）：直接把整段「合同名称」原样带入纸面「合同编号」栏**。完全不做提取，业务员若想纸面只印号码，则把合同名称直接改成纯编号或在制单纸面手动修改。
2. **线上已知的名称与原编号不一致记录（如 `FC-000014`：名称 `采购合同2026112003`、原编号误填 `2026110203`，且已有重录正确的 `FC-000015`）如何处理？**
   - **推荐：迁移前先列出全部「疑似编号不一致」记录清单确认；对已确认属重录废单的 `FC-000014` 保留 `采购合同2026112003` 不拼错号（或直接归档），其余正常未含原编号的记录统一用空格拼接 `${合同名称} ${合同原编号}`**。
   - **备选：不做例外区分，凡名称未包含原编号的一律机械空格拼接 `${合同名称} ${合同原编号}`，上线后由业务员自行编辑或归档**。
3. **数据库物理删列节奏采用「两步平滑演进」还是「单次维护窗口一步删列」？**
   - **推荐（路径甲）：两步走**——本次主单先完成存量合入 `title`、原列置空留审计快照并全栈切为纯 `title`（支持发布异常零崩溃自动回退），上线确认稳妥后再补一步物理 `DROP COLUMN` 并清理一次性脚本。
   - **备选（路径乙）：一步到位**——在同一次停服维护窗口内备份后直接合入并物理 `DROP COLUMN original_contract_number`。
