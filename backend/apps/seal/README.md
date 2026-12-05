# Seal 后端（`@trada/seal-api`）

Seal（用印）后端服务，承接广荟食品飞书审批接收、精确 A4 工作纸转换与毫米基准用印合成、用印归档、全文搜索及最新 3 单归档重编。

- **存储与隔离**：本地 SQLite 保存用印任务、草稿、归档、广荟食品飞书连接配置（单飞书收口，历史审批保持只读兼容）与 Seal 细分权限；文件存放于 `SEAL_STORAGE_DIR`；公共「企业印章」与「个人签名」经 `@trada/core-db` **只读**访问 Core PostgreSQL `folio.signing_assets`，不维护本地公共印章库。
- **详细规范**：[Seal 业务规则](../../../docs/domain/seal-rules.md)、环境变量见 `.env.example`。

```bash
npm run dev:seal
npm --workspace ./backend/apps/seal run test:run
npm --workspace ./backend/apps/seal run lint
npm --workspace ./backend/apps/seal run build
```
