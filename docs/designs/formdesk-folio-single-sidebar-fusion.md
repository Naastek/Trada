# FormDesk 单侧栏直融 Folio 资料视图跨模块落地方案

> **文档状态**：已确认方向（单侧栏原生融合 + 退役本地主资料影子表），作为后续实现单与发布单的直接执行依据。  
> **核心目标**：在 FormDesk 唯一左侧导航托盘下直接挂载去壳后的 Folio 原生资料视图（绝无“画中画”、绝无“双左侧托盘”），彻底消除多套数据库同步链路与影子表一致性问题。

---

## 1. 界面融合示意（单侧栏原生直融）

![FormDesk 单侧栏直融 Folio 资料视图示意图](./formdesk-folio-fusion/single-sidebar-fusion.png)

> 可在仓库预览或浏览器中直接打开静态示意图页面：[docs/designs/formdesk-folio-fusion/index.html](./formdesk-folio-fusion/index.html)。

**视觉与交互底线**：
- **全局唯一左侧托盘**：仅保留 FormDesk 的单一 `@trada/ui` `AppShell`（`184px` / 折叠 `72px`），绝不嵌入 Folio 的 `AppShell` 或第二层侧栏。
- **右侧原生平铺**：选中「往来主体 / 我方主体 / 产品 / 仓库 / 合同」时，右侧工作区直接平铺 Folio 原生紧凑工具条与数据表格，无 iframe 嵌套、无双滚动条、无外框割裂。
- **全局顶层编辑弹窗**：点击任意行或「新增」时，Folio 原生编辑 Modal（含资料详情 / 联系人 / 变更历史）挂载在全局顶层覆盖整屏，保存后实时写入 Folio 主库（Core PostgreSQL `folio.*`），制单台下拉即刻生效。

---

## 2. 满足 `npm run check:boundaries` 的 Folio 原生视图复用拆法

### 2.1 现有边界守卫约束核查

根据 `trada/tooling/scripts/check-boundaries.mjs`（`npm run check:boundaries` 执行 `--strict`）：
1. **`frontend-app-no-cross-app-imports`**：禁止 `frontend/apps/formdesk` 通过包名、workspace 路径或相对路径直接 `import` `frontend/apps/folio`。
2. **`ui-no-app-or-server-imports`**：禁止 `trada/design-system`（`@trada/ui`）承载任何业务数据、业务权限或业务 API 请求。
3. **现成合法先例：`frontendProductIntegrationRoots`**（`check-boundaries.mjs` 第 13 行与第 542–560 行）：
   - 仓库已存在 `frontend/integrations/feishuIdentity` 与 `frontend/integrations/themePreference`，角色为 `frontend-product-integration`。
   - 该角色**允许被任意 `frontend/apps/*` 消费**，同时被守卫严格约束：禁止 `import` 任何 `frontend/apps/*`、`backend/apps/*`、Node 内置模块或后端存储/服务模块。

### 2.2 模块拆分与依赖拓扑

新建共享前端集成目录 **`frontend/integrations/folioCatalog/`**，并在 `trada/tooling/scripts/check-boundaries.mjs` 中将其登记至 `frontendProductIntegrationRoots` 白名单：

```text
frontend/integrations/folioCatalog/       (role: frontend-product-integration)
  ├── api.ts                              # 同源 /trada/api/folio/* 客户端与类型定义
  ├── folioTable.ts                       # 列表列定义、筛选、排序、状态口径
  ├── FolioCatalogTable.tsx               # Folio 原生数据表（首列冻结、行内编辑、列宽拖拽）
  ├── EntityEditorFields.tsx              # 主体/产品/地点/合同字段编辑器
  ├── EntityContacts.tsx                  # 主体联系人子面板
  ├── FolioHistory.tsx                    # 变更历史子面板
  ├── FolioGroupComboBox.tsx              # 所属集团组合选择器
  ├── FolioCatalogWorkspace.tsx           # 无 AppShell 壳层的统一资料工作区（工具条 + 表格 + 全局 Modal）
  └── styles.css                          # 消费 @trada/ui token 的 Folio 表格与编辑器样式
```

消费方式：
- **`frontend/apps/folio`**：退化为薄壳层——保留独立 `AppShell`、左侧导航（含「往来集团 / 主体 / 产品 / 地点 / 合同 / 修改记录 / 待处理事项」）、删除通知中心与 URL 同步；目录视图直接渲染 `<FolioCatalogWorkspace />`。
- **`frontend/apps/formdesk`**：在 FormDesk 唯一 `AppShell` 右侧主区直接渲染 `<FolioCatalogWorkspace />`，通过 props 传入：
  - `catalogKey`：`'entities' | 'products' | 'locations' | 'contracts'`
  - `presetFilter`：例如「往来主体」预设 `往来角色 ∈ ['客户', '供应商']`、「我方主体」预设 `主体用途 = '我方主体'`
  - `onRecordMutated`：在 Folio 保存成功后触发 FormDesk 制单台内存目录轻量刷新（无需全页重载）。
- **鉴权与只读兜底**：FormDesk 与 Folio 同源共享 PassAuth httpOnly 会话 cookie；`/trada/api/folio/*` 服务端独立执行 Folio RBAC 校验。若当前制单员仅有 Folio 只读权限（无 `records.edit`/`records.create`），`FolioCatalogWorkspace` 自动以原生只读态渲染，不影响其制单与导出权限。

---

## 3. FormDesk 单侧边栏菜单结构

遵循 `docs/ui/trada-ui-design-system.md` 侧栏分组规范（统一分组标题、间距与分隔线，无树形缩进伪装），左侧 `184px` 托盘收口为清晰的三大分组：

| 分组 | 菜单项 | Hash 路由 | 右侧渲染内容 | 数据归属 |
|---|---|---|---|---|
| **制单**（顶层无标题） | 制单台 | `#draft` | FormDesk 原生 `DraftWorkbench`（录入表单 + 提货/送货单预览） | 下拉直读 Core PG `folio.*` + 制单专属配置 |
| **共同资料 · Folio** | 往来主体 | `#customers` | `<FolioCatalogWorkspace catalogKey="entities" presetFilter="counterparty" />` | Folio 主库（`folio.records`） |
| **共同资料 · Folio** | 我方主体 | `#serviceCompanies` | `<FolioCatalogWorkspace catalogKey="entities" presetFilter="own" />` | Folio 主库（`folio.records`） |
| **共同资料 · Folio** | 产品 | `#products` | `<FolioCatalogWorkspace catalogKey="products" />` | Folio 主库（`folio.records`） |
| **共同资料 · Folio** | 仓库 | `#warehouses` | `<FolioCatalogWorkspace catalogKey="locations" />` | Folio 主库（`folio.records`） |
| **共同资料 · Folio** | 合同 | `#contracts` | `<FolioCatalogWorkspace catalogKey="contracts" />` | Folio 主库（`folio.contracts`） |
| **制单设置** | 签章 | `#signingPresets` | FormDesk 专属公章与个人签名预设管理 | FormDesk SQLite（`signing_presets`） |
| **制单设置** | 权限与偏好 | `#preferences` | 归口整合原「设置 / 个人偏好 / 账号」：客户范围权限、默认抬头、产品收藏、制单专属字段 | FormDesk SQLite（极薄配置表） |

**旧路由兼容**：
- `#upstreamCompanies` 自动重定向至 `#customers`（往来主体内已同时覆盖客户与上游供应商）。
- `#settings`、`#accounts` 自动重定向至 `#preferences` 并定位对应 Tab（通过 `@trada/ui/workspaceTabs` 的 `WorkspaceTabsPage` 组织），确保浏览器书签与刷新定位不失效。

---

## 4. 签章与极薄制单专属配置在 Folio ID 下的归口方式

FormDesk SQLite 不再存储任何主资料本体（名称、简称、税号、规格、地址、合同条款等），仅保留**极薄制单专属配置与权限表**，所有跨表引用键统一归口为 **Folio 稳定 UUID**：

| FormDesk SQLite 保留表 | 承载的纯制单专属职责 | Folio UUID 归口字段 | 落地要求 |
|---|---|---|---|
| `signing_presets` | 公章图片、个人签名图片、默认盖章图层与位置 | `service_company_id` → Folio `entities` UUID（我方主体） | 签章预设编辑页的我方主体下拉直读 Folio；历史旧 ID 由 `formdeskConsolidation` 对齐为 Folio UUID |
| `user_customer_permissions` | 制单员可访问的客户范围授权（RBAC 数据隔离） | `customer_id` → Folio `entities` UUID（客户） | 权限分配界面与 PassAuth 客户权限摘要统一读写 Folio UUID |
| `user_customer_header_preferences` | 按客户记忆的默认提货/送货我方抬头 | `customer_id`、`pickup_service_company_id`、`delivery_service_company_id` → Folio `entities` UUID | 制单台切换客户时直接按 Folio UUID 读取默认抬头 |
| `user_product_preferences` | 制单员常用产品收藏 | `product_id` → Folio `products` UUID | 按 Folio 统一产品 UUID 存储 |
| `formdesk_product_settings` | 制单专属属性：`alias_name`（单据简称）、`unit`（单据单位）、`requires_contract`（是否强校验合同） | `product_id` → Folio `products` UUID | 在「权限与偏好 > 制单产品配置」或制单台侧按需维护，不污染 Folio 通用产品表 |
| `formdesk_warehouse_customers` | 制单场景下某仓库归属/常用客户筛选关系 | `warehouse_id` → Folio `locations` UUID；`customer_id` → Folio `entities` UUID | 仓库基础信息归 Folio；仅保留制单客户过滤映射 |
| `formdesk_contract_customers` | 制单场景下合同与客户的快速过滤关系 | `contract_id` → Folio `contracts` UUID；`customer_id` → Folio `entities` UUID | 优先直接消费 `folio.contracts` 的相对方/集团关联，本表仅作制单专属补充 |
| `user_master_data_preferences` / `master_data_visibility_configurations` | 个人隐藏项偏好与管理员级我方主体/产品可见范围 | `record_key` / `record_id` → Folio UUID | 统一按 Folio UUID 索引，清除旧本地前缀 ID |

> **现状优势**：`packages/trada-core-db/src/formdeskConsolidation.ts` 已实现上述全部极薄配置表的 `alignSqlite` 对齐逻辑（见 `SqliteAlignmentSummary`）。实现单执行前只需跑一次 `dryRun: true` 核验 0 冲突、0 孤儿记录即可。

---

## 5. 398 批历史导出快照的旧 ID 兼容路径

### 5.1 历史证据表硬约束

经核查 `backend/apps/formdesk/server/documentEvidenceStorage.ts` 与 `registerFormdeskDocumentRoutes.ts`：
- `document_export_evidence` 中现存 **398 批历史导出证据**（`storage_format = 0 / 1`）。
- `storage_format = 1` 的记录带有基于全文 JSON 计算的 `decoded_sha`（覆盖 `draft_json`、`resolved_json`、`signature_layers_json`、`folio_snapshots_json`、`service_company_labels_json`），且图片资产表 `document_export_image_assets` 带有 `IMMUTABLE_DOCUMENT_IMAGE` 不可变触发器。
- **因此严禁批量改写历史 `document_export_evidence.draft_json` 中的旧本地 ID**，否则会直接破坏 `decoded_sha` 完整性校验。

### 5.2 零破坏兼容方案

1. **固化只读历史 ID 归档表（一次性写入，永不参与同步）**：
   - 在退役 `folio_source_bindings` 与本地主资料影子表之前，新增一张极简只读归档表：
     ```sql
     create table if not exists legacy_folio_id_aliases (
       resource_type text not null,
       legacy_source_id text not null,
       folio_record_id text not null,
       archived_at text not null,
       primary key (resource_type, legacy_source_id)
     );
     ```
   - 通过一次性迁移，把现有 `folio_source_bindings` 及 `formdeskConsolidation` 产出的全部历史 `legacy_source_id -> folio_record_id` 映射（涵盖 `customers`、`serviceCompanies`、`products` 等）完整快照进 `legacy_folio_id_aliases`。
2. **历史证据鉴权兼容（`documentFolioSnapshots.ts`）**：
   - 当 `/api/document-export/pdf/:side` 命中历史 `document_export_evidence` 并执行 `assertCurrentAccess(evidence.draft, user, coreCatalog)` 时：
     - 先直接按 Folio UUID 校验 `draft.customerId`、`draft.serviceCompanyId`、`draft.productId` 及 `lineItems[].productId`；
     - 若 ID 不在当前 Folio 记录集合中，则查 `legacy_folio_id_aliases` 将历史旧 ID 解析为对应 `folio_record_id`，再用解析后的 Folio UUID 校验当前账号的客户/产品权限。
3. **PDF 渲染零依赖本地影子表**：
   - 历史导出批次的 PDF 重放直接消费 `evidence.resolved` 与 `evidence.signatureLayers` 冻结快照，本身不回查本地 `customers`/`products` 表。
   - 综上，退役全部本地主资料影子表后，398 批历史导出快照 **100% 保持字节级不可变、SHA 校验通过且权限复核准确**。

---

## 6. 退役本地主资料影子表与旧映射层的具体步骤

按风险分级分四个阶段推进，每阶段均可独立验证与回滚：

### 阶段 0：前置备份与数据核验（零代码停机）
1. 对生产 FormDesk SQLite 执行 `.backup` 在线备份，对 Core PostgreSQL 执行单事务快照备份。
2. 运行 `formdeskConsolidation`（`dryRun: true`）核验线上数据：确认 6 类主资料 0 冲突、0 未映射；若存在残留未对齐项，先在执行 `alignSqlite: true` 时完成对齐，并同步填充只读表 `legacy_folio_id_aliases`。

### 阶段 1：前端单侧栏融合上线
1. 抽取 `frontend/integrations/folioCatalog/`，登记到 `trada/tooling/scripts/check-boundaries.mjs` 的 `frontendProductIntegrationRoots`，跑通 `npm run check:boundaries`。
2. `frontend/apps/folio` 切换为消费 `frontend/integrations/folioCatalog`，保持独立访问体验与现有单测全绿。
3. `frontend/apps/formdesk` 切至三段式单侧栏，5 个共同资料入口直接渲染 `<FolioCatalogWorkspace />`；删除 FormDesk 旧本地资料维护 UI 与桥接弹窗：
   - `FolioRecordModal.tsx`、`FolioExistingBinding.tsx`、`FolioExistingCustomerBinding.tsx`、`FolioCustomerReviewDialog.tsx`、`FolioCustomerIdentityStatus.tsx`、`FolioMasterDataActions.tsx`、`FolioSelectionDialog.tsx`、`observeFolioCatalog.ts`、`folioCatalog.ts`；
   - `SettingsWorkspace.tsx` 中原有的 6 个主资料维护子面板（仅保留「签章」与归口后的「权限与偏好」）。

### 阶段 2：后端去影子化（纯直读 Core PG `folio.*`）
1. 重构 `backend/apps/formdesk/server/coreFolioReader.ts`：
   - 直接从 Core PG `folio.records` + `folio.contracts` 构建制单目录，叠加 FormDesk 极薄专属配置表（`formdesk_product_settings`、`user_customer_permissions` 等）；
   - 移除 `repository.listMasterData()` 本地 overlay 及 Pass 1 / Pass 2 启发式兜底匹配逻辑。
2. `documentFolioSnapshots.ts` 接入 `legacy_folio_id_aliases` 只读查表，补齐 398 批历史旧 ID 导出证据的回归测试（验证旧 ID 鉴权通过、越权阻断、SHA 校验通过）。
3. 下线旧映射与本地主资料 API 路由：
   - 移除 `/api/folio-catalog`、`/api/draft-customer-catalog`、`/api/master-data/:resource` 的旧本地 SQLite 读写与映射拼装逻辑（保留 `/api/signing-presets` 及偏好/权限路由）。
   - 清理后端 `folioSourceBindingStorage.ts`、`automaticFolioStorage.ts`、`folioPreferencePresentation.ts` 中对旧绑定表的运行时读写。

### 阶段 3：观察期与退役影子表（需一次人工确认）
1. 线上稳定运行并完成制单、PDF 导出、历史导出证据复核、Folio 实时修改生效验收后，按 `AGENTS.md` 迁移规范，说明删表影响并取得一次人工确认后，执行清理迁移删除以下 **12 张已退役表**：
   - **本地主资料影子表（6 张）**：`customers`、`service_companies`、`upstream_companies`、`products`、`warehouses`、`contracts`
   - **旧映射与投影审计表（6 张）**：`folio_source_bindings`、`folio_source_binding_audit_logs`、`folio_customer_identity_reviews`、`folio_legacy_product_bindings`、`folio_source_availability`、`folio_projection_audit_logs`
2. 保留 `legacy_folio_id_aliases`（只读历史兼容表，体积极小）与 `document_export_evidence` / `document_export_file_evidence` / `document_export_image_*`。
3. 按 `AGENTS.md`「一次性工具用完即删」原则，移除已完成历史使命的影子表同步/回填脚本及对应过期门禁。

---

## 7. 验证与发布门槛（供后续实现单与发布单执行）

- **架构边界**：`npm run check:boundaries` 必须 0 违规。
- **受影响测试与构建**：`npm run verify:affected -- --base <sha>`（覆盖 `frontend/apps/folio`、`frontend/apps/formdesk`、`backend/apps/formdesk` 及共享边界守卫）。
- **必测回归场景**：
  1. FormDesk 唯一侧栏切换「制单台 / 往来主体 / 我方主体 / 产品 / 仓库 / 合同 / 签章 / 权限与偏好」无双侧栏、无 iframe、刷新定位准确；
  2. 在 FormDesk 内新建/修改主体、产品或仓库后，切回「制单台」下拉立即可见最新名称与规格；
  3. 仅拥有 Folio 只读权限的制单员打开共同资料页自动降级只读，不阻断制单与导出；
  4. 含旧本地 ID 的历史导出证据（`storage_format = 0/1`）在无本地主资料表的情况下权限复核与 PDF 重放全部通过；
  5. 签章预设、客户权限、默认抬头与制单产品配置均以 Folio UUID 正常读写。
- **上线前检查**：按 `AGENTS.md` 执行 `npm run deploy:status` 与 `npm run deploy:plan`，确认无 `blocked` 后按计划发布。
