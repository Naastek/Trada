# 2026-05-03 架构、兼容数据与端口配置审计

## 范围

- 本地仓库：`/Users/junyu/DevProjects/Trada`
- 已检查应用：`apps/formdesk`、`apps/stoka`、`apps/platform`、`trada/foundation/shared`
- 已检查支撑文件：`README.md`、`AGENTS.md`、`trada/docs/architecture/auth-boundaries.md`、`docs/domain/stoka-rules.md`、`trada/docs/ui/trada-ui-design-system.md`、`docs/ops/platform-auth-deployment.md`、`trada/docs/ops/online-dual-app-runbook.md`、`docs/ops/nginx-trada-dual-app.conf`、Stoka Docker Compose、各应用 `package.json`、各应用 `vite.config.ts`、运行时 env 加载逻辑、迁移/seed/备份代码、平台/模块内部管理 API、权限测试，以及前端 API 调用代码。

本审计只列出当前仓库代码能支撑的问题，不列没有证据的猜测。

> 2026-06-08 更新：本文是历史审计记录，正文中的“仍保留”“暂不删除”和退休 gate 状态反映 2026-05-03 当时情况。当前运行时兼容面已经按 [2026-05-07 全库清理计划](./2026-05-07-repo-cleanup-plan.md) 退役：根 `/api/*` FormDesk 代理、FormDesk/Stoka `/api/users*` 410 路由、FormDesk impersonation 拒绝路径、Stoka `module-permissions` 兼容接口和 `shared_password_aliases` 登录别名均不再作为当前能力。

## 摘要

当前最明确的问题不是某个端口本身“错了”，而是运行拓扑分散在多处，并且每处使用不同机制：

- 服务监听端口由各后端 env 默认值决定。
- 本地开发代理目标硬编码在各应用 Vite 配置里。
- 生产反向代理目标硬编码在 Nginx 模板和测试里。
- Stoka Docker Compose 硬编码容器端口和宿主机绑定。
- 前端应用使用构建时 API base path 或根据路径推断 API base path，没有运行时设置界面。
- PassAuth 调用模块内部 API 的 URL 只靠 env 配置，没有 UI 诊断，也没有运行时配置入口。

当前没有证据显示 `trada/foundation/shared` 或 Platform SQLite schema 持久化了 FormDesk/Stoka 业务数据。当前共享边界总体被遵守：Platform 保存共享账号、session、旧密码别名、模块授权和平台审计日志；业务权限通过模块内部 API 获取和写入，没有持久化到 Platform 业务表。

但统一平台的权限落地仍有几处别扭的真实问题：

- PassAuth 的“模块访问授权”和模块本地 profile 关联是两个 gate。前者保存成功并不等于用户一定能进入模块；后者缺失时模块仍会拒绝。
- PassAuth 的业务权限聚合把 FormDesk 和 Stoka 重新绑成 all-or-nothing，违背了“业务权限归模块隔离”的运行体验。
- Stoka 角色从 PassAuth 修改时，早期实现要求平台管理员自己也有关联的 Stoka 本地账号；Phase 5 已改为 platform actor snapshot 审计，不再阻止合法平台管理操作。
- Stoka 操作日志前端入口和后端权限不一致，部分无权限角色能看到入口，但后端 403 被前端吞成空表。
- 本地架构文档与部署文档的目标路由不一致，会误导后续实现者。

## 已确认的架构问题

> 2026-05-03 执行更新：本节保留原始审计事实作为问题来源。已在本轮修复或修正文档口径的条目会在标题标注“已处理”，具体完成项见各 Phase checklist。

### A1. 运行拓扑没有单一事实来源

证据：

- FormDesk 后端在 `apps/formdesk/server/runtimeConfig.ts` 默认 `PORT=8791`。
- Stoka 后端在 `apps/stoka/server/env.ts` 默认 `PORT=3000`。
- PassAuth 后端在 `apps/platform/server/env.ts` 默认 `PORT=5176`。
- 早期本地开发代理在 `apps/formdesk/vite.config.ts`、`apps/stoka/vite.config.ts`、`apps/platform/vite.config.ts` 中硬编码这些默认值；Phase 8 后已改为 env override + 集中默认值。
- 生产代理目标重复写在 `docs/ops/nginx-trada-dual-app.conf`，并被 `docs/ops/nginx-trada-dual-app.test.mjs` 断言。
- 早期 Stoka Docker Compose 同时硬编码 `PORT: 3000` 和 `127.0.0.1:3000:3000`；Phase 8 补丁后已改为 `STOKA_PORT`，默认仍为 `3000`。

影响：

修改任一后端端口，都需要同步调整 env、开发代理、反向代理、Docker、测试和文档。前端 UI 无法展示或校验当前真实拓扑，操作人只能看到模块访问失败，而看不到具体是哪个服务 URL 配错。

### A2. PassAuth 业务权限管理是聚合失败模式，并且内部管理客户端是全局开关（已处理）

证据：

- `apps/platform/server/createApp.ts` 用一个 `Promise.all` 同时加载 FormDesk 和 Stoka 业务权限。
- 如果其中一个模块内部 URL 不通或指向错误端口，整个 `GET /api/passauth/accounts/:id/business-permissions` 会失败，而不是展示可访问模块的数据和不可访问模块的明确错误。
- `apps/platform/server/env.ts` 给 `FORMDESK_INTERNAL_BASE_URL` 和 `STOKA_INTERNAL_BASE_URL` 提供默认值，但 `apps/platform/server/moduleAdminClient.ts` 仍只返回一个全局客户端。代码层面只要 FormDesk base URL、Stoka base URL 或 `TRADA_INTERNAL_TOKEN` 任一标准化后为空，整个客户端就是 `null`；按当前运行时配置，最常见的全局开关是缺少 `TRADA_INTERNAL_TOKEN`，这会让两个模块的业务权限管理都变成 `503 模块权限管理未配置`。

影响：

这在 UI 边界上把两个本应隔离的模块耦合在一起。Stoka 内部 URL 出问题时，业务权限聚合读取会整体失败，FormDesk 客户权限区也无法正常展示；缺少全局内部 token 时，两个模块的业务权限管理会一起不可用，虽然 FormDesk 数据和 Stoka 数据本应独立。

执行结果：

- `GET /api/passauth/accounts/:id/business-permissions` 已改为模块级 `{ ok, data, error }` 结果。
- FormDesk 与 Stoka 读取失败已拆开，一个模块失败不会遮住另一个模块的业务权限数据。
- `createHttpModuleAdminClient` 已允许 FormDesk/Stoka 内部 base URL 单独缺失，并在调用对应模块时返回模块级未配置错误。

### A3. 生产路由仍保留根 `/api/` 到 FormDesk 的兼容入口

证据：

- `docs/ops/nginx-trada-dual-app.conf` 既把 `/formdesk/api/` 代理到 FormDesk，也把根 `/api/` 代理到 FormDesk。
- `apps/formdesk/src/App.tsx` 未设置 `VITE_API_BASE_PATH` 时默认请求 `/api`。

影响：

这个路由是有用的兼容 fallback，但也是架构残留。未来新模块可能误用根 `/api`，绕开预期的 `/formdesk/api`、`/stoka/api`、`/passauth/api` 边界。

### A4. Stoka 生产静态资源服务方式与 FormDesk/PassAuth 不对称

证据：

- FormDesk 和 PassAuth 静态壳层部署到 `/var/www/...`。
- Stoka 的 `/stoka/` 和 `/stoka/assets/` 通过 `127.0.0.1:3000` 的 Stoka app 容器代理。

影响：

这不一定是错误，但它让 Stoka 后端端口同时承载 API 和静态 UI 壳层。如果 Stoka app 进程不可用或端口变更，API 和静态 UI 会一起中断；FormDesk 与 PassAuth 则不是这种耦合方式。

### A5. Stoka 备份实现与文档中的完整 PostgreSQL 规则不一致（文档已处理）

证据：

- `docs/domain/stoka-rules.md` 写明 Stoka 备份应包含“完整 PostgreSQL 数据库”，恢复也应只接受系统生成格式的 PostgreSQL 备份文件。
- `apps/stoka/server/modules/backup/backupRoutes.ts` 当前写入和读取的是带 `schemaVersion` 的 JSON 备份 payload。
- 当前实现只备份 `backupTables` 白名单，范围从 `products` 到 `alerts`。
- 该白名单不包含 `users`、`operation_logs`、`backup_files`、`restore_jobs`、session/auth 相关表，也不包含白名单外的其他数据库状态。
- 恢复时只删除并插入白名单表，同时围绕恢复任务新写 `backup_files`、`restore_jobs` 和 operation log。

影响：

这是架构和业务规则不一致，不只是旧数据兼容问题。当前实现可能适合作为“应用层业务数据备份”，但它不是完整 PostgreSQL 数据库备份。如果操作人相信文档里的规则，就会误以为用户状态、操作日志、备份元数据、恢复历史和认证/session 状态都已纳入备份。

执行结果：

- `docs/domain/stoka-rules.md` 已修订为“双层定义”：Stoka UI 备份是应用层业务数据 JSON 快照；完整 PostgreSQL 灾备由运维 `pg_dump` / `pg_restore` 处理。

### A6. 模块访问授权不是完整的模块可进入条件

证据：

- PassAuth 的 `PUT /api/passauth/accounts/:id/module-grants/:moduleKey` 只写 Platform 的模块授权开关。
- PassAuth 的 `/internal/passauth/module-access/:moduleKey` 只校验共享账号和模块授权开关。
- FormDesk 在 `PLATFORM_AUTH_MODE=required` 下还会用 `authUserId` 查 FormDesk 本地用户；查不到时返回 `FormDesk 本地账号不存在`。
- Stoka 在 `PLATFORM_AUTH_MODE=required` 下还会用 `authUserId` 查 active Stoka 本地用户；查不到或停用时返回 `Stoka 本地账号不存在或已停用`。
- PassAuth UI 的模块访问开关显示“已开通共享访问”，业务权限区才单独提示“没有关联本地账号”。这两个状态没有被合成一个明确的“能否进入模块”的结果。

影响：

管理员可能以为“开通 Stoka 模块访问”已经完成授权，但用户实际仍因缺少 Stoka 本地 profile、`auth_user_id` 未回填或本地状态 inactive 无法进入模块。这是统一平台权限落地中最容易误判的点。

### A7. Stoka 角色管理要求平台管理员也必须关联 Stoka 本地账号（已在 Phase 5 修复）

证据：

- PassAuth 修改 Stoka 角色时会把当前平台管理员 `actorAuthUserId` 传给 Stoka 内部 API。
- 早期 Stoka 内部 API 会查操作人自己的 Stoka 本地用户；没有映射时返回 `PassAuth 操作人未关联 Stoka 本地账号`。
- Phase 5 后 `apps/stoka/tests/integration/platformAdmin.test.ts` 已翻转为：unmapped platform actor 可以修改 Stoka 角色，但 operation log 写入 `new_value.platformActor`，且 `operation_logs.user_id` 为 `null`。

影响：

这保证了 Stoka 操作日志能归属到 Stoka 本地用户，但也让“PassAuth 平台管理员”不是完整的 Stoka 管理条件。一个合法平台管理员如果没有 Stoka 本地 profile，就无法在 PassAuth 中修改 Stoka 角色。这与文档里“PassAuth 可以作为管理员统一入口调用 Stoka 内部管理 API”的直觉不完全一致，需要在产品逻辑和文档中明确。

### A8. Stoka 操作日志前端入口与后端权限不匹配（已处理）

证据：

- Stoka 后端 `GET /api/operation-logs` 要求 `admin` 或 `planner`。
- Stoka 前端导航中的“操作日志”没有设置 `adminOnly`，因此所有角色都会看到入口。
- 前端 `optionalRows('/api/operation-logs')` 会把加载失败吞成空数组，无权限角色看到的是空日志页面，而不是明确无权限。

影响：

这是实际的前后端权限体验不一致。无权限用户不会拿到数据，但 UI 会暗示该功能可用，只是“没有记录”。这会掩盖权限问题，也不符合统一权限环境下应清晰展示可用能力的要求。

执行结果：

- Stoka 操作日志导航已改为只对 `admin`、`planner` 可见。
- 无权限角色不再请求 `/api/operation-logs`。
- 当前页是操作日志时，401/403 不再被吞成空表；非日志页的日志加载失败不会阻塞其它工作区。

### A9. 统一认证文档的目标路由与当前部署路由不一致（文档已处理）

证据：

- `trada/docs/architecture/auth-boundaries.md` 写的目标 API 是 `/api/auth/*`、`/api/formdesk/*`、`/api/stoka/*`。
- `docs/ops/platform-auth-deployment.md`、`trada/docs/ops/online-dual-app-runbook.md` 和 Nginx 模板实际使用 `/passauth/api/auth/*`、`/passauth/api/passauth/*`、`/formdesk/api/*`、`/stoka/api/*`。
- 当前前端也按部署路径工作：PassAuth 在 `/passauth` 下推断 `/passauth/api`，FormDesk/Stoka 部署时依赖各自模块前缀。

影响：

这不是运行时 bug，但会误导后续平台化开发。新功能如果按旧文档实现 `/api/formdesk/*` 或 `/api/stoka/*`，可能和当前部署代理、前端 base path、根 `/api` 兼容路由发生冲突。

执行结果：

- `trada/docs/architecture/auth-boundaries.md`、`docs/ops/platform-auth-deployment.md` 和 `trada/docs/ops/online-dual-app-runbook.md` 已明确当前部署契约是 `/passauth/api/*`、`/formdesk/api/*`、`/stoka/api/*`。
- 根 `/api/*` 已明确为 FormDesk 兼容路由，不作为新接口默认入口。

### A10. Stoka `module-permissions` 内部接口像兼容别名，不是独立权限模型

证据：

- PassAuth 当前只调用 Stoka `/internal/platform/users/:authUserId/role`。
- Stoka 仍保留 `/internal/platform/users/:authUserId/module-permissions`，但它使用同一个 `roleUpdateSchema`，最终仍然更新 role/status，并返回 `mode: 'role-only'`。
- 测试明确说明“role is the only representation”。

影响：

这不是数据越界，但命名会让人以为 Stoka 已经有独立的细粒度 module permissions。当前真实模型仍是 role-only。文档和 UI 应继续说“角色权限明细”，避免把这个内部兼容接口扩展成假的权限模型。

## 前端 UI 无法设置的后台端口和内部 URL

以下是当前确认存在、但无法在前端 UI 中设置或调整的后台端口和内部 URL。

| 范围 | 当前配置来源 | 前端行为 | 风险 |
| --- | --- | --- | --- |
| FormDesk API 监听端口 | `apps/formdesk/server/runtimeConfig.ts`，`PORT` 默认 `8791` | 无 UI；FormDesk 前端请求 `/api` 或构建时 `VITE_API_BASE_PATH` | 改端口必须在 UI 外同步调整 env 和代理 |
| Stoka API 监听端口 | `apps/stoka/server/env.ts`，`PORT` 默认 `3000` | 无 UI；Stoka 前端请求 `/api` 或构建时 `VITE_API_BASE_PATH` | 改端口必须同步调整 env、Docker、Vite proxy、Nginx |
| PassAuth API 监听端口 | `apps/platform/server/env.ts`，`PORT` 默认 `5176` | 无 UI；PassAuth 前端在部署路径下推断 `/passauth/api` | 改端口必须同步调整 env、Vite proxy、Nginx |
| FormDesk 本地开发代理目标 | `FORMDESK_DEV_SERVER_URL`，默认来自 `trada/foundation/shared/src/runtimeTopology.ts` | 无 UI | 后端端口变化需要同步 env |
| Stoka 本地开发代理目标 | `STOKA_DEV_SERVER_URL`，默认来自 `trada/foundation/shared/src/runtimeTopology.ts` | 无 UI | 后端端口变化需要同步 env |
| PassAuth 本地开发代理目标 | `PASSAUTH_DEV_SERVER_URL`，默认来自 `trada/foundation/shared/src/runtimeTopology.ts` | 无 UI | 后端端口变化需要同步 env |
| PassAuth 到 FormDesk 内部管理 URL | `apps/platform/server/env.ts`，`FORMDESK_INTERNAL_BASE_URL` 默认 `http://127.0.0.1:8791/internal/platform` | 无 UI 诊断或编辑入口 | URL 错误会阻塞 FormDesk 业务权限管理 |
| PassAuth 到 Stoka 内部管理 URL | `apps/platform/server/env.ts`，`STOKA_INTERNAL_BASE_URL` 默认 `http://127.0.0.1:3000/internal/platform` | 无 UI 诊断或编辑入口 | URL 错误会阻塞 Stoka 角色/profile 管理 |
| FormDesk/Stoka 到 PassAuth 校验 URL | 模块 env `PLATFORM_AUTH_VERIFY_URL` | 无 UI | URL 错误会破坏 `required` 模式，在 `bridge` 模式下还可能静默回退 |
| Nginx 生产代理端口 | `docs/ops/nginx-trada-dual-app.conf` | 无 UI | 需要人工部署/reload；测试断言了固定端口 |
| Stoka Docker 宿主机绑定 | `STOKA_PORT`，默认 `3000`，由 `apps/stoka/docker-compose.yml` 绑定 `127.0.0.1:${STOKA_PORT:-3000}` | 无 UI | 改端口必须同步 Nginx 和 PassAuth `STOKA_INTERNAL_BASE_URL` |

建议：

不要让普通业务操作人在 UI 中直接编辑原始监听端口。应先增加 PassAuth 管理员专用的“系统连接”查看页：展示当前配置 URL、执行连通性检查、报告具体失败模块。之后再考虑受控配置 UI，只允许调整模块内部管理 base URL。服务监听端口、Nginx 代理端口和 Docker 宿主机绑定仍应归运维配置控制，除非后续引入具备写服务配置、reload Nginx、重启服务和回滚能力的高权限部署控制器。

## 必须保留兼容的数据路径

以下路径在迁移/切换条件满足前不能删除，也不能为了“最高性能”直接绕过。

### C1. Platform auth 过渡模式

证据：

- 共享 auth mode 支持 `off`、`bridge`、`required`。
- FormDesk 和 Stoka 在 `bridge` 模式下仍允许 legacy 本地登录，在 `required` 模式下拒绝本地登录。

兼容要求：

在账号迁移、备份、模块授权和 `auth_user_id` profile 关联验证完成前，必须保留 `bridge` 模式。直接切到最高严格度会让未完成 profile 关联的用户无法进入模块。

### C2. FormDesk 和 Stoka 的 `auth_user_id` profile 映射

证据：

- FormDesk SQLite 在 repository schema 初始化时补 `auth_user_id` 并创建唯一索引。
- Stoka 有迁移 `0006_add_user_auth_user_id.sql`。
- `required` 模式按 `auth_user_id` 加载模块用户，而不是按 username。

兼容要求：

现有本地用户需要稳定的 `auth_user_id` 回填。`required` 模式故意拒绝 username-only fallback。

### C3. 旧密码别名和密码冲突迁移数据

证据：

- Platform 有 `shared_password_aliases`。
- `accountMigration.ts` dry-run 会报告密码冲突，而不是静默选择一个密码来源。
- `requiredCutover.ts` 可以把旧模块密码 hash 保存为 alias。

兼容要求：

在所有活跃用户确认或修改共享密码前，不能删除密码 alias 或密码冲突处理逻辑。

### C4. FormDesk SQLite 原地修复路径

证据：

- FormDesk repository 会补旧库缺失列，例如 `initial_password_hash`、`signature_image`、`role`、`auth_user_id`、`simulated_user_id`、签章 preset 归属/default layer 字段、客户服务公司字段和合同字段。
- 它还会修复旧默认密码状态、默认管理员 username、旧的客户简称记录、占位签名和过期模拟登录 session 数据。

兼容要求：

这些修复保护现有 SQLite 数据库。直接改成干净 schema 启动、追求最高性能，会让旧本地数据有丢失或不可访问风险。

### C5. Stoka `seed_data_migrations` 与 seed 保护

证据：

- Stoka seed 会创建 `seed_data_migrations`，并记录多条命名 seed data migration。
- Seed 不会覆盖已有产品、客户、绑定、兼容用户或已有密码。
- 生产环境创建兼容 Stoka 用户时必须显式提供密码 JSON；否则跳过。

兼容要求：

Seed 必须保持幂等和保守。更快的“清空并重新 seed”会破坏用户编辑和删除语义。

### C6. Stoka 旧备份恢复 normalize

证据：

- 备份恢复会过滤旧 `product_customer_bindings` 中非 active 的记录。
- 会丢弃废弃参数 key，并把旧 `safety_stock_ratio` 的 `0.1` 转成当前 `10`。
- 会从旧 `demand_date` 推导 `demand_start_date` 和 `demand_end_date`。

兼容要求：

在旧 JSON 备份文件不再被接受或全部迁移前，必须保留这段 normalize。它与 A5 是两件事：保留旧 JSON 备份导入兼容，并不代表长期备份架构已经确定。项目仍需决定 Stoka 文档目标是否继续是完整 PostgreSQL 备份/恢复，还是把业务规则修订为应用层业务数据 JSON 备份。

### C7. 前端浏览器存储迁移

证据：

- FormDesk 会把旧 `trada-theme` 主题存储迁移到账号级 FormDesk 主题行为。
- Stoka 会把旧结果工作区 view 映射到新的结果 tab 模型，并迁移旧主题值。
- FormDesk 仍读取 `formdesk:bridge-bootstrap`，用于 handoff/cache 兼容。

兼容要求：

这些读取成本低，但直接影响用户可见体验。过早删除会重置偏好，或让持有旧浏览器状态的用户在模块切换时变慢。

## 旧兼容数据和兼容接口的有效性判断

结论：当前没有证据支持“旧兼容数据已经整体失效，可以直接删除”。真正需要保留的是迁移 gate 和浏览器/备份/本地库兼容；真正需要整理的是几个只剩桥接或占位意义的兼容接口。

### 仍然有效、不能直接删除

| 路径 | 当前判断 | 删除风险 |
| --- | --- | --- |
| `PLATFORM_AUTH_MODE=bridge` | 有效迁移模式 | 未完成 `auth_user_id` 回填和模块授权前，用户会被 required 模式挡住 |
| `auth_user_id` profile 映射 | 有效身份桥 | required 模式下模块只按它找本地 profile |
| `shared_password_aliases` 和密码冲突 dry-run | 有效迁移数据 | 同名账号密码来源冲突会被静默吞掉或导致登录失败 |
| FormDesk SQLite 原地补列和旧数据修复 | 有效旧库保护 | 旧本地库可能缺列、缺映射或保留旧默认数据 |
| Stoka `seed_data_migrations` | 有效 seed 保护 | 重新 seed 或覆盖默认数据会破坏现有生产编辑 |
| Stoka 旧 JSON 备份 normalize | 有效导入兼容 | 旧备份无法导入或会把废弃字段写回当前表 |
| 前端 localStorage/sessionStorage 迁移 | 有效低成本兼容 | 用户主题、工作区 tab、FormDesk handoff cache 会丢失或退化 |

### 可列入退休观察的兼容接口

| 路径 | 当前判断 | 下一步 gate |
| --- | --- | --- |
| Nginx 根 `/api/` 到 FormDesk | 兼容路由，不是目标架构 | 接入访问日志，确认没有客户端继续使用后再移除 |
| FormDesk `/api/users*` | 账号生命周期已迁移到 PassAuth，当前返回 410 | 保留到 FormDesk 前端和外部脚本均不调用，再删除路由和测试 |
| Stoka `/api/users*` | 账号生命周期已迁移到 PassAuth，当前返回 410 | 保留到 Stoka 前端和外部脚本均不调用，再删除路由和测试 |
| FormDesk `/api/auth/impersonation` | 本地模拟账号已迁移为拒绝路径，前端只在 legacy bootstrap 出现时展示退出模拟 | 确认旧 `simulated_user_id` session 已过期或清理完，再删除 UI 分支和接口 |
| Stoka `/internal/platform/users/:authUserId/module-permissions` | role-only 兼容别名，不是独立权限模型 | PassAuth 和文档都不再引用旧 module-permissions 命名后，再决定删除或改名 |

## 本地文档问题和补写需求

### D1. `auth-boundaries.md` 需要补写当前路由现实

当前文档说“实现阶段以代码和部署文档为准”，但后续“目标路由”仍写成 `/api/auth/*`、`/api/formdesk/*`、`/api/stoka/*`。这和当前部署事实冲突。应补写一段“当前部署路由”和“长期目标路由是否改名”的决策：

- 当前现实：`/passauth/api/auth/*`、`/passauth/api/passauth/*`、`/formdesk/api/*`、`/stoka/api/*`。
- 当前兼容：根 `/api/*` 仍代理到 FormDesk。
- 待决策：是否仍以 `/api/formdesk/*` 和 `/api/stoka/*` 作为未来目标；如果不是，应把目标路由修订为现有模块前缀。

### D2. `stoka-rules.md` 需要修正备份契约或推动实现对齐

文档写的是完整 PostgreSQL 备份/恢复，代码实现是应用层 JSON 业务数据备份/恢复。二者必须二选一对齐：

- 如果保留当前实现，文档应明确它是业务数据 JSON 备份，不覆盖用户、operation logs、backup_files、restore_jobs、session/auth 状态。
- 如果坚持文档目标，应改造 Stoka 备份实现，支持真正 PostgreSQL 全量备份/恢复，并保留旧 JSON 导入兼容。

### D3. 需要补写“模块授权不等于模块可进入”的平台权限说明

现有文档讲清了业务数据边界，但没有把实际进入模块的多重条件写成可验证规则。建议补写：

- 共享账号必须 active。
- PassAuth module grant 必须 enabled。
- 模块本地 profile 必须存在并关联同一个 `auth_user_id`。
- 模块本地 profile 必须满足模块自己的状态条件，例如 Stoka 必须 active。
- 业务权限仍由模块本地 role/customer permissions 决定。

### D4. 需要补写 Stoka 操作日志归属规则（已在 Phase 5 修复）

Stoka 角色变更的 operation log 已支持 PassAuth platform actor snapshot。能映射到 Stoka 本地用户时继续写 `operation_logs.user_id`；不能映射时不阻止平台管理操作，而是在 `new_value.platformActor` 里记录 `source=passauth`、`actorAuthUserId`、`actorUsername`、`actorDisplayName` 和 `stokaUserId=null`。

## 已确认不是问题的部分

- 当前代码没有证据显示 `trada/foundation/shared` 存储了应用专属客户、产品、仓库、权限、操作日志、备份、签章、电话或数据库凭据。
- Platform schema 当前存储的是共享认证状态和模块授权，不是模块业务权限。
- PassAuth 的业务权限 API 通过模块内部 API 调整 FormDesk 客户权限和 Stoka 角色/profile，没有把这些业务权限持久化到 Platform 表。
- FormDesk 和 Stoka 的本地账号生命周期接口返回 410 是有意的迁移保护，不是业务权限仍留在模块内的证据。
- Stoka 的 `module-permissions` 内部接口当前是 role-only 表达，不代表 Platform 正在保存 Stoka 细粒度权限。

## 分阶段修补计划

### Phase 0：锁定审计事实和回归保护

目标：

把本文件作为当前真实问题清单，并先用最小测试防止后续修补时把边界弄混。

涉及文件：

- 修改：`docs/ops/2026-05-03-architecture-compat-port-audit-plan.md`
- 修改：`docs/ops/nginx-trada-dual-app.test.mjs`
- 新增或修改：Platform/shared 边界扫描测试
- 新增或修改：PassAuth 业务权限聚合失败模式测试
- 新增或修改：Stoka 操作日志 UI 权限测试

步骤：

- [ ] 保持本审计文档只写已确认事实；新增问题必须写明证据和影响。
- [x] 增加测试，明确根 `/api` 是 FormDesk 兼容路由，不是新模块默认入口。
- [ ] 增加测试，确认 Platform/shared 不持久化 FormDesk/Stoka 业务字段。
- [x] 增加测试，锁定并翻转 PassAuth 某一模块内部 API 失败不再拖垮业务权限聚合。
- [x] 增加测试，覆盖 Stoka 无操作日志权限角色不应看到或不应误解日志入口。
- [x] 运行 `node docs/ops/nginx-trada-dual-app.test.mjs`。

### Phase 0.5：行为锁定测试（先固化，再修改）

目标：

在动 Phase 2 / 3 / 6 之前，把当前的关键行为通过测试固化下来，避免后续重构悄悄改变可观察行为。这是从 Phase 0 拆出的独立阶段，因为它是后续所有改造的安全网。

涉及文件：

- 新增或修改：`apps/platform/tests/integration/idManager.test.ts`
- 新增或修改：`apps/platform/tests/integration/auth.test.ts`
- 新增或修改：`apps/stoka/tests/integration/platformAdmin.test.ts`
- 新增或修改：`apps/stoka/src/App.test.tsx`

步骤：

- [x] 锁定并翻转 A2 当前行为：PassAuth `GET /business-permissions` 在某模块内部 API 失败时不再整体失败，改为模块级 result。
- [x] 锁定并翻转 A2 当前行为：模块内部 base URL 缺失时不再让两个模块一起不可用；`TRADA_INTERNAL_TOKEN` 缺失仍作为全局安全前置条件。
- [x] 锁定 A6 当前行为：`PLATFORM_AUTH_MODE=required` 下 module grant 已开但本地 profile 缺失返回的具体错误文案。
- [x] 锁定并翻转 A7 行为：unmapped platform actor 修改 Stoka 角色不再被拒绝，operation log 写入 platform actor snapshot。
- [x] 锁定并翻转 A8 当前行为：无操作日志权限角色不再看到入口或请求 `GET /api/operation-logs`；当前页权限错误不再伪装为空表。
- [ ] 这些测试在后续 Phase 中应被显式更新，而不是删除——保留"旧行为 → 新行为"的可追溯断言。

### Phase 1：修正文档口径，不改运行逻辑（**最高优先级，应即刻执行**）

目标：

先消除文档自相矛盾，避免后续实现按错误路由或错误备份契约继续扩散。本 Phase 不动运行时代码、成本极低，但 A9（路由文档错位）和 A5（备份契约冲突）当前正持续误导新功能实现，**越早修复越能减少后续返工**。

涉及文件：

- 修改：`trada/docs/architecture/auth-boundaries.md`
- 修改：`docs/domain/stoka-rules.md`
- 修改：`docs/ops/platform-auth-deployment.md`
- 修改：`trada/docs/ops/online-dual-app-runbook.md`
- 可选新增：`docs/architecture/module-access-gates.md`

步骤：

- [x] 在 `auth-boundaries.md` 明确当前部署路由：`/passauth/api/*`、`/formdesk/api/*`、`/stoka/api/*`。
- [x] 把 `/api/auth/*`、`/api/formdesk/*`、`/api/stoka/*` 标成“未采用的未来目标”或移除，不能和当前部署并列为事实。
- [x] 补写模块进入条件：共享账号 active、module grant enabled、本地 profile 存在、本地状态满足模块要求。
- [x] 补写 Stoka role-only 权限模型：当前是角色权限明细，不是独立细粒度 module permissions。
- [x] 补写 Stoka PassAuth 操作人审计归属规则，说明 platform actor snapshot 如何承接未映射的平台操作人。
- [x] 决定并修正 Stoka 备份契约文字：应用层 JSON 业务数据备份，或完整 PostgreSQL 备份/恢复。
- [x] 检查所有文档路径和命令是否真实存在。

### Phase 2：把“模块访问授权”改成可验证的进入状态

目标：

让 PassAuth UI 和 API 不再把 module grant 误表达成完整可进入授权。

涉及文件：

- 修改：`apps/platform/server/createApp.ts`
- 修改：`apps/platform/server/moduleAdminClient.ts`
- 修改：`apps/platform/src/api.ts`
- 修改：`apps/platform/src/components/ModuleGrantPanel.tsx`
- 修改：`apps/platform/src/routes/IdManager.tsx`
- 测试：`apps/platform/tests/integration/idManager.test.ts`
- 测试：`apps/platform/src/App.test.tsx`

步骤：

- [x] 新增只读的模块 profile/link 状态查询，按模块返回 `grantEnabled`、`profileLinked`、`localStatus`、`canOpen`、`blockingReason`。
- [x] PassAuth 模块访问开关仍只保存 Platform grant，但保存成功后的文案改为“共享访问开关已保存”，不要暗示模块一定可进入。
- [x] 在账号详情页把 module grant、FormDesk profile、Stoka profile 合成一个“模块可进入状态”摘要。
- [x] 如果 grant enabled 但 profile 缺失，展示明确阻断原因，并引导先完成账号迁移或本地 profile 关联。
- [x] 如果 Stoka profile inactive，展示“Stoka 本地状态停用，模块仍不可进入”。
- [x] 为“grant enabled 但无 profile”的情况补前端和后端测试。

### Phase 3：拆开 PassAuth 业务权限聚合和连接失败

目标：

一个模块内部 API 失败时，不影响另一个模块的业务权限读取和管理。

涉及文件：

- 修改：`apps/platform/server/moduleAdminClient.ts`
- 修改：`apps/platform/server/createApp.ts`
- 修改：`apps/platform/src/api.ts`
- 修改：`apps/platform/src/routes/IdManager.tsx`
- 测试：`apps/platform/tests/integration/idManager.test.ts`
- 测试：`apps/platform/src/App.test.tsx`

步骤：

- [x] 把 `createHttpModuleAdminClient` 从全局 null 改成按模块 client 状态，允许 FormDesk/Stoka 单独 configured/unconfigured。
- [x] 把 `GET /business-permissions` 响应改成模块级 result：`ok`、`data`、`error`，避免 `Promise.all` all-or-nothing。
- [x] FormDesk 可访问时照常展示客户权限，即使 Stoka 内部 URL 失败；反向同理。
- [x] mutation endpoint 保持按模块隔离，某模块未配置只拒绝该模块 mutation。
- [x] 错误文案必须区分未配置、连接失败、内部 401/403、profile 不存在。
- [x] 保持 Platform 不缓存或持久化业务权限数据。

### Phase 4：增加 PassAuth 管理员专用连接诊断

目标：

先展示当前配置和连通性，暂不让 UI 写服务端口。这是 A2 的直接配套：当前 `moduleAdminClient` 全局 null 时，PassAuth UI 完全无法区分"未配置 token / 内部 URL 错 / 模块进程不通 / 模块返回 401-403"——管理员只看到统一的"模块权限管理未配置"。诊断页要在 UI 上把这四种状态明确分开。

涉及文件：

- 修改：`apps/platform/server/env.ts`
- 修改：`apps/platform/server/moduleAdminClient.ts`
- 修改：`apps/platform/server/createApp.ts`
- 修改：`apps/platform/src/api.ts`
- 修改：`apps/platform/src/App.tsx` 或 `apps/platform/src/routes/IdManager.tsx`
- 测试：`apps/platform/tests/integration/idManager.test.ts`
- 测试：`apps/platform/src/App.test.tsx`

步骤：

- [x] 新增管理员 endpoint，例如 `GET /api/passauth/system/connections`。
- [x] 返回脱敏信息：模块 key、base URL host/path、configured 状态、最近检查状态、最近错误类别。
- [x] 不返回 `TRADA_INTERNAL_TOKEN`、session secret、数据库路径或完整 secret-bearing env。
- [x] 增加按模块 health check；health check 不获取或持久化业务权限。
- [x] 在 PassAuth UI 增加紧凑“系统连接”区域。
- [x] 普通用户访问 endpoint 返回 403，UI 不显示。

### Phase 5：处理 Stoka 操作人归属和角色修改链路

目标：

解决“平台管理员必须也是 Stoka 本地用户”这个隐含条件，或至少把它做成显式规则。

涉及文件：

- 修改：`apps/stoka/server/modules/platformAdminRoutes.ts`
- 修改：`apps/platform/server/createApp.ts`
- 修改：`trada/docs/architecture/auth-boundaries.md`
- 修改：`docs/domain/stoka-rules.md`
- 测试：`apps/stoka/tests/integration/platformAdmin.test.ts`
- 测试：`apps/platform/tests/integration/idManager.test.ts`

可选方案：

- 方案 A：保留现状。要求任何能修改 Stoka 角色的 PassAuth 管理员必须有关联的 active Stoka 管理员 profile，并在 PassAuth UI 显示这个前置条件。
- 方案 B：Stoka operation log 支持 platform actor snapshot，例如保存 `actorAuthUserId`、username、来源 `passauth`，不强制操作人也有 Stoka 本地用户。

步骤：

- [x] 先用测试锁定并翻转 unmapped actor 被拒绝的旧行为。
- [x] 决定采用方案 B。
- [x] 不采用方案 A，因此不新增“管理员自身必须有关联 Stoka profile”的前置 UI。
- [x] 如果采用方案 B，调整 Stoka operation log schema 或 metadata，确保外部平台操作也能审计归属。
- [x] 不管采用哪种方案，都要更新文档和错误文案，避免“平台管理员为什么不能改 Stoka”的不透明失败。

### Phase 6：修正 Stoka 前端权限可见性

目标：

让 Stoka 前端显示的入口与后端权限一致，不能把 403 伪装成空数据。

涉及文件：

- 修改：`apps/stoka/src/App.tsx`
- 测试：`apps/stoka/src/App.test.tsx`
- 可选修改：`apps/stoka/server/modules/operationLog/operationLogRoutes.ts`

步骤：

- [x] 为 Stoka nav item 增加明确的 `roles` 或 `canAccess` 配置，不只支持 `adminOnly`。
- [x] 操作日志入口只对 `admin`、`planner` 显示，或对无权限角色显示禁用状态和明确原因。
- [x] `optionalRows` 不应吞掉 401/403 后直接返回空数组；至少对权限错误返回可显示状态。
- [x] 备份管理继续只对 admin 显示；保留当前 `canManageBackups` 行为并补测试。
- [x] 增加测试覆盖 upstream/dashboard_viewer 角色看不到或不能误入操作日志。

### Phase 7：锁定并决定 Stoka 备份契约

目标：

解决 A5 的文档/实现冲突。

可能涉及文件：

- 如果接受应用层业务数据备份，修改：`docs/domain/stoka-rules.md`
- 如果接受完整 PostgreSQL 备份/恢复，修改：`apps/stoka/server/modules/backup/backupRoutes.ts`
- 测试：`apps/stoka/tests/integration/backup.test.ts`

步骤：

- [x] 增加测试，锁定当前 JSON 备份边界：包含白名单表，排除 `users`、`operation_logs`、`backup_files`、`restore_jobs`，并覆盖旧 JSON normalize。
- [x] 明确决定：修订 domain 规则为应用层业务数据备份，完整 PostgreSQL 灾备继续由运维 `pg_dump` / `pg_restore` 处理。
- [x] 如果修订文档，写清楚哪些表在范围内、哪些 auth/审计/恢复历史不在范围内。
- [x] 不实现 UI 内全量 PostgreSQL 恢复；完整数据库恢复的恢复前备份、审计、session/auth 状态和 Docker 权限留在运维 runbook。
- [x] 无论哪种方向，都保留旧 JSON 导入兼容直到 C6 的退休 gate 满足。

### Phase 8：集中本地/部署拓扑默认值，但不开放端口编辑

目标：

降低端口和 base path 配置漂移。

可能涉及文件：

- 新建：`trada/foundation/shared/src/runtimeTopology.ts`
- 修改：`apps/formdesk/vite.config.ts`
- 修改：`apps/stoka/vite.config.ts`
- 修改：`apps/platform/vite.config.ts`
- 修改：`apps/platform/server/env.ts`
- 修改：`apps/stoka/docker-compose.yml`
- 修改：`apps/stoka/.env.example`
- 修改：`docs/ops/nginx-trada-dual-app.conf` 或相关拓扑测试

步骤：

- [x] 定义 FormDesk、Stoka、PassAuth 的本地默认端口和部署 base path。
- [x] 让 Vite proxy 读取环境变量，并使用集中默认值：`FORMDESK_DEV_SERVER_URL`、`STOKA_DEV_SERVER_URL`、`PASSAUTH_DEV_SERVER_URL`。
- [x] 用 helper 生成 Platform 到模块内部 API 的默认 URL。
- [x] 保持 Nginx 和 systemd/Docker 为生产端口绑定事实来源，文档中标明对应 env。
- [x] Stoka Docker Compose 使用 `STOKA_PORT`，默认 `3000`，并在 `.env.example` / runbook 中登记。
- [x] 验证本地 dev proxy 默认值测试、Stoka Compose 拓扑测试、Nginx 测试和部署 runbook路径。

### Phase 9：决定是否允许 UI 编辑运行时 URL

目标：

只有在可审计、可校验、可回滚时，才允许 UI 写连接配置。

建议决策：

- 可考虑 UI 编辑：PassAuth 调用 FormDesk/Stoka 内部管理 API 的 base URL。
- 不建议 UI 编辑：后端监听端口、Docker 宿主机绑定、Nginx 代理端口。

当前决策（2026-05-05）：

- [x] 本轮不开放 UI 编辑运行时 URL。
- [x] 保持 `FORMDESK_INTERNAL_BASE_URL`、`STOKA_INTERNAL_BASE_URL` 和 `TRADA_INTERNAL_TOKEN` 作为 env-only 运行配置。
- [x] 用 Phase 4 的只读系统连接诊断展示已脱敏的 base URL、配置状态和错误分类。
- [x] 用测试锁定 PassAuth 不提供 `PUT /api/passauth/system/connections/:moduleKey` 这类运行时写配置接口。

如果后续重新接受 URL 编辑，可能涉及文件：

- 修改：`apps/platform/server/db/schema.ts`
- 修改：`apps/platform/server/db/repository.ts`
- 修改：`apps/platform/server/env.ts`
- 修改：`apps/platform/server/createApp.ts`
- 修改：`apps/platform/src/App.tsx`
- 测试：`apps/platform/tests/integration/auth.test.ts`
- 测试：`apps/platform/tests/integration/idManager.test.ts`
- 测试：`apps/platform/src/App.test.tsx`

后续重新打开该能力时的 gate：

- [ ] 新增 `module_connection_settings` 表，只保存允许编辑的模块内部 base URL。
- [ ] 首次运行从 env seed 默认值，并定义 env override 和 DB override 的优先级。
- [ ] 保存前校验 URL scheme、host allowlist、path 前缀和连通性。
- [ ] 为配置变更记录 Platform audit log。
- [ ] 要求精确确认文本和当前启用的 platform admin 身份。
- [ ] 配置保存后立即重新检查连接，并保留恢复到 env 默认值的操作。

### Phase 10：只有满足明确 gate 后才移除兼容路径

目标：

有计划地移除旧路径，而不是为了性能直接删掉。

执行结果（2026-05-05）：

- [x] 新增并运行 `trada/tooling/scripts/ops/check-compat-retirement-gates.mjs`。
- [x] 本轮 gate 结果为 `ready: false`；以下移除 gate 均需要生产数据、访问日志或完整发布窗口证据，因此兼容路径继续保留。
- [x] 已确认当前兼容表面仍存在：根 `/api` FormDesk 兼容代理、FormDesk/Stoka `/api/users*` 410、FormDesk impersonation 拒绝路径、Stoka `module-permissions` role-only 兼容接口、`shared_password_aliases`。

以上 3 个勾选项表示“退休 gate 已接入并执行”，不是“兼容路径已退休”。真正允许删除兼容路径前，下面 9 个移除 gate 必须逐项满足并改为 `[x]`。

移除 gate：

- [ ] 所有活跃 FormDesk 和 Stoka 用户都有 `auth_user_id`。
- [ ] 两个模块都已验证 `PLATFORM_AUTH_MODE=required`。
- [ ] 没有活跃用户依赖 `shared_password_aliases`。
- [ ] 旧 Stoka 备份文件已迁移，或已归档为不再支持。
- [ ] 根 `/api` FormDesk 兼容路由没有观测到客户端使用。
- [ ] FormDesk/Stoka `/api/users*` 410 路由没有观测到客户端使用。
- [ ] FormDesk impersonation legacy session 已过期或已清理。
- [ ] Stoka `module-permissions` 兼容接口没有调用方。
- [ ] 浏览器存储迁移已经经历一个完整发布窗口。

验证：

- [x] 运行根目录 `npm run test`。
- [x] 运行根目录 `npm run lint`。
- [x] 运行根目录 `npm run build`。
- [ ] 验证登录、模块切换、业务权限管理、禁用账号拦截和退出登录。

## 建议采纳的架构决策

这些决策按“统一平台更稳定、边界更清楚、运维风险最低”排序。除非后续验证推翻，应作为本计划的默认执行方向。

### R1. 目标路由正式采用当前部署模型

建议：

- 正式采用 `/passauth/api/*`、`/formdesk/api/*`、`/stoka/api/*`。
- 放弃 `trada/docs/architecture/auth-boundaries.md` 中旧写法 `/api/formdesk/*`、`/api/stoka/*` 作为目标路由。
- 根 `/api/*` 只保留为 FormDesk 兼容路由，并进入访问观察和退休 gate。

理由：

当前 Nginx、部署文档、runbook 和前端 base path 都已经围绕模块前缀工作。继续保留旧目标路由会误导未来功能实现，也会让根 `/api` 兼容路由和新模块边界混在一起。

落地位置：

- Phase 1 修正文档口径。
- Phase 10 观察并退休根 `/api/*` 兼容路由。

### R2. Stoka 静态资源应逐步标准化为 Nginx 静态服务

建议：

- 中期目标改为 `/var/www/stoka/` 静态壳层。
- Stoka app 容器只负责 Stoka API。
- 不把这项放在最前面修，因为当前模型能运行；先解决权限和文档误导。

理由：

FormDesk 和 PassAuth 已经是静态壳层由 Nginx 服务、后端只处理 API。Stoka 现在由 app 容器同时承载静态 UI 和 API，不是立即错误，但会让 UI 可用性、缓存策略和端口变更都绑在同一个进程上。统一后平台应减少这种不对称。

落地位置：

- Phase 8 先集中拓扑默认值。
- 后续可新增独立 Phase，把 Stoka build 输出部署到 `/var/www/stoka/`，并更新 Nginx、runbook 和缓存测试。

### R3. Stoka 备份采用“双层定义”

建议：

- Stoka UI 内的当前备份能力定义为“应用层业务数据 JSON 快照/导入恢复”。
- 明确它不覆盖 `users`、`operation_logs`、`backup_files`、`restore_jobs`、session/auth 状态。
- 生产级完整灾备继续走运维 `pg_dump` / `pg_restore`，保留在 runbook。
- 当前阶段不把完整 PostgreSQL 恢复做进业务 UI。

理由：

完整数据库恢复从 Web UI 做，涉及 Docker/PostgreSQL 权限、进程控制、恢复前备份、审计、回滚和误操作保护，当前风险高于收益。把 UI 备份解释为业务数据快照，同时把完整灾备留给运维命令，是当前最稳的边界。

落地位置：

- Phase 1 立即修正文档契约。
- Phase 7 用测试锁定 JSON 备份边界和旧 JSON normalize。

### R4. Stoka 角色变更建议支持 platform actor snapshot

建议：

- 不长期要求 PassAuth 平台管理员必须同时有关联 Stoka 本地 profile。
- Stoka operation log 应支持 platform actor snapshot，例如 `source=passauth`、`actorAuthUserId`、`actorUsername`、`actorDisplayName`。
- 在该改造完成前，UI 和文档必须明确当前前置条件，避免静默 403。

理由：

当前实现保证了 Stoka 日志有本地用户归属，但产品逻辑别扭：合法平台管理员可能无法在统一账号中心管理 Stoka，只因为自己没有 Stoka 本地 profile。统一平台的目标是 PassAuth 成为统一管理入口，审计应适配 platform actor，而不是反过来要求 platform actor 伪装成本地业务用户。

落地位置：

- Phase 5 先锁定当前行为，再改造 Stoka operation log 的 actor 表达。

### R5. PassAuth 内部 URL 先 env-only 加只读诊断，不立即做 UI 编辑

建议：

- 第一阶段只做管理员只读连接诊断。
- 显示 FormDesk/Stoka 内部管理 URL 的脱敏 host/path、配置状态、连通状态和错误类型。
- 不允许 UI 编辑后端监听端口、Docker 宿主机端口、Nginx 代理端口。
- 是否允许 UI 编辑模块内部 base URL，等诊断稳定后再决定。

理由：

端口和反向代理属于部署层，不是业务 UI 应直接写的配置。直接做“前端改端口/URL”会引入重启、reload、回滚、权限和审计问题。当前最缺的是可见性和诊断，而不是业务操作人能编辑配置。

落地位置：

- Phase 4 做只读连接诊断。
- Phase 9 仅作为后续评估，不作为当前必做实现。

### R6. 兼容接口全部按 gate 退休，不直接删除

建议：

- 根 `/api/*`、FormDesk/Stoka `/api/users*` 410 路由、FormDesk impersonation legacy、Stoka `module-permissions` 兼容接口都不立即删除。
- 先加测试或访问观察，确认无调用方后再移除。

理由：

这些接口当前收益不高，但贸然删除也不会带来明显性能收益，反而可能破坏旧前端、旧浏览器状态、外部脚本或迁移窗口。最优策略是让它们进入明确退休 gate。

落地位置：

- Phase 10 执行兼容路径退休 gate。

## 推荐执行顺序

1. Phase 1：先修正文档口径和 Stoka 备份契约（**即刻可做，成本极低，避免后续误导**）。
2. Phase 0.5：行为锁定测试，把当前 A2/A6/A7/A8 关键行为固化为可翻转断言。
3. Phase 2：把 PassAuth UI 的”模块访问”改成”共享开关 + 本地 profile + 可进入状态”。
4. Phase 3：拆开业务权限聚合失败，让 FormDesk/Stoka 各自失败各自显示。
5. Phase 6：修正 Stoka 操作日志前端权限，不再把 403 伪装成空数据。
6. Phase 4：做 PassAuth 只读连接诊断（区分未配置 / 连接失败 / 401-403 / profile 缺失四类状态）。
7. Phase 5：改造或显式化 Stoka platform actor 审计归属。
8. Phase 7：用测试锁定 Stoka 备份边界，并按 R3 落定双层定义。
9. Phase 8：标准化运行拓扑默认值。
10. Stoka 静态部署标准化（R2）：作为 Phase 8 后的部署标准化补丁处理，不阻塞前序工作。
11. Phase 10：最后再处理兼容接口退休。
12. Phase 9（UI 编辑运行时 URL）：仅在 Phase 4 诊断稳定运行一段时间后再评估，非必做。

## 仍需执行中验证的开放点

- Stoka 静态资源迁到 `/var/www/stoka/` 时，Docker compose、Nginx、缓存测试和部署脚本的最小改动范围。
- Stoka operation log 采用 platform actor snapshot 时，是扩展现有 JSON `new_value/reason`，还是新增结构化 actor 字段。
- PassAuth 连接诊断稳定后，是否仍有必要把模块内部 base URL 存到 Platform SQLite。
- 根 `/api`、本地账号 410 路由和 Stoka `module-permissions` 兼容接口在退休前的访问观察方式：Nginx access log、应用审计日志，还是测试加发布窗口。
