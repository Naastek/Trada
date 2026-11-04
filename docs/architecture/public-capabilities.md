# Trada 公共能力台账

本文登记公共层的边界和验证责任；它不把业务实现上移。设计系统位于 `trada/design-system`，shared、contracts、backend-kit 分别位于 `trada/foundation/shared`、`trada/foundation/contracts`、`trada/foundation/backend-kit`，工具链位于 `trada/tooling/config-presets` 与 `trada/tooling/scripts`。根目录 `scripts/` 只保留面向开发者和 CI 的兼容入口。

业务 App 仍在 `frontend/apps/*` 和 `backend/apps/*`。`packages/formdesk-domain` 是 FormDesk 的领域包；`packages/document-text` 由 Expenses 发票 OCR 和 ButterCheck 即时资料证据两个长期 adapter 使用。两者均不因目录迁移而被认定为公共基础设施。

## 使用和准入

- 本台账的「已共享」表示已有稳定、不含业务语义的契约；「App 保持」表示有相似实现但不满足共享准入；「新规范」表示本轮定义了交付边界，尚未增加运行时框架。
- 新公共模块须证明至少两个长期存在的 adapter、删除任一 adapter 后不改变不变量、明确 App 保留职责，并补独立回归。一个供应商、相似文件或一次性的便利封装都不构成准入。
- 公共层不持久化业务数据、业务权限、工作流、审计、数据库连接、密钥或生产配置。接口、事务、字段解释、权限和错误映射继续由 App 负责。
- UI 的唯一产品规范位于 [Trada UI 设计系统](../ui/trada-ui-design-system.md)；本页只记录能力归属，不重复其视觉与交互正文。

## 十九项能力

| # | 能力 | 真实 adapter 与证据路径 | 归属与判断 | 测试责任 |
| --- | --- | --- | --- | --- |
| 1 | 视觉语言 | 全部前端入口引入共享样式；现有实现在 `trada/design-system/src/styles/` | 已共享，位于 `trada/design-system`；业务颜色和内容不入库 | `trada/design-system/test/design-tokens.test.mjs`、`trada/design-system/test/typography.test.mjs` |
| 2 | 页面与组合布局 | 各 App 使用 `@trada/ui/shell`、`surfaces`；实现在 `trada/design-system/src/shell.tsx`、`trada/design-system/src/surfaces.tsx` | 已共享，位于 `trada/design-system`；页面 URL、权限和业务区块留 App | `trada/design-system/test/page-header-consistency.test.mjs`、`trada/design-system/test/shell.test.mjs` |
| 3 | 交互规范 | `trada/design-system/src/form.tsx`、`trada/design-system/src/choiceSelect.tsx`、`trada/design-system/src/floating.tsx` 的多 App 调用 | 已共享，位于 `trada/design-system`；业务动作与确认条件留 App | `trada/design-system/test/form-primitives.test.mjs`、`trada/design-system/test/floating-governance.test.mjs` |
| 4 | 信息与文案规范 | 现有唯一 UI 规范及各 App 的 `Page`、`HelpTip` 调用 | 新规范，见 [信息与编辑契约](../ui/information-and-editing-contracts.md)；文案事实由 App 证实 | `trada/design-system/test/design-system-docs.test.mjs` 与改动 App 的界面回归 |
| 5 | 数据展示基础 | `DisplayField`（`trada/design-system/src/form.tsx`）、Stoka `frontend/apps/stoka/src/utils/format.ts`、Expenses `frontend/apps/expenses/src/formatDisplayDateTime.ts` | 展示骨架已共享；单位、精度、口径和业务状态留 App | `trada/design-system/test/form-primitives.test.mjs`、`frontend/apps/stoka/src/utils/format.test.ts` |
| 6 | 公共体验机制 | `trada/design-system/src/sessionGuard.ts`、`trada/design-system/src/toast.tsx`、`trada/design-system/src/states.tsx` 由所有运行中前端接入 | 已共享，位于 `trada/design-system`；会话和业务 API adapter 留 App | `trada/design-system/test/sessionGuard.test.mjs`、`trada/design-system/test/toast.test.mjs`、`trada/design-system/test/states.test.mjs` |
| 7 | 工程基础与治理 | `trada/tooling/config-presets`、`trada/tooling/scripts/verify-architecture.mjs`、`trada/tooling/scripts/check-boundaries.mjs` | 已共享；App 私有配置和发布范围保留本地 | `trada/tooling/config-presets/config-loading.test.ts`、`trada/tooling/scripts/check-boundaries.test.mjs` |
| 8 | 文件与附件基础 | `trada/design-system/src/form.tsx` 的 `FileInput`，FormDesk `frontend/apps/formdesk/src/components/SharedFileInput.test.tsx` | UI 输入已共享，位于 `trada/design-system`；验权、存储和对象语义留 App | `trada/design-system/test/form-primitives.test.mjs`、`trada/design-system/test/ui-unification-guards.test.mjs` 与上传 App 回归 |
| 9 | 文档处理基础 | `packages/document-text/src/index.ts`，Expenses `backend/apps/expenses/server/invoiceRecognition.test.ts`，ButterCheck `backend/apps/buttercheck/server/parser.test.ts` | 两个长期 adapter 共享受限字节、MIME、处理限额及原图坐标提取证据；发票分类、资料字段/核对、会话/权限、存储与审计留 App。删除任一 adapter 后须保留该不变量；两个 adapter 都移除时删除本包 | `packages/document-text/src/index.test.ts`、`packages/document-text/src/timeout.test.ts`、`trada/tooling/scripts/check-boundaries.test.mjs` |
| 10 | 导入导出基础 | Stoka `backend/apps/stoka/server/modules/shared/xlsxImportTransport.ts`、`backend/apps/stoka/server/modules/inspection/supplyDemandExport.ts`，Expenses `backend/apps/expenses/server/invoiceExport.test.ts` | 新规范，传输与结果契约可复用；映射、校验、事务和业务字段留 App | `backend/apps/stoka/server/modules/shared/xlsxImportTransport.test.ts`、`backend/apps/expenses/server/invoiceExport.test.ts` |
| 11 | 后台任务执行 | Stoka `backend/apps/stoka/server/modules/backup/backupScheduler.ts`、`backend/apps/stoka/server/modules/feishuSync/feishuDailySyncScheduler.ts`；Expenses/Seal 各自集成服务 | App 保持；仅统一任务描述、取消、结果与可观测性契约，不建全局 worker | `backend/apps/stoka/server/modules/feishuSync/feishuDailySyncScheduler.test.ts` |
| 12 | 请求与缓存管理 | `trada/foundation/shared/src/browserTransport.ts`、Expenses 与 Stoka 各自 API client | 请求基础已共享，位于 `trada/foundation/shared`；缓存键、失效、刷新与重试由 App 决定 | `trada/foundation/shared/test/browserTransport.test.ts` 与调用 App API 测试 |
| 13 | 并发修改保护 | Stoka `backend/apps/stoka/server/modules/shared/advisoryLocks.ts`、`backend/apps/stoka/server/modules/backup/transactionProtocol.ts`；Richer 输入草稿仓储 | App 保持；版本号、锁粒度、冲突处理和事务语义不能抽象成通用锁 | `backend/apps/stoka/server/modules/shared/advisoryLocks.test.ts`、`backend/apps/stoka/server/modules/backup/transactionProtocol.test.ts` |
| 14 | 表单编辑生命周期 | FormDesk `frontend/apps/formdesk/src/App.tsx`、Expenses `frontend/apps/expenses/src/App.tsx`、Seal `frontend/apps/seal/src/App.tsx` | 新规范，见 [信息与编辑契约](../ui/information-and-editing-contracts.md)；字段、保存和冲突留 App | `frontend/apps/formdesk/src/App.test.tsx`、`frontend/apps/expenses/src/App.test.tsx`、`frontend/apps/seal/src/App.drafts.test.tsx` |
| 15 | 外部通信基础 | Stoka `backend/apps/stoka/server/modules/feishuBitable/feishuBitableClient.ts`、Seal `backend/apps/seal/server/feishuIntegration.ts`、Expenses `backend/apps/expenses/server/feishuIntegration.ts` | App 保持；只统一调用记录和可取消/可判定结果契约，不共享凭据、队列或自动重试 | `backend/apps/stoka/server/modules/feishuBitable/feishuBitableClient.test.ts`、`backend/apps/seal/server/feishuIntegration.test.ts`、`backend/apps/expenses/server/feishuIntegration.test.ts` |
| 16 | 服务生命周期 | 每 App `backend/apps/*/server/index.ts`、`createApp.ts` 与 `trada/tooling/scripts/ops/app-release-runtime.mjs` | 新规范，见 [运行时契约](../development/runtime-contracts.md)；启动顺序与依赖恢复留 App | 各 App `createApp.test.ts`、`trada/tooling/scripts/ops/app-release-runtime.test.mjs` |
| 17 | 备份与恢复保障 | Stoka `backend/apps/stoka/server/modules/backup/backupService.ts`、FormDesk/Seal/Richer app-local repository 或脚本 | 新规范，见 [运行时契约](../development/runtime-contracts.md)；存储引擎、加密、保留和恢复授权留 App | Stoka `backend/apps/stoka/server/modules/backup/backupService.test.ts`、`backend/apps/stoka/server/modules/backup/transactionProtocol.test.ts` |
| 18 | 环境与能力声明 | 各 App `backend/apps/*/server/runtimeConfig.ts`、Stoka `backend/apps/stoka/server/env.ts`、`trada/foundation/shared/src/app-manifest.json` | 声明格式与 manifest 位于 `trada/foundation/shared`；密钥和 App 校验留 App | 各 `runtimeConfig.test.ts`、`trada/foundation/shared/test/appManifest.test.ts` |
| 19 | 无障碍与输入适配 | 共享 `FileInput`、日期/选择控件和浮层；实现在 `trada/design-system` | 已共享，位于 `trada/design-system`；业务标签、错误和权限说明留 App | `trada/design-system/test/form-primitives.test.mjs`、`trada/design-system/test/floating.test.mjs`、`trada/design-system/test/ui-unification-guards.test.mjs` |

## 本轮规范入口

- [文件、文档与导入传输契约](../development/file-document-contracts.md)：能力 8、9、10。
- [运行时契约](../development/runtime-contracts.md)：能力 16、17、18，并界定 11、12、13、15 的非目标。
- [信息与编辑契约](../ui/information-and-editing-contracts.md)：能力 4、5、6、14、19。

公共目录只有一套 canonical 实现；旧目录仅作兼容入口，不能新增能力。每次变更须给出消费者检查和本表对应测试证据。
