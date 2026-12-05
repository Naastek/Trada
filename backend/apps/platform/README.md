# PassAuth 后端（`@trada/platform-api`）

PassAuth（账号）后端服务，承担全站统一登录、服务端会话与信任设备、两档系统身份（`系统管理员 / 普通用户`）、9 个可授权业务 App 的 `module_grants`、跨软件岗位模板（`platform_role_templates`）、组织汇报树（`manager_account_id` → `subordinateAccountIds`）、本人四值主题偏好、只读模拟与模块权限内部转发。

- **存储与隔离**：独立 SQLite（`PLATFORM_SQLITE_PATH`）及同目录跨进程管理员全局锁库 `<PLATFORM_SQLITE_PATH>.admin-operation-lock.sqlite`；严禁持久化任何子应用业务数据或细分权限副本。可选托管独立飞书个人身份库（`packages/feishu-identity`）与飞书回调准入（`backend/integrations/feishu-ingress`）。
- **详细规范**：[PassAuth 业务规则](../../../docs/domain/passauth-rules.md)、[统一认证与权限边界](../../../docs/architecture/auth-boundaries.md)、[部署约束](../../../docs/runbooks/platform-auth-deployment.md)。

```bash
# 参考 .env.example 配置本地环境（默认端口见 app-manifest.json）
npm run dev:platform
npm --workspace ./backend/apps/platform run test:run
npm --workspace ./backend/apps/platform run lint
npm --workspace ./backend/apps/platform run build
```
