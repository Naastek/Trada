# 统一认证与权限边界

本文规定 Trada 统一登录、PassAuth 账号中心、各应用细分权限、会话硬门禁及跨应用身份隔离边界。

## 1. 两档系统身份、岗位模板与权限归属

全站 10 个运行中应用（PassAuth 宿主 + 9 个可授权业务 App）已彻底取消子软件内固定角色单选，收口为 **两档系统身份 + 跨软件岗位模板 + 各应用细分功能权限**：

- **两档系统身份**：`系统管理员` / `普通用户`。各应用侧栏左下角与权限界面统一展示这两档身份。`系统管理员` 免单应用 grant，访问全部运行中应用并按各应用最高权限生效（账号停用、临时密码改密与会话门禁仍适用）；`普通用户` 须在 PassAuth `module_grants` 显式开通目标业务应用（新账号与新增业务应用默认均不开通），并受各应用细分权限与数据范围约束。
- **岗位模板与组织汇报树**：管理员在 PassAuth（`/trada/passauth/`）维护跨软件岗位模板（`platform_role_templates`）与组织汇报树（`manager_account_id`）。套用模板时经各应用内部管理 API 同步各应用细分功能权限与数据范围，仍支持按人微调；`/internal/passauth/module-access/:moduleKey` 返回递归下属 `subordinateAccountIds`，供支持按负责人隔离的模块放行上级查看下属记录。
- **权限归属严格隔离**：PassAuth 只做统一编排与转发，**绝不在共享 auth 表持久化任何子应用的业务数据或细分业务权限副本**（表/列精确白名单由 `backend/apps/platform/server/db/schemaWhitelist.test.ts` 强制锁死）；细分权限持久化、服务端逐接口强制校验与审计留归各应用自有数据库。

| 应用 | 细分权限与数据范围归属（持久化位置） |
| --- | --- |
| **PassAuth** | 共享账号、密码哈希、状态、会话、两档系统身份、9 个业务 App grant、本人四值主题偏好、岗位模板、汇报树、登录限流桶（独立 SQLite） |
| **FormDesk** | 细分功能权限与制单客户范围（本地 SQLite）；个人签名统一托管于 Folio |
| **Stoka** | 细分功能权限、客户范围 `user_customer_scopes`（不入 PassAuth）及个人默认/负责客户（Core PG `stoka.*`）；敏感系统备份/恢复权限禁止下放 |
| **Pacta** | 细分功能权限（合同商业条款、履约、业务费用、交票等）与集团/汇报树范围（Core PG `pacta.*`）；禁读 Richer 财务敏感表 |
| **Richer** | 细分功能权限（看板查看、AR/AP 核销、利润核实等）与汇报树范围（Core PG `public.*`） |
| **Seal** | 细分功能权限、用印归档与广荟食品飞书连接配置（独立 SQLite；签章资产只读 Folio） |
| **Expenses** | 无本地 profile；`expenses_capability_overrides` / `audit` 持久化细分权限（独立 SQLite），报销记录按 `authUserId` 严格本人隔离，管理员维护规则与广荟飞书连接 |
| **Calculator** | 无本地 profile；`calculator_capability_overrides` / `audit`（独立 SQLite），测算记录按 `authUserId` 严格本人隔离（含管理员） |
| **Folio** | 无本地 profile；Core PG `folio` schema 的 `folio_capability_overrides` / `audit` 与 `capabilityPolicy.ts` 严格区分 `records.view`、`records.create`、`records.edit`、`attachments.upload`、`contacts.*`、`tasks.*`、`sync.run`、`system.manage`（**开通 Folio 不等于拥有编辑权限**） |
| **Label** | 无本地 profile；`label_capability_overrides` / `audit`（独立 SQLite），标签模板按 `authUserId` 严格本人隔离；服务端用专用 `FOLIO_LABEL_TOKEN` 只读调用 Folio 目录 |

> 历史数据库中的旧角色列与 `module_grants.display_label` 仅作底层兼容保留，不作为前端固定角色单选入口。修改备注走独立 `role-label` 接口，不能顺带重新打开已收回的 App grant。

## 2. 模块进入条件与管理员操作线性化

进入任一受保护业务模块须同时满足：① 共享账号 `active`；② `mustChangePassword = false`（临时密码会话只允许查当前会话、改密与退出）；③ 普通用户具备该应用 enabled grant（系统管理员免 grant）；④ 需要本地 profile 的应用存在关联同一 `auth_user_id` 且处于激活态的 profile（开通 grant 或读取权限前由 PassAuth 幂等补齐，并在 UI 清晰区分“共享开通开关”与“模块资料状态”）。在 `PLATFORM_AUTH_MODE=required` 下，业务应用拒绝一切本地建号、改密、删号或绕过 PassAuth 改角色请求。

- **跨进程全局线性化锁**：PassAuth 所有管理员写入与模块权限转发（`serializePlatformAdminOperation`）先过进程内 FIFO，再在派生锁库 `<PLATFORM_SQLITE_PATH>.admin-operation-lock.sqlite` 执行非阻塞 `BEGIN IMMEDIATE`（竞争用异步重试，不阻塞事件循环），持锁至远端副作用与本地提交全部完成，并在获锁后重读 actor 防撤权并发绕过。等待超时返回可重试 `503`；业务已提交但远端终态同步或释放锁失败返回不可重试的 `committed: true, retryable: false`；SQLite `COMMIT` 未知结果严禁自动重试。
- **跨 App 统一保存语义**：保存多个 App 权限时按 App 顺序提交并独立更新各 App 编辑基线，遇失败即停且不宣称跨 App 原子回滚；同时修改账号类型与业务权限时，先逐 App 保存业务权限再调整账号类型。
- **无本地 profile 四应用权限运维（Expenses / Calculator / Folio / Label）**：四应用通过受 `TRADA_INTERNAL_TOKEN` 保护的内部接口由 PassAuth 读写能力覆盖（乐观版本校验 + 同事务写审计），系统管理员不可被降权；各服务独占 `capabilities/internal.env`，轮换 `TRADA_INTERNAL_TOKEN` 须走正式发布全量同步；账号擦除工具（`trada/tooling/account-erasure/delete-auth-user.mjs`）先冻结目标账号并验证在线备份，再清理权限覆盖并按 pseudonym 规则匿名化审计记录（不依赖已废弃的旧 Folio SQLite 参数，须以现行 Core PG/SQLite 适配为准）。

## 3. 会话规则、只读模拟与 MFA 边界

- **服务端会话与 Cookie**：HttpOnly、SameSite=Lax（生产必开 `Secure`），服务端仅存凭据哈希。普通会话 1 小时闲置 / 8 小时绝对过期；勾选「信任此设备」（临时密码登录禁用）在可见页活跃操作时通过 `POST /trada/passauth/api/auth/session` 滚动续期 30 天（后台轮询与鉴权不续期）；改密、重置密码或移除设备即刻撤销原信任会话。
- **401 硬门禁与跨标签页退出**：全部运行中 App 接入 `@trada/ui/sessionGuard`，任一已认证请求返回 `401` 立即弹出不可关闭 `SessionExpiredDialog` 阻断交互。主动退出须先等待 PassAuth `/auth/logout` 与必要模块本地撤销全部成功，再调用 `notifySessionRevoked()` 经非敏感 nonce 通知同源标签页进入硬门禁（失败保留重试，绝不假退出）。`/trada/` 门户每次加载、聚焦与点击卡片前均实时核验会话。
- **只读模拟（`passauth_readonly_preview`）**：系统管理员按目标成员真实权限与已开通范围只读查看全部已开通业务应用与 `/trada/` 主页，不要求管理员本人预先在目标应用建有本地 profile；模拟期间服务端与前端拒绝全部写操作、profile 自动创建及密码、会话/信任设备、飞书换绑等账号机密接口。
- **MFA（未启用）**：共享账号库保留预留列与 `platform_mfa_login_challenges` 表，当前无 API/前端入口（回归测试断言返回 `404`），启用前不删表列也不得宣称为已交付能力。

## 4. 飞书个人身份与应用配置分离

`packages/feishu-identity/` 使用独立 SQLite（`FEISHU_IDENTITY_SQLITE_PATH`，生产默认关闭，仅显式 `TRADA_FEISHU_IDENTITY_ENABLED=1` 装配），由 PassAuth 托管 HTTP API，与 PassAuth 账号库严格分库。个人身份以经 OAuth 验证的 `tenant_key + user_id` 为桥，同租户下供 Seal 与 Expenses 复用；`open_id` 与仅凭名称的旧记录不自动提升；撤销使用版本比较防旧证明复活。App Secret、审批定义、收款账户与历史审批归属仍留在 Seal / Expenses 各自数据库，详情见 [飞书共享身份启用](../runbooks/feishu-identity-enablement.md)。
