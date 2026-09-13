# Folio 资料中心后端

Folio 在自己的 SQLite 中保存五类日常共同资料、历史集团主体关系、来源映射、飞书同步基线、冲突、任务、附件登记与最小审计元数据。它不访问或写入 FormDesk、Stoka、Richer 的业务数据库。

接口契约见 [FOLIO_RUNTIME_CONTRACT.md](../../../docs/product/master-data-center/FOLIO_RUNTIME_CONTRACT.md)。`GET /api/health` 无需认证；其余 `/api/*` 使用 PassAuth required。平台管理员可编辑，具备 Folio grant 的普通账号当前仅可查看。

日常资料类别是 `groups`（往来集团）、`entities`（主体）、`products`、`skus` 和 `locations`（仓库资料）。`memberships` 只保留历史记录、来源映射和修订供读取，不再新增、编辑或同步。维护字段由 `server/catalog.ts` 定义；自动编号、飞书记录 ID、旧仓库客户/收货主体关联和来源证据仍独立保存，不用名称合并，也不把客户关联推断为仓库所属。空标量值是 `null`，可选单条关联是 `[]`，资料状态可为 `null`（待确认），新建记录默认明确写入“使用中”。

旧资料库必须先在停止 Folio 写入与同步、完成 SQLite 在线备份和飞书字段核对后，使用显式迁移计划升级。新服务对尚未迁移的非空旧库拒绝启动，不在启动时改写业务数据。计划中的每条资料和来源基线都带版本及内容摘要；人工逐条核对新集团角色、主体归属、仓库所属和联系人后才将 `reviewed` 设为 `true`。计划文件包含真实资料，应存放在私有目录、权限 0600，不能提交。

```bash
node --import tsx backend/apps/folio/scripts/migrateCatalogV2.ts --db /absolute/backup.sqlite --write-plan /absolute/private-plan.json
node --import tsx backend/apps/folio/scripts/migrateCatalogV2.ts --db /absolute/backup.sqlite --plan /absolute/private-plan.json
node --import tsx backend/apps/folio/scripts/migrateCatalogV2.ts --db /absolute/backup.sqlite --plan /absolute/private-plan.json --apply
```

第二条只做校验，第三条在单个事务内写入，并保留旧字段快照、修订、来源映射和全部历史关系。重复执行相同计划返回 `alreadyApplied`；版本、内容、未处理冲突、任何非 `synced` 资料或计划不一致时拒绝写入。线上飞书字段配置和来源投影配置必须与新 Catalog 同步核对后才启动新版本。

运行前从 `.env.example` 创建本地环境文件。开发环境未配置三个 `FOLIO_FEISHU_*` 值时，服务保持可用但同步和附件存储返回“尚未配置”；不会用示例数据伪造已接入状态。飞书字段 ID 配置文件必须留在本地私有目录，不能提交。

```bash
npm --workspace ./backend/apps/folio run test:run
npm --workspace ./backend/apps/folio run lint
npm --workspace ./backend/apps/folio run build
npm run dev:folio
```

默认本地地址为 `http://127.0.0.1:8797`。开发数据库默认位于本应用工作目录下的 `data/folio.sqlite`；测试使用系统临时目录的合成资料，不会写入生产 seed 或真实飞书资料。

生产环境必须提供有效飞书应用凭据、绝对配置路径和独立来源投影令牌。来源应用的逐记录字段映射与 Folio 投影基线由同一审核产物生成；新增受管来源后须原子更新各应用配置并重启相应服务。未绑定字段继续在原应用维护。
