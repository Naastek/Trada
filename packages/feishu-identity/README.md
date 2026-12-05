# Shared Personal Feishu Identity（`@trada/feishu-identity`）

独立 SQLite 个人飞书组织身份库，由 PassAuth 托管认证接口，不修改 PassAuth 账号表、会话、module grant 或任何业务权限。

- **核心不变量**：以经来源应用 OAuth 验证的 `tenant_key + user_id` 作为同租户跨应用（Seal / Expenses）共享键；同名组织与裸 `open_id` 不可自动提升；遇到冲突保留原始绑定、派生关系不可用交管理员核对；撤销采用版本比较，旧证明不可复活。
- **默认关闭与隔离**：生产默认关闭，显式设置 `TRADA_FEISHU_IDENTITY_ENABLED=1` 且指定独立 `FEISHU_IDENTITY_SQLITE_PATH`（不得复用账号或业务库）才装配；开关关闭时全局「我的飞书账号」仅作为各应用原有绑定的统一入口。
- **持久化、初始化、备份与回滚**：详见 [飞书共享身份启用手册](../../docs/runbooks/feishu-identity-enablement.md)。

```bash
npm run test:run --workspace @trada/feishu-identity
```
