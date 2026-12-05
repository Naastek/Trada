# Folio 前端（`@trada/folio-web`）

Folio（资料）前端工作台，统一维护全站共同主档：往来集团（`FG`）、法律主体（`FE`，角色 + 供应商细分两层结构）、产品（`FP`）与规格、严格隔离的库存仓与客户地点（`FL`）、联系人、企业印章与个人签名、以及合同主档（`FC`，含 30 天回收站与长按彻底清理）。

界面复用 `frontend/integrations/folioCatalog` 与 `contractEntry`，遵循 [DESIGN.md](../../../DESIGN.md) 与 [Folio 业务规则](../../../docs/domain/folio-rules.md)；编辑、新建与上传受 Folio 细分权限控制。

```bash
npm run dev:folio
npm --workspace ./frontend/apps/folio run test:run
npm --workspace ./frontend/apps/folio run lint
npm --workspace ./frontend/apps/folio run build
```
