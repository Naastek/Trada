# Expenses 前端（`@trada/expenses-web`）

Expenses（报销）前端工作台，承接多批次 `DocumentTabsBar`、三栏并排发票审核与 PDF 原件关联（`@trada/ui/evidence`）、双层附件（整单附件 + 发票附件）管理、广荟食品单飞书报销提交与退回重提，以及本人最近 **6 笔**「报销历史」完整归档与全附件一键合并打印。

界面与业务规则见 [DESIGN.md](../../../DESIGN.md)、[Expenses 业务规则](../../../docs/domain/expenses-rules.md) 与 [广荟飞书配置](../../../docs/integrations/expenses-feishu-setup.md)。

```bash
npm run dev:expenses
npm --workspace ./frontend/apps/expenses run test:run
npm --workspace ./frontend/apps/expenses run lint
npm --workspace ./frontend/apps/expenses run build
```
