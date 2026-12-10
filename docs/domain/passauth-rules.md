# PassAuth 业务规则

定义 PassAuth（账号）的持久化边界与操作口径；认证与锁细节见 [auth-boundaries.md](../architecture/auth-boundaries.md)，通用 UI 规范见 [DESIGN.md](../../DESIGN.md)。

- **持久化唯一边界**：仅存共享账号、密码哈希、状态、会话、两档系统身份（系统管理员/普通用户）、8 款可授权业务 App grant、本人四值主题偏好、跨软件岗位模板、组织汇报树（`subordinateAccountIds`）与登录限流桶（由 `schemaWhitelist.test.ts` 锁死）；**绝不存子应用业务数据或细分权限副本**。
- **核心入口**：`/trada/` 门户称「所有应用」；应用切换顶栏称「应用选择」；个人层称「飞书账号」，管理员层称「飞书集成」（仅 Seal 与 Expenses，收口广荟食品单飞书）。
- **只读模拟**：系统管理员按目标成员视角只读排查全部已开通应用与 `/trada/`，期间全站拒写且屏蔽账号机密接口。
- **UI 适配**：登录/强制改密全屏页属 `AppShell` 外认证例外（见 `trada-ui-design-system.md` 例外登记表）。
