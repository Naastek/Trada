# 统一认证与权限边界

## 1. 两档系统身份、岗位模板与权限归属

全站 10 款运行中应用统一采用 **两档系统身份（`系统管理员` / `普通用户`）+ 跨软件岗位模板 + 各应用细分权限**（已彻底取消子软件固定角色单选）：

- `系统管理员` 免单应用 grant 并按各应用最高权限生效（停用、改密与会话门禁仍适用）；`普通用户` 须在 PassAuth `module_grants` 显式开通目标应用，并受各应用细分 capability 与数据范围约束。
- PassAuth 维护跨软件岗位模板（`platform_role_templates`）与组织汇报树（`manager_account_id`），经 `/internal/passauth/module-access/:moduleKey` 返回递归下属 `subordinateAccountIds`。
- **持久化严格隔离**：PassAuth 绝不存子应用业务数据或细分权限副本（由 `backend/apps/platform/server/db/schemaWhitelist.test.ts` 锁死）；各应用细分权限与范围独立留归自有库（无本地 profile 的 Expenses / Calculator / Folio / Label 通过受 `TRADA_INTERNAL_TOKEN` 保护的内部接口由 PassAuth 读写能力覆盖，**开通 Folio 不等于拥有编辑权**）。

## 2. 跨进程线性化锁与账号擦除

- PassAuth 管理员写入与权限转发（`serializePlatformAdminOperation`）走进程内 FIFO + 派生锁库 `<PLATFORM_SQLITE_PATH>.admin-operation-lock.sqlite` 非阻塞 `BEGIN IMMEDIATE`，获锁后重读 actor 防撤权并发绕过；等待超时返回 `503`，本地提交后远端终态失败返回 `committed: true, retryable: false`，SQLite `COMMIT` 未知结果禁自动重试。
- 多 App 权限保存按序提交、遇错即停不宣称跨 App 原子回滚；同时改账号类型与业务权限时先保存业务权限再改账号类型。
- 账号擦除（`trada/tooling/account-erasure/delete-auth-user.mjs`）先冻结账号并验证在线备份，再清理能力覆盖并匿名化审计记录。

## 3. 会话、只读模拟与飞书身份隔离

- **会话 Cookie**：HttpOnly、SameSite=Lax（生产必开 `Secure`），服务端仅存凭据哈希；普通会话 1h 闲置 / 8h 绝对过期，信任设备仅可见页活跃续期 30d；改密/重置/移除设备即刻撤销原会话。
- **401 硬门禁**：全站接入 `@trada/ui/sessionGuard`，任一 401 立即弹出不可关闭 `SessionExpiredDialog`；主动退出须等待远端与本地撤销成功再广播 `notifySessionRevoked()`。
- **只读模拟（`passauth_readonly_preview`）**：管理员按目标成员真实范围只读查看，不要求管理员有目标应用本地 profile；模拟期间全站拒绝一切写操作、profile 自动创建及账号机密接口。
- **MFA**：仅保留预留表列，无 API/前端入口（回归测试断言 `404`）。
- **飞书个人身份**：`packages/feishu-identity/` 独立 SQLite（默认关，显式 `TRADA_FEISHU_IDENTITY_ENABLED=1` 开启），以经 OAuth 验证的 `tenant_key + user_id` 供 Seal/Expenses 复用；应用 Secret 与审批配置留归各应用自有库。
