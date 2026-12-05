# Stoka 后端（`@trada/stoka-api`）

Stoka（计划）后端服务，运行于共享 Core PostgreSQL（`stoka.*` schema + 只读 `folio.*` 主档 + 只读 `pacta.dispatch_batches` 订单投影），承接全网页自适应库存/在途/客户计划矩阵、供需连续性预测、共享计划放大、计划分析、本地操作日志与应用内 JSON 备份/恢复。

- **数据事实来源**：库存、周度在途与客户计划由 Stoka 网页矩阵写入；**客户订单为 Pacta 履约只读投影**（仅保留无 Pacta 数据时回退旧表的兼容路径，绝不恢复旧写入口）。早期飞书库存/多维表同步、AAStar Excel 导入与本地 7 固定角色已退役。
- **权限与锁**：服务端按细分 capability 权限与本地 `user_customer_scopes` 强制鉴权；应用内 JSON 备份/恢复与发布共用 PostgreSQL Advisory Lock（`821074001` / `821074002`）。
- **详细规范**：[Stoka 业务规则](../../../docs/domain/stoka-rules.md)、环境变量见 `.env.example`。

```bash
npm run dev:stoka
npm --workspace ./backend/apps/stoka run test:run
npm --workspace ./backend/apps/stoka run lint
npm --workspace ./backend/apps/stoka run build
```
