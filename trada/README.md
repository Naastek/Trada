# Trada 公共层

`trada/` 存放跨 App 已通过准入的设计系统、基础能力与工具链；业务页面、领域规则、权限、数据与运行时由 `frontend/apps/*` 与 `backend/apps/*` 持有。

| 目录 | 职责 |
| --- | --- |
| `design-system/` | `@trada/ui` 业务无关组件、令牌、字体、状态、会话硬门禁与 UI 守卫测试 |
| `foundation/` | `shared`（manifest 与纯 TS 工具）、`contracts`（稳定纯 DTO）、`backend-kit`（后端传输不变量） |
| `tooling/` | `config-presets`、`scripts`（边界/架构/增量验证与发布）、`host-maintenance`、`account-erasure`、`test-fixtures` |

`packages/` 存放领域与跨应用共享包：`packages/trada-core-db`（Core PG 跨应用契约）、`packages/formdesk-domain` 与 `packages/logistics-pdf-renderer`（FormDesk 与 Pacta 同源物流单据解析与 PDF 渲染）、`packages/document-text`（Expenses 发票 OCR）、`packages/feishu-identity`（PassAuth 托管的独立飞书个人身份库）。`backend/integrations/feishu-ingress` 为 PassAuth 托管的飞书回调准入模块。

开始变更前请查阅 [开发规范](../docs/development.md)、[仓库地图](../docs/architecture/current-repo-map.md) 与 [UI 设计规范](../docs/ui/trada-ui-design-system.md)。
