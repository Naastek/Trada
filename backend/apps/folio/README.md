# Folio 资料中心后端

Folio 在自己的 SQLite 中保存六类共同资料、来源映射、飞书同步基线、冲突、任务、附件登记与最小审计元数据。它不访问或写入 FormDesk、Stoka、Richer 的业务数据库。

接口契约见 [FOLIO_RUNTIME_CONTRACT.md](../../../docs/product/master-data-center/FOLIO_RUNTIME_CONTRACT.md)。`GET /api/health` 无需认证；其余 `/api/*` 使用 PassAuth required。平台管理员可编辑，具备 Folio grant 的普通账号当前仅可查看。

资料类别是 `groups`、`entities`、`memberships`、`products`、`skus` 和 `locations`。维护字段由 `server/catalog.ts` 定义，只包含飞书日常维护字段；隐藏来源证据不会重现为业务表单字段。编号、飞书记录 ID 与来源映射由后端独立保存，不用名称合并。空标量值是 `null`，资料状态可为 `null`（待确认），新建记录默认明确写入“使用中”。

运行前从 `.env.example` 创建本地环境文件。开发环境未配置三个 `FOLIO_FEISHU_*` 值时，服务保持可用但同步和附件存储返回“尚未配置”；不会用示例数据伪造已接入状态。飞书字段 ID 配置文件必须留在本地私有目录，不能提交。

```bash
npm --workspace ./backend/apps/folio run test:run
npm --workspace ./backend/apps/folio run lint
npm --workspace ./backend/apps/folio run build
npm run dev:folio
```

默认本地地址为 `http://127.0.0.1:8797`。开发数据库默认位于本应用工作目录下的 `data/folio.sqlite`；测试使用系统临时目录的合成资料，不会写入生产 seed 或真实飞书资料。

生产环境必须提供有效飞书应用凭据、绝对配置路径和独立来源投影令牌。来源应用的逐记录字段映射与 Folio 投影基线由同一审核产物生成；新增受管来源后须原子更新各应用配置并重启相应服务。未绑定字段继续在原应用维护。
