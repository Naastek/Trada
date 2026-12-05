# Pacta 前端（`@trada/pacta-web`）

Pacta（合同履约）前端工作台，承接业务员 100% 履约闭环：合同录入与「合同管理」左树右表归组台账、同源制单台（复用 `frontend/integrations/logisticsDraftWorkbench` 与 `logisticsDocumentPreview`）、订单与发运调度、30 天订单/合同回收站、统一业务费用（`BC-xxxxxx`）与货损差额登记、以及按卡批量零金额交票协同（`InvoiceBatchWorkspace`）。

界面遵循 [DESIGN.md](../../../DESIGN.md) 与 [Pacta 业务规则](../../../docs/domain/pacta-rules.md)；普通履约视图与交票协同严禁暴露单价、总额、税额或毛利。

```bash
npm run dev:pacta          # 仓库根目录启动前后端
npm --workspace ./frontend/apps/pacta run test:run
npm --workspace ./frontend/apps/pacta run lint
npm --workspace ./frontend/apps/pacta run build
```
