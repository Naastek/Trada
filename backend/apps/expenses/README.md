# Expenses 后端（`@trada/expenses-api`）

Expenses（报销）后端服务，承接发票 OCR 识别（消费 `packages/document-text`）、分类规则引擎、双层附件（整单附件 + 发票附件）连续页码无损合并 PDF 与 Excel 导出、广荟食品单飞书原生审批提交与退回重提。

- **存储与隐私边界**：独立 SQLite 与 `EXPENSES_STORAGE_DIR`；无本地 profile，细分权限存于 `expenses_capability_overrides`；报销批次、文本收款账户（AES-256-GCM 加密）与个人「报销历史」（保留本人最近 **6 笔**完整归档支持全附件一键合并打印，超限转 `pruned` 摘要）按 `authUserId` 严格隔离，管理员亦不可越权读取。每日宿主机备份仅覆盖 SQLite 文字数据（`expenses_attachments=excluded`）。
- **详细规范**：[Expenses 业务规则](../../../docs/domain/expenses-rules.md)、[广荟飞书报销配置](../../../docs/integrations/expenses-feishu-setup.md)、环境变量见 `.env.example`。

```bash
npm run dev:expenses
npm --workspace ./backend/apps/expenses run test:run
npm --workspace ./backend/apps/expenses run lint
npm --workspace ./backend/apps/expenses run build
```
