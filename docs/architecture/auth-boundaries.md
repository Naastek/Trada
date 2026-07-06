# 统一认证边界

本文档收拢 Trada 统一登录、账号中心和跨应用身份边界。它描述目标架构和迁移规则；当前已经实现到哪个阶段，以代码和部署文档为准。

## 目标

FormDesk、Stoka、Seal 和 platform host 共用一套登录入口，同时保持业务数据、业务权限、操作日志、备份和模块配置隔离。

共享认证只解决“这个人是谁、账号是否可用、是否已经登录”。业务模块自己决定“这个人在本模块能做什么”。PassAuth 可以作为管理员统一入口，通过模块内部管理 API 查询和设置模块业务权限，但权限数据、校验和操作日志仍归模块自己。

## 共享 Auth 可拥有的数据

共享 platform/auth 只能拥有：

- 账号用户名
- 账号显示名
- 密码哈希
- 账号状态，例如 active 或 disabled
- 登录 session 状态
- 平台管理员标记，也就是账号类型
- 必要的账号创建/更新时间
- 模块访问授权，例如账号是否可以打开 FormDesk、Stoka 或 Seal

`authUserId` 是 FormDesk、Stoka 和 Seal 之间唯一稳定的身份桥。

## 共享 Auth 禁止拥有的数据

共享 platform/auth 不应保存或管理：

- FormDesk 电话、签章、客户权限、客户资料、主体、上游、产品、合同、仓库、PDF/export 数据和 FormDesk 备份策略。
- Stoka 角色、模块权限、客户、港口大仓、产品、客户计划、客户订单、库存、船期安排、计算结果、操作日志、备份和业务表。
- Seal 用印记录、OA 审批截图、上传原件、规范 PDF、归档 PDF、印章/签名资产版本、全文搜索索引、OCR/摘要结果、Seal 审计日志和用印权限。
- 跨模块业务权限的持久化副本。PassAuth 可以转发管理员操作给模块内部 API，但不能在共享 auth 表中保存这些业务权限。
- 跨模块业务操作日志。

## 模块本地身份

FormDesk、Stoka 和 Seal 都可以在本地业务库中保存 `auth_user_id` 映射。

FormDesk 本地 profile 可以保存：

- 姓名或展示名
- 电话
- 签章图片
- FormDesk 客户权限
- FormDesk 专属配置

Stoka 本地 profile 可以保存：

- 展示名
- Stoka 角色
- Stoka 状态
- Stoka 模块权限
- 操作日志归属
- 备份和恢复操作归属

Seal 本地 profile 可以保存：

- 展示名
- Seal 本地状态
- 用印记录和归档操作归属
- 印章库、签名库和用印权限归属
- 审计日志归属

## 当前部署路由

当前代码和部署文档采用 `/trada/` 下的模块前缀路由，避免和同服务器其它项目冲突：

- `/trada/`：应用切换器。它检查 PassAuth 会话，已登录时展示 FormDesk、Stoka、Seal 和 PassAuth 入口，未登录时进入统一登录页。
- `/trada/login`：共享登录页。
- `/trada/formdesk`：FormDesk 模块。
- `/trada/stoka`：Stoka 模块。
- `/trada/seal`：Seal 用印归档模块。
- `/trada/account-center`：共享账号中心。
- `/trada/passauth/api/auth/*`：共享登录、退出、当前账号、密码和账号状态 API。
- `/trada/passauth/api/passauth/*`：PassAuth 账号中心和模块授权 API。
- `/trada/formdesk/api/*`：FormDesk API。
- `/trada/stoka/api/*`：Stoka API。
- `/trada/seal/api/*`：Seal API。

共享服务器上的非 Trada 项目、保留公网前缀、本机端口、部署目录和证书路径只记录在 `/Users/junyu/DevProjects/SC Server Info/tencent cloud 1/server-access.md` 及同目录相关文件中。Trada 的新模块、兼容路由、Nginx 模板整理和端口调整不能占用、删除或改写这些资源；如确需调整，必须先按共享服务器信息目录中的归属说明处理。

根 `/api/*` 兼容路由已退役，不能作为兼容入口、新模块或新接口的默认入口。旧写法 `/api/auth/*`、`/api/formdesk/*`、`/api/stoka/*`、`/api/seal/*` 不是当前部署事实。旧的站点根 Trada 路由 `/login`、`/formdesk`、`/stoka`、`/seal`、`/account-center`、`/passauth/api/*`、`/formdesk/api/*`、`/stoka/api/*`、`/seal/api/*` 也不是当前部署事实；如果未来要重新采用，需要同步更新 Nginx、前端 base path、部署 runbook 和测试。

## 模块进入条件

模块访问授权只表示 PassAuth 共享开关已经打开，不等于用户一定能进入模块。模块能否进入必须同时满足：

- 共享账号必须是 `active`。
- PassAuth 对应模块 grant 必须 enabled。
- 模块本地 profile 必须存在，并关联同一个 `auth_user_id`。
- 模块本地 profile 必须满足本模块状态要求，例如 Stoka 本地账号必须是 `active`。
- 进入模块后的业务能力仍由模块本地权限决定，例如 FormDesk 客户权限和 Stoka 角色权限。
- Seal 进入后的用印能力、公共印章维护、个人签名、归档和搜索权限仍由 Seal 本地规则决定。

PassAuth 打开模块 grant 时必须通过模块内部管理 API 幂等初始化对应模块的最小 profile；已经打开 grant 但缺 profile 的历史账号，PassAuth 在读取模块进入状态或业务权限前也应自动补齐。PassAuth UI 和 API 应把这些条件表达为“共享访问开关 + 模块资料状态 + 可进入状态”，避免把 module grant 保存成功误读为完整授权完成。

## 账号中心范围

账号中心直接处理共享账号字段：

- 用户名
- 显示名
- 账号创建
- 账号类型，例如普通账号或平台管理员
- 账号状态
- 密码修改或重置
- 模块访问授权
- 必要的创建/更新时间

账号中心可以作为统一入口，通过模块内部管理 API 查询和设置：

- FormDesk 客户权限。
- Stoka 角色和当前角色模型下的权限明细。
- Stoka 本地 profile 启用状态。
- Stoka 默认管理客户，用作模块页面默认筛选，不作为客户范围限制；用户可在 Stoka 系统设置自助维护，PassAuth 可作为管理员代管入口配置。
- Seal 角色和页面权限；PassAuth 只转发到 Seal 内部 API，由 Seal 本地持久化、校验和审计。
- FormDesk/Stoka/Seal 模块 profile 初始化和显示名同步。

这些数据必须继续由各自模块持久化、校验和审计。Platform 只做请求鉴权、确认门槛和转发，不在共享 auth 表中保存业务权限。

账号中心不处理：

- FormDesk 电话、签章或资料字段。
- Stoka 备份权限、操作日志权限或业务表字段。
- Seal 印章库、签名库、合同文件、用印记录、归档 PDF、搜索索引、OCR/摘要结果或审计日志。

模块权限的最终规则和数据归属必须回到各自模块管理。

业务应用内的账号入口必须收敛：

- FormDesk 显示当前账号的 FormDesk 本地 profile：角色、客户权限和签名。签名可以由本人修改；客户资料新增属于 FormDesk 本地业务，普通用户新增的客户默认只授权创建人且管理员可见，管理员可在 FormDesk 客户页调配负责用户；同名客户不重复创建，用户应找管理员开通权限。账号创建、密码和共享账号字段在 PassAuth 完成；PassAuth 通过 FormDesk 内部接口读取和调整同一份客户权限，不在 platform/auth 中保存客户归属。
- Stoka 不显示本地账号管理页面。Stoka 本地 profile 只保留 `auth_user_id` 绑定、显示名、角色、状态和操作日志归属；profile 初始化、显示名同步、角色和状态由 PassAuth 通过 Stoka 内部管理 API 调整。
- Seal 不通过 PassAuth 管理印章库、签名库、用印记录或归档。PassAuth 可以通过 Seal 内部 API 初始化/查询 Seal profile、入口状态、角色和页面权限，并转发角色/页面权限变更；Seal 应用内自行保存、校验并审计用印权限、资产版本、搜索索引和归档记录。
- 在 `PLATFORM_AUTH_MODE=required` 下，FormDesk/Stoka 的本地账号生命周期 API 必须拒绝创建账号、修改密码、重置密码、删除账号、模拟账号或直接改角色。

Stoka 当前权限模型是 role-only：PassAuth 展示“角色权限明细”，并通过 Stoka 的 `/internal/platform/users/:authUserId/role` 内部接口设置角色和状态。PassAuth 初始化新 Stoka profile 时可以按用户名传入默认角色，但角色仍由 Stoka 本地 profile 持久化和审计。默认管理客户由 Stoka 的 `/api/user-preferences/default-managed-customers` 提供用户自助设置，并由 `/internal/platform/users/:authUserId/default-managed-customers` 提供 PassAuth 管理员代管设置，只影响默认筛选，不写入 platform/auth。旧 `/internal/platform/users/:authUserId/module-permissions` 兼容接口已退役，不能重新描述成独立细粒度 module permissions。

当前 Stoka 角色或状态由 PassAuth 修改时，PassAuth 会把平台管理员的 `actorAuthUserId`、username 和 displayName 传给 Stoka 内部 API。Stoka 会优先把 `actorAuthUserId` 映射到本地用户并写入 `operation_logs.user_id`；如果平台管理员没有 Stoka 本地 profile，Stoka 仍允许本次平台管理操作，但会在 `operation_logs.new_value.platformActor` 中记录 `source=passauth`、`actorAuthUserId`、`actorUsername`、`actorDisplayName` 和 `stokaUserId=null`，避免为了审计而要求平台管理员伪装成本地业务用户。

## Session 规则

优先使用服务端 session 和安全 cookie。Stoka 已采用 Express session 方向，因此统一平台也应优先沿用这一方向，除非后续有明确理由改为显式 token session。

Session 中只保存共享身份需要的最小信息，例如 `authUserId`。不要把 FormDesk、Stoka 或 Seal 业务权限塞进共享 session。

## 账号迁移规则

从旧 FormDesk、旧 Stoka 迁移到共享 auth 时：

- 同名账号映射到一个共享 auth 账号。
- 同名账号密码哈希不一致时，不能静默选择其中一个密码源。
- 密码冲突必须由操作人选择来源或重置密码。
- FormDesk 和 Stoka 的本地 profile 必须继续分开保存。
- 迁移完成后，把共享 `auth_user_id` 写回两个模块的本地 profile。

迁移脚本必须支持 dry-run 和 apply 两种模式。

Dry-run 至少输出：

- 将创建的共享账号
- 将关联的模块账号
- 需要人工处理的冲突
- 迁移后仍未关联的模块 profile

Apply 前必须先备份 FormDesk SQLite 和 Stoka PostgreSQL。

### 账号迁移 dry-run / apply 安全契约

Phase 6 的账号迁移实现先只接受注入的已发现模块账号/profile 数据和现有共享账号记录，不能直接连接或扫描生产 FormDesk SQLite、Stoka PostgreSQL。发现层输出只包含迁移判断需要的最小身份字段：模块、本地 profile ID、用户名和密码哈希；现有共享账号记录只包含用户名和密码哈希。不能把电话、签章、客户权限、Stoka 角色、仓库、产品、备份权限或操作日志等业务字段写入 platform 表。

Dry-run 输出固定为：

```ts
type AccountMigrationDryRun = {
  createAccounts: Array<{ username: string; sources: string[] }>
  linkProfiles: Array<{ username: string; module: 'formdesk' | 'stoka'; profileId: string }>
  passwordConflicts: Array<{ username: string; sources: string[] }>
  unlinkedProfiles: Array<{ module: 'formdesk' | 'stoka'; profileId: string; reason: string }>
}
```

字段含义：

- `createAccounts`：当前共享 auth 中需要创建的账号候选；`sources` 只记录来源模块，例如 `formdesk`、`stoka`。
- `linkProfiles`：密码哈希兼容、可写回模块本地 profile 的 `auth_user_id` 关联计划。
- `passwordConflicts`：同一用户名在来源模块或现有共享账号之间存在不同密码哈希，必须人工处理；不能静默选择来源。`sources` 可包含 `platform`、`formdesk`、`stoka`。
- `unlinkedProfiles`：本轮 dry-run 不能自动关联的模块 profile，例如缺少用户名、缺少密码哈希或存在密码冲突。

Apply 必须基于最新 dry-run 结果，并同时满足：

- 操作人显式确认文本必须等于 `确认迁移`。
- 必须提供 FormDesk SQLite 备份路径。
- 必须提供 Stoka PostgreSQL 备份标识。
- `passwordConflicts` 必须为空。

Phase 6 的 apply 保持最小副作用：只执行前置条件校验并返回将创建和将关联的计划，不在 platform 中持久化任何 FormDesk/Stoka 业务字段，也不直接写入模块业务库。后续阶段如果加入真实写回，仍必须沿用上述 dry-run 输出和 apply gate。

## 回滚和验证

认证迁移文档应包含：

- FormDesk SQLite 备份命令。
- Stoka PostgreSQL 备份命令。
- 共享 auth 迁移 dry-run 命令。
- 共享 auth 迁移 apply 命令。
- 回滚命令。
- 迁移后登录验证步骤。

统一认证或账号中心相关改动完成后，至少验证：

- 登录一次后可以进入 FormDesk 和 Stoka。
- 禁用共享账号后两个模块都不可访问。
- 修改共享密码后两个模块都使用新密码。
- 普通用户无法进入账号中心。
- FormDesk 内只能维护自己的签名，并只能查看自己的角色和客户权限。
- Stoka 内不显示账号管理入口，也不请求本地账号列表。
- FormDesk 客户权限通过 PassAuth 调整后仍只保存在 FormDesk。
- Stoka 角色或业务权限通过 PassAuth 调整后仍只保存在 Stoka，并由 Stoka 写操作日志。

## 隔离检查

涉及 platform/auth 的改动完成后，使用搜索确认没有把业务字段持久化到共享 auth：

```bash
rg -n "signature|phone|customerIds|backup|operationLog|warehouse|product" backend/apps/platform frontend/apps/platform packages/shared
```

命中结果必须逐条解释；共享 auth 不应持久化业务数据。
