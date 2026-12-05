# PostgreSQL 日志保留与部署入口

共享 Core PostgreSQL 容器（`richer-postgres-1`，现承载 Folio `folio.*`、Stoka `stoka.*`、Pacta `pacta.*`、Richer `public.*` 以及 FormDesk / Seal 只读主档与签章查询）统一使用 `json-file`、`max-size: "10m"`、`max-file: "3"`。基础 Compose 与 `docs/ops/postgres-logging.override.yml` 都携带此策略，不修改镜像、数据库凭据、数据卷、端口或业务 App 配置。

## 入口覆盖

- 正式发布入口 `npm run deploy:production` 统一通过 `trada/tooling/scripts/ops/deploy-remote-apply.mjs` 与 `deploy-backup.mjs` 操作 Core PG（`richer-postgres-1` 容器保持不变）。
- Richer 正式恢复脚本：`Compose` 数组携带 `docs/ops/postgres-logging.override.yml`，确保 `richer-postgres-1` 保持 `10m × 3` 日志限额；宿主机每小时 `shared-backup-health` 巡检也会通过 `docker inspect` 持续校验线上容器日志配置。
