# Pacta 后端（`@trada/pacta-api`）

Pacta（合同履约）后端服务，支撑业务员 100% 日常履约闭环。

- **存储与协同**：运行于 Core PostgreSQL（`pacta.*` + `folio.*` 合同/主档协同）与 `PACTA_STORAGE_DIR` 导出 PDF 存储；承接三层合同录入与归组管理、订单批次（`PD-xxxxxx` / `PV-xxxxxx`）与 30 天回收站、同源制单台 PDF 渲染（`@trada/formdesk-domain` + `@trada/logistics-pdf-renderer`）、统一业务费用（`BC-xxxxxx`，挂靠 Core PG 共享费用模型）与货损差额登记、以及按卡批量零金额交票协同（`pacta.invoice_submissions` + 只读 `pacta.order_finance_status_projections`）。
- **财务隔离与权限**：**严禁读取 Richer 财务敏感表（`public.*` / `public.ar_ap_*`）**；普通履约接口与交票协同严禁泄露单价、总额、税额或毛利，本人交票原件仅提交人可读；服务端按细分 capability 权限与 PassAuth 汇报树（`subordinateAccountIds`）强制鉴权。
- **详细规范**：[Pacta 业务规则](../../../docs/domain/pacta-rules.md)、环境变量见 `.env.example`。

```bash
npm run dev:pacta
npm --workspace ./backend/apps/pacta run test:run
npm --workspace ./backend/apps/pacta run lint
npm --workspace ./backend/apps/pacta run build
```
