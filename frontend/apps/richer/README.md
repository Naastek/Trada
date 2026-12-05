# Richer 前端（`@trada/richer-web`）

Richer（管理会计）前端工作台，面向管理层与财务，侧栏包含经营与财务（经营透视、配货与毛利看板、应收应付 AR/AP 四页签与 ERP 期初导入）、合同与业务（合同归组、合同管理、履约核算）、Folio 与设置与管理（权限与审计、Richer 设置）。

- 看板与下钻视图只读看数，获授权财务动作（对账核销、收付款提醒结清、月度已核实利润申报）可写；业务员日常合同与履约录单归口 Pacta。
- 全站取消本地固定角色下拉；金额强带 ISO 币种且严禁跨币种直接相加；所有财务计算以服务端结果为准。详见 [Richer 业务规则](../../../docs/domain/richer-rules.md)。

```bash
npm run dev:richer
npm --workspace ./frontend/apps/richer run test:run
npm --workspace ./frontend/apps/richer run lint
npm --workspace ./frontend/apps/richer run build
```
