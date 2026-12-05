# Trada Backend Workspaces

Backend API packages live under `backend/apps/`:

- `platform` (PassAuth), `formdesk`, `stoka`, `pacta`, `richer`, `seal`, `expenses`, `calculator`, `folio`, `label`

App identity, ports, and API prefixes are defined in `trada/foundation/shared/src/app-manifest.json`. Each backend owns its runtime service, persistence access, uploads, operation logs, backups, business permission enforcement, and external integration state. PassAuth owns shared accounts, sessions, two-tier system identity, module grants, role templates, and reporting tree only; business data and granular permissions stay in each owning App.

## Persistence Topology

- **Core PostgreSQL**（`richer-postgres-1`，按 schema 隔离，经 `packages/trada-core-db` 管理共享契约）：
  - `folio`（`folio.*` 主档、合同与签章）、`pacta`（`pacta.*` + `folio.*` 合同协同，禁读 Richer `public.*`）、`stoka`（`stoka.*` + 只读 `folio.*` 与 `pacta.*` 订单投影）、`richer`（`public.*` + 同库 `folio.*` 合同同步）；
  - `formdesk` 与 `seal` 对 Core PG 仅受控只读（主档与 `folio.signing_assets`）。
- **独立 SQLite**：`platform`、`formdesk`、`seal`、`expenses`、`calculator`、`label` 各自持有独立 SQLite 与专属备份规则。

## Shared & Domain Packages

- `trada/foundation/{shared,contracts,backend-kit}`：manifest、稳定纯 DTO 与后端传输不变量。
- `packages/trada-core-db`：Core PG 共享 schema、单调序列、合同/订单回收站与双向财务互斥锁。
- `packages/formdesk-domain` & `packages/logistics-pdf-renderer`：FormDesk 与 Pacta 同源物流单据解析与 PDF 渲染。
- `packages/document-text`：Expenses 发票 OCR 提取。
- `packages/feishu-identity` & `backend/integrations/feishu-ingress`：PassAuth 托管的飞书个人身份库与回调准入。

## Commands

```bash
npm run build:api:apps
npm run lint:api
npm run test:api
```
