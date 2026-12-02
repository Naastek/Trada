# Folio 资料中心后端

Folio 是 Trada 的共同资料中心，运行于 Core PostgreSQL（`folio` schema），由 `@trada/core-db` 管理共享数据库契约。产品契约见 [资料中心索引](../../../docs/product/master-data-center/README.md) 与 [FOLIO_PRIMARY_CONTRACT.md](../../../docs/product/master-data-center/FOLIO_PRIMARY_CONTRACT.md)，发布与恢复见 [发布 Quickstart](../../../docs/runbooks/release-quickstart.md)。

## 职责与边界

- 管理五类日常共同资料：`groups`（往来集团）、`entities`（主体）、`products`（产品）、`skus`（产品规格）与 `locations`（仓库资料），以及主体联系人、合同主档与签章附件。
- `GET /api/health` 无需认证；其余 `/api/*` 走 PassAuth required 鉴权，并按 Folio 细分权限在服务端强制校验。
- `GET /internal/label/catalog` 为 Label 提供主体与联系人角色电话候选，使用独立 `FOLIO_LABEL_TOKEN`（`x-folio-service-token` 请求头），公网反代不暴露 `/internal/*`。
- 资料与联系人使用“正常”和“归档”两个生命周期状态；归档不删除 ID、修订或历史单据引用。

## 本地开发与验证

运行前从 `.env.example` 创建本地环境文件，配置 `DATABASE_URL` 等必要变量（默认监听 `http://127.0.0.1:8797`）：

```bash
npm --workspace ./backend/apps/folio run test:run
npm --workspace ./backend/apps/folio run lint
npm --workspace ./backend/apps/folio run build
npm run dev:folio
```
