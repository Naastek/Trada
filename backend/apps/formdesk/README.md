# FormDesk 后端（`@trada/formdesk-api`）

FormDesk（制单 · 过渡工具）后端服务，承接发运草稿解析、双 A4 PDF（《提货委托书》与《送货单》）渲染及 FormDesk 制单客户范围权限校验。

- **存储与同源契约**：本地 SQLite 保存 FormDesk 细分权限、客户范围与制单记录；通过 `@trada/core-db` **只读**访问 Core PostgreSQL `folio.*` 共同主档与「印章与签名」（`folio.signing_assets`）；与 Pacta 同源复用 `@trada/formdesk-domain` 与 `@trada/logistics-pdf-renderer`。
- **详细规范**：[FormDesk 业务规则](../../../docs/domain/formdesk-rules.md)、环境变量见 `.env.example`。

```bash
npm run dev:formdesk
npm --workspace ./backend/apps/formdesk run test:run
npm --workspace ./backend/apps/formdesk run lint
npm --workspace ./backend/apps/formdesk run build
```
