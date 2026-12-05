# Richer 后端（`@trada/richer-api`）

Richer（管理会计）后端服务，运行于共享 Core PostgreSQL（`public.*` + 同库 `folio.*` 合同同步 + 只读 `pacta.*` 履约与交票）与本地附件目录，服务管理层与财务的经营毛利分析、最大现金占用测算、收付款提醒与授权财务核销。

- **核心模型与边界**：单层业务归组（`trade_deals`）、严格 1:1 对齐 `folio.contracts` 的三层合同嵌套、采销 M2M 解耦（`folio.contract_supply_links`）+ 仓库混放移动加权成本（MWAC）、统一业务费用（`BC-xxxxxx`，`order_allocated` vs `contract_only` 防双计）、AR/AP 四页签对账与 ERP 期初导入、月度已核实利润申报与锁账保护（与 Pacta/Folio 共用 `acquireLifecycleFinanceLocks`）。**禁触 `stoka.*`**；金额强带 ISO 币种且禁跨币种相加。
- **权限**：全站已去子软件固定角色，服务端强制校验细分 capability 权限与 PassAuth 汇报树（`subordinateAccountIds`）数据范围；看板只读、获授权财务核销/申报可写。
- **详细规范**：[Richer 业务规则](../../../docs/domain/richer-rules.md)、环境变量见 `.env.example`。

```bash
npm run dev:richer
npm --workspace ./backend/apps/richer run test:run
npm --workspace ./backend/apps/richer run lint
npm --workspace ./backend/apps/richer run build
```
