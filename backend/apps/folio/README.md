# Folio 后端（`@trada/folio-api`）

Folio（资料）后端服务，运行于 Core PostgreSQL（`folio.*` schema，经 `@trada/core-db` 管理共享契约）与 `FOLIO_STORAGE_DIR` 附件存储，维护全站共同主档（集团 `FG`、法律主体 `FE`、产品 `FP`、规格、严格隔离的库存仓与客户地点 `FL`、联系人、企业印章与个人签名及合同主档 `FC`）和变更历史。

- **权限与生命周期**：无本地 profile，服务端按 `capabilityPolicy.ts` 严格校验 `records.view / create / edit`、`attachments.upload`、`contacts.*`、`tasks.*` 等细分能力（开通 Folio 不等于拥有编辑权）；内置合同 30 天回收站、财务红线拦截与到期自动物理清理调度及异步磁盘附件清理 worker；`GET /internal/label/catalog` 通过独立 `FOLIO_LABEL_TOKEN` 只读服务 Label。
- **详细规范**：[Folio 业务规则](../../../docs/domain/folio-rules.md)、环境变量见 `.env.example`。

```bash
npm run dev:folio
npm --workspace ./backend/apps/folio run test:run
npm --workspace ./backend/apps/folio run lint
npm --workspace ./backend/apps/folio run build
```
