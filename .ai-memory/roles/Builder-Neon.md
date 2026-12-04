# Builder-Neon 角色记忆

> 任务开始前先读 `.ai-memory/shared.md` 与本文件；任务结束时仅更新本文件（全局架构决策才补入 `shared.md`）。遵循 3 分钟准入纪律，不记流水账与密钥。

## 跨应用攻坚与主线发布备忘

- **Nginx 路由变更反向回滚须走摘要校验恢复**：正向用 `--allow-managed-location-additions` 增/退 `/trada/*` 路由后，公网验收失败若用严格模式回滚旧配置或重挂 503 维护门会被结构比对拦截；统一通过 `install-nginx-config.sh --restore-verified-sha256 <sha256>` 按当次归档摘要校验并回读实盘确认，恢复失败必显式报错，严禁吞错假报回滚。
- **全量发版快照按 `schemaVersion` 隔离必备库清单**：应用退役导致全量备份组件变化时，冻结旧 `schemaVersion`（如 `v3` 含 `buttercheck`）的必备清单并将新快照升级 `schemaVersion`（如 `v4` 不含 `buttercheck`），避免历史缺库快照被误标为 `unified-complete`；生产 Stage 4 升级前须同步宿主机 `verify-backup-manifest.mjs`。
- **Core PG 幂等 DDL 与 `pg-mem` 单测兼容铁律**：`packages/trada-core-db` 运行时 `ensure*Schema` 中 `ALTER TABLE ... ADD COLUMN` 禁带内联 `CHECK`（会触发 `pg-mem` `Corrupted alias`），约束放在 `CREATE TABLE` 或真实 PG `drizzle` 迁移里；查 `folio.contracts` 活跃记录用 `status = 'active'` 即可，避免与已建索引列 `deleted_at IS NULL` 叠用触发 `pg-mem` 索引空扫；Node 22+ 跑前端 vitest 需加 `NODE_OPTIONS=--no-experimental-webstorage`。
