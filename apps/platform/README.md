# Trada Platform / PassAuth

Platform 是 Trada 的共享登录、会话加载、模块切换和账号中心壳层。当前 PassAuth 已包含服务端认证、账号中心、模块授权和模块业务权限转发能力。

Platform/PassAuth 只能持久化共享账号用户名、显示名、密码哈希、账号状态、平台管理员标记、登录 session 状态和模块访问授权。

PassAuth 管理员界面可以通过 FormDesk/Stoka 的内部管理 API 查询和设置模块业务权限，例如 FormDesk 客户权限和 Stoka 角色权限。FormDesk 和 Stoka 的业务 profile、业务权限、操作日志、备份和业务数据必须继续留在各自应用中。

## 本地运行

```bash
npm --workspace ./apps/platform run dev
```

默认服务端端口为 `5176`，SQLite 路径为 `data/platform.sqlite`，可通过 `PLATFORM_SQLITE_PATH` 覆盖。

生产环境必须设置非默认 `PLATFORM_SESSION_SECRET`。如需启动时创建初始平台管理员，显式设置：

```bash
PLATFORM_INITIAL_ADMIN_USERNAME=admin
PLATFORM_INITIAL_ADMIN_PASSWORD=<set-locally>
```

详细规则见：

```text
../../docs/architecture/auth-boundaries.md
```
