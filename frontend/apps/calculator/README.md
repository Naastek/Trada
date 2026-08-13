# Calculator 前端

Calculator 用于按明确计价单位测算一笔业务的盈利。页面支持采购/销售单价、采购提前付款天数、销售回款账期、年化资金利率、合同数量，以及运费、仓储费和可追加的其他成本。运费可按每车费用与单车载重折算，结果按收入、商品成本、资金成本、其他成本和净盈利分类展示。

保存记录只展示当前 PassAuth 用户自己的数据；平台管理员同样不跨用户浏览记录。所有下拉选择使用 `@trada/ui`，页面壳层、状态与软件切换遵循 Trada 设计系统。

```bash
npm run dev
npm run test:run
npm run lint
npm run build
```
