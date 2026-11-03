# 统一认证边界

本文档收拢 Trada 统一登录、账号中心和跨应用身份边界。它描述目标架构和迁移规则；当前已经实现到哪个阶段，以代码和部署文档为准。

## 目标

manifest 中全部运行应用（包括 Folio、Buttercheck、Label）与 platform host 共用一套登录入口，同时保持业务数据、业务权限、操作日志、备份和模块配置隔离。Fapiao 已退役，不再参与登录、授权或运行时路由。

共享认证解决“这个人是谁、账号是否可用、是否已经登录”，并以平台管理员标记声明跨 App 的全局管理员身份。各业务模块仍决定普通用户在本模块能做什么，并在自己的边界内保存、校验和审计业务权限；平台管理员进入任一 App 时必须按该 App 管理员生效，不能被模块本地普通角色或权限覆盖降级。PassAuth 可以作为管理员统一入口，通过模块内部管理 API 查询和设置普通用户的模块业务权限。

## 当前角色与管理入口

账号管理统一从 **PassAuth → 用户与权限** 进入；原 `view=permissions` 地址保持有效。先创建/管理共享账号并开通 App，再在该账号的「配置权限」中逐 App 设置角色、功能权限和数据范围。

| 应用 | 普通账号可配置的业务角色 | 数据与管理边界 |
| --- | --- | --- |
| PassAuth | 普通账号 / 平台管理员（账号类型） | 共享账号、会话、App 开通；不持久化业务角色 |
| FormDesk | 管理员 / 普通用户 | 客户授权与可访问资料范围；产品常用和个人显示偏好不授予权限；本人签名留在 FormDesk |
| Stoka | 管理员 / 计划员 / 销售助理 / KA / 库存更新员 / 船期计划员 / 总览看板 | 功能权限与客户范围；默认客户只是筛选偏好 |
| Seal | 管理员 / 用印员 | 本地启停、功能权限、用印记录归属和资产授权 |
| Richer | 管理员 / 财务 / 业务员 | 业务员只看本人业务；财务/管理员看全局；治理权限仍仅管理员 |
| Expenses | 无独立业务角色 | 普通账号使用本人报销；平台管理员另可维护共享规则 |
| Calculator | 无独立业务角色 | 所有账号（含平台管理员）只管理本人测算记录 |
| Folio | 无独立业务角色 | 显式 Folio grant 控制进入与资料维护；来源投影冲突限平台管理员；只读模式仍限制主档写入 |
| Buttercheck | 无独立业务角色 | 显式模块授权；临时原件和结果仅在已认证会话内存处理 |
| Label | 无独立业务角色 | 所有账号（含平台管理员）只读写本人标签模板；主体与联系人通过 Folio 服务端接口读取 |

上述角色键保持兼容；整理展示与管理入口不迁移或重写历史角色、授权、归属。平台管理员的有效 App 角色固定为管理员，账号停用、改密与会话门禁仍适用；普通账号被授予某一个 App 的管理员角色不会成为平台管理员。

角色与显示备注必须分开：业务 App 侧栏显示本 App 的中文有效角色，平台身份在 PassAuth 账号中心显示；侧栏过滤与当前角色重复的备注但不改写原值。历史 `platformRoleLabel` / `module_grants.display_label` 仅作为明确标注的「备注」呈现，不参与授权，也不覆盖真实身份。PassAuth 的备注面板实时读取 FormDesk/Stoka/Seal/Richer 的角色；读取失败标明不可用，不能猜测普通角色。Expenses、Calculator、Richer 当前不使用侧栏备注，面板不提供这些 App 的备注编辑。

模块显示备注使用独立 `PUT /api/passauth/accounts/:id/module-grants/:moduleKey/role-label`，请求仅包含 `roleLabel`。该接口在管理员全局锁内读取最新 grant、保留开通状态、原子记录审计；不初始化模块 profile，不允许附带 `enabled`。因此编辑旧页面中的备注也不能重新打开已收回的 App。

账号详情同时显示已保存角色、进入条件和数据范围；功能勾选表示待保存的预览。保存某一 App 后只更新该 App 的编辑基线，保留其他 App 未保存的修改；统一保存遇到失败即停止后续 App，已完成的请求不宣称跨 App 原子回滚。账户类型与业务权限同时有修改时，先逐 App 保存业务权限，再调整账户类型并重新读取权限。

## 共享 Auth 可拥有的数据

共享 platform/auth 只能拥有：

- 账号用户名
- 账号显示名
- 密码哈希
- 账号状态，例如 active 或 disabled
- 登录 session 状态
- 平台管理员标记，也就是账号类型
- 必要的账号创建/更新时间
- 本人的四值主题偏好及并发版本（`shared_accounts.theme_preference` / `theme_revision`），仅由有效本人会话的 `/api/auth/preferences/theme` 读写；不含业务数据、权限或任意样式。浏览器使用 PassAuth 规范代理路径，以可信账号 ID 校验会话，以服务端版本进行条件更新；模拟会话拒绝读写，账号管理 DTO 不暴露这两列。
- 模块访问授权，例如账号是否可以打开 FormDesk、Stoka、Seal、Expenses、Richer 或 Calculator
- 登录失败限流桶；键只保存不可逆摘要，不保存用户提交的密码

`authUserId` 是全部 Trada 应用之间唯一稳定的身份桥。Fapiao 生产历史数据已于 2026-08-12 永久擦除，不再参与账号擦除；工具只保留“主库、SQLite sidecar 与上传路径全部不存在即已退役”的兼容判断。

## 飞书个人身份与应用配置分离

`packages/feishu-identity/` 是独立 integration 模块，由 PassAuth 托管 HTTP 入口，使用 `FEISHU_IDENTITY_SQLITE_PATH` 指定的独立数据库。PassAuth 账号表和会话内容不扩展；该身份库拒绝打开已有账号或业务数据库。生产默认关闭，只有显式 `TRADA_FEISHU_IDENTITY_ENABLED=1` 才装配。

个人身份以经 OAuth 验证的 `tenant_key + user_id` 为桥。同租户不同应用可复用；`open_id`、未知类型和仅凭名称的旧记录不能自动提升。浏览器不能写身份断言，来源应用必须同时提供有效会话和既有内部 token；源模块 grant、账号状态、临时密码和只读模拟限制仍独立检查。Seal 后台解析已通过审批的申请人时，内部只读解析还会核对目标账号及 Seal grant；接收/执行权限继续由 Seal 本地校验。

旧模块绑定、默认连接、收款字段、管理员配置和历史审批保持原归属。共享派生关系冲突时停用该关系，不覆盖旧绑定。撤销使用版本比较；旧 OAuth 证明不能自动恢复撤销身份，必须从全局入口明确重新开始绑定。关闭共享消费后，未经本次服务验证的派生绑定保持不可用；未提升的旧本地绑定可继续使用。回退旧二进制不能保证尊重撤销，不能作为默认回滚。

身份服务不拥有 App Secret、OAuth token、审批定义、收款账户或业务权限。持久化、备份覆盖、存量核对和生产启用门槛见 [共享身份实施与切换](../../../packages/feishu-identity/README.md)。

## 共享 Auth 禁止拥有的数据

共享 platform/auth 不应保存或管理：

- FormDesk 电话、签章、客户权限、客户资料、主体、上游、产品、合同、仓库、PDF/export 数据和 FormDesk 备份策略。
- Stoka 角色、模块权限、客户、港口大仓、产品、客户计划、客户订单、库存、船期安排、计算结果、操作日志、备份和业务表。
- Seal 用印记录、OA 审批截图、上传原件、规范 PDF、归档 PDF、印章/签名资产版本、全文搜索索引、OCR/摘要结果、Seal 审计日志和用印权限。
- Expenses 自定义规则覆盖、报销批次、上传文件和审计记录。
- Richer 往来单位、采销业务、合同、执行、运费、结算、利润快照、文件、审计、备份和本地角色。
- Calculator 保存的输入、成本项目、计算结果和记录名称。
- 已退役 Fapiao 的业务内容或数据路径；共享 Auth 不得访问 Fapiao 数据，生产已不再保留这些数据。
- 跨模块业务权限的持久化副本。PassAuth 可以转发管理员操作给模块内部 API，但不能在共享 auth 表中保存这些业务权限。
- 跨模块业务操作日志。

## 模块本地身份

FormDesk、Stoka、Seal 和 Richer 都可以在本地业务库中保存 `auth_user_id` 映射。

FormDesk 本地 profile 可以保存：

- 姓名或展示名
- FormDesk 本地角色，仅允许 `admin` 或 `user`；不提供游客/guest 角色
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

Richer 本地 profile 可以保存：

- 展示名
- Richer `admin | finance | sales` 角色
- Richer 本地启停状态
- Richer 用户级功能权限允许/禁用覆盖
- Deal Owner 数据范围和业务审计归属

Expenses 不创建模块本地 profile 或角色表；有效角色直接由 PassAuth 派生为“管理员”或“普通用户”，其中平台管理员兼任管理员。普通用户只使用本人报销工作台并管理本人飞书绑定；共享规则维护、规则测试、备份导入导出、变更审计和系统 PDF 设置只允许管理员访问，前后端都必须执行该边界。Expenses 使用独立 SQLite 保存规则覆盖、报销批次和审计记录，并将业务归属关联到已验证的 `authUserId`。

## 当前部署路由

当前代码和部署文档采用 `/trada/` 下的模块前缀路由，避免和同服务器其它项目冲突：

- `/trada/`：应用切换器。它检查 PassAuth 会话，已登录时展示 FormDesk、Stoka、Seal、Expenses、Richer 和 PassAuth 入口，未登录时进入统一登录页。
- `/trada/login`：共享登录页。
- `/trada/formdesk`：FormDesk 模块。
- `/trada/stoka`：Stoka 模块。
- `/trada/seal`：Seal 用印归档模块。
- `/trada/expenses`：Expenses 独立报销工具。
- `/trada/richer`：Richer 管理会计工具。
- `/trada/calculator`：Calculator 盈利测算工具入口。
- `/trada/account-center`：共享账号中心。
- `/trada/passauth/api/auth/*`：共享登录、退出、当前账号、密码和账号状态 API。
- `/trada/passauth/api/passauth/*`：PassAuth 账号中心和模块授权 API。
- `/trada/formdesk/api/*`：FormDesk API。
- `/trada/stoka/api/*`：Stoka API。
- `/trada/seal/api/*`：Seal API。
- `/trada/expenses/api/*`：Expenses API。
- `/trada/richer/api/*`：Richer API。
- `/trada/calculator/api/*`：Calculator API。

已退役的 `/trada/fapiao/*` 与 `/trada/fapiaorule/*` 返回 404，不提供兼容重定向或 API。

共享服务器上的非 Trada 项目、保留公网前缀、本机端口、部署目录和证书路径只记录在 `/Users/junyu/DevProjects/SC Server Info/tencent cloud 1/server-access.md` 及同目录相关文件中。Trada 的新模块、兼容路由、Nginx 模板整理和端口调整不能占用、删除或改写这些资源；如确需调整，必须先按共享服务器信息目录中的归属说明处理。

根 `/api/*` 兼容路由已退役，不能作为兼容入口、新模块或新接口的默认入口。旧写法 `/api/auth/*`、`/api/formdesk/*`、`/api/stoka/*`、`/api/seal/*` 不是当前部署事实。旧的站点根 Trada 路由 `/login`、`/formdesk`、`/stoka`、`/seal`、`/account-center`、`/passauth/api/*`、`/formdesk/api/*`、`/stoka/api/*`、`/seal/api/*` 也不是当前部署事实；如果未来要重新采用，需要同步更新 Nginx、前端 base path、部署 runbook 和测试。

## App 开通授权

普通账号的所有 App 都必须在 PassAuth `module_grants` 中逐账号显式开通。新普通账号的全部 App grant 默认关闭；新 App 加入授权键集合后，既有普通账号因不存在 enabled grant 也默认未开通，不能按账号 active 状态自动放行。平台管理员始终具有全部当前及未来 App 的共享入口访问权，并在每个 App 内按管理员生效，不受单个 App grant、模块本地普通角色或权限覆盖影响；账号停用、会话失效和临时密码强制修改门禁仍然生效。平台管理员可在账号中心为普通账号勾选开通或收回访问权限。

Expenses 不需要模块本地 profile 或角色表，必须通过 PassAuth 对应的 module-access 接口校验有效会话；普通账号还必须具有 enabled grant，平台管理员免 App grant。Expenses 只展示由 PassAuth 派生的“管理员/普通用户”角色。禁用账号、失效会话和临时密码会话始终必须被拒绝；普通账号未开通 grant 也必须被拒绝。账号中心应把“App 开通”和“需用户修改密码”分开展示。

Calculator 同样不创建模块本地 profile 或角色表，使用独立生产路由、服务、SQLite 存储和在线部署备份。普通账号必须具有 enabled Calculator grant，平台管理员免 App grant；保存记录始终按当前已验证的 `authUserId` 隔离，平台管理员也不能浏览或修改其他用户的记录。

Label 使用相同的账号、会话及显式模块开通检查，不创建模块本地 profile。标签模板始终按已验证的 `authUserId` 隔离，保存使用版本冲突校验；平台管理员不能读取其他用户的模板。Label 仅在服务端使用独立 `FOLIO_LABEL_TOKEN` 读取 Folio 在用主体与联系人，不与其它模块共用内部管理令牌，也不向浏览器返回令牌。联系人维护和修订记录属于 Folio，模板及打印布局属于 Label。

Richer 需要独立的模块本地 profile。普通账号必须同时具有 enabled grant、active Richer profile 和本地业务角色；平台管理员按 Richer `admin` 生效，但仍需通过账号、会话和密码门禁。PassAuth 只负责开通并转发 profile、角色和功能权限覆盖管理，不持久化 Richer 业务权限或财务数据。

## 模块进入条件

模块访问授权只表示 PassAuth 共享开关已经打开，不等于用户一定能进入模块。模块能否进入必须同时满足：

- 共享账号必须是 `active`。
- `mustChangePassword` 必须为 `false`；临时密码会话只能查询当前会话、修改本人密码或退出，不能进入任何 App。
- 普通账号的 PassAuth 对应模块 grant 必须 enabled；平台管理员免 App grant，但仍需满足账号、会话和密码门禁。需要本地 profile 的模块会为平台管理员初始化身份映射，但该 profile 不能降低其管理员权限。
- 对需要本地 profile 的普通账号，profile 必须存在并关联同一个 `auth_user_id`；Expenses 无本地 profile，豁免此项。
- 对需要本地 profile 的模块，profile 必须满足本模块状态要求，例如 Stoka 和 Richer 本地账号必须是 `active`。
- 普通账号进入模块后的业务能力仍由模块本地权限决定，例如 FormDesk 客户权限、Stoka 角色权限和 Richer 角色/Deal Owner 范围；平台管理员始终拥有模块管理员的有效权限。
- Seal 只保留 `admin`（管理员）和 `operator`（用印员）两种有效角色；平台管理员按 `admin` 生效，其余账号默认按 `operator` 生效。历史 `viewer` 数据只在读取时兼容映射为 `operator`，不执行破坏性数据重写。

PassAuth 打开模块 grant 时必须通过模块内部管理 API 幂等初始化对应模块的最小 profile；已经打开 grant 但缺 profile 的历史账号，PassAuth 在读取模块进入状态或业务权限前也应自动补齐。PassAuth UI 和 API 应把这些条件表达为“共享访问开关 + 模块资料状态 + 可进入状态”，避免把 module grant 保存成功误读为完整授权完成。

账号资料与模块 grant 的同步必须按账号线性化，并用持久化快照做并发校验：profile 提交同时校验原 profile 和已启用模块集合，grant 提交同时校验目标 profile 和原 grant。远端 provision 后要重新读取当前持久状态并修正陈旧写入；已知本地提交成功后再按当前 profile 完成一次最终同步。最终同步失败属于“本地已提交、远端需人工核对”，必须返回 `committed: true`、`retryable: false` 的稳定错误并留下脱敏证据；SQLite `COMMIT` 结果未知时不得读取、补偿或自动重试。

PassAuth 管理员操作还必须跨进程全局线性化。所有进入 `serializePlatformAdminOperation` 的操作——包括共享账号写入、模块业务权限转发、会补齐模块 profile 的 GET、模块进入状态读取和权限调试启动——都先经过进程内 FIFO，再在独立锁库执行非阻塞 `BEGIN IMMEDIATE`；竞争时只能通过异步定时器重试，不能让同步 `busy_timeout` 阻塞持锁请求所在的事件循环。锁在远端副作用和本地提交全部完成后才释放，取得锁后必须重新读取 actor，确保另一个实例的降权或禁用要么排在旧操作之后，要么使尚未开始的旧操作返回 403，不能出现“撤权先返回 200、旧权限操作随后仍返回 200”。

文件型 Platform SQLite 的锁库路径固定由主库路径派生为 `<PLATFORM_SQLITE_PATH>.admin-operation-lock.sqlite`；blue-green/滚动部署的所有 PassAuth 进程必须共享同一个主库路径及其派生锁文件，不能为每个进程复制一份。进程崩溃由 SQLite 连接关闭自然释放锁，不使用可能误放行长操作的 TTL。从进入进程内 FIFO 到取得跨进程 SQLite 锁的总等待有统一上限；超时条目会安全跳过且不阻塞后继，并返回稳定、可重试的 503。业务已经成功但锁释放/关闭失败时返回脱敏的 `committed: true`、`retryable: false`，失败路径则保留原业务错误并仅输出脱敏的锁故障证据。`:memory:` 测试库不创建旁路文件，改用进程内互斥。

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

平台管理员手动重置目标账号密码时，可明确选择是否要求用户下次登录修改密码；默认保持要求改密。随机生成的临时密码始终要求用户下次登录改密。取消该要求只改变目标账号的登录密码策略，不能绕过账号停用、模块访问授权或模块本地业务权限。

首次设置或修改密码时，前端实时展示长度、大小写字母和数字要求；后端使用同一策略独立校验，不能依赖前端提示。

账号中心可以作为统一入口，通过模块内部管理 API 查询和设置：

- FormDesk 客户权限。
- Stoka 角色和当前角色模型下的权限明细。
- Stoka 本地 profile 启用状态。
- Stoka 默认管理客户，用作模块页面默认筛选，不作为客户范围限制；用户可在 Stoka 系统设置自助维护，PassAuth 可作为管理员代管入口配置。
- Seal 普通账号的管理员/用印员角色和页面权限；PassAuth 只转发到 Seal 内部 API，由 Seal 本地持久化、校验和审计。平台管理员角色固定为管理员，不允许在模块权限面板中降级或添加覆盖。
- Seal 普通账号的本地启用/停用状态；通过 Seal 内部状态接口修改并在同一 SQLite 事务中记录审计。恢复本地状态不自动开通 App，也不绕过共享账号停用或改密门禁。
- Richer 普通账号的 `admin | finance | sales` 角色、本地启停状态和用户级功能权限覆盖；PassAuth 只转发到 Richer 内部 API，由 Richer 本地持久化、校验和审计。Deal Owner 数据范围、负责人分配、审计和 API 设置仍由角色固定，不能通过功能权限覆盖扩大。平台管理员固定按 Richer 管理员生效。
- FormDesk/Stoka/Seal/Richer 模块 profile 初始化和显示名同步。

这些数据必须继续由各自模块持久化、校验和审计。Platform 只做请求鉴权、确认门槛和转发，不在共享 auth 表中保存业务权限。

账号中心不处理：

- FormDesk 电话、签章或资料字段。
- Stoka 备份权限、操作日志权限或业务表字段。
- Seal 印章库、签名库、合同文件、用印记录、归档 PDF、搜索索引、OCR/摘要结果或审计日志。
- Richer 往来单位、采销业务、合同、执行、运费、结算、利润、文件、备份或审计记录。

模块权限的最终规则和数据归属必须回到各自模块管理。

业务应用内的账号入口必须收敛：

- FormDesk 显示当前账号的 FormDesk 本地 profile：角色、客户权限和签名。签名可以由本人修改；共同客户资料在 Folio 新增；在 FormDesk 选用并完成本地配置后默认只授权该创建人且管理员可见，管理员可在 FormDesk 客户页调配负责用户；同名客户不重复创建，用户应找管理员开通权限。账号创建、密码和共享账号字段在 PassAuth 完成；PassAuth 通过 FormDesk 内部接口读取和调整同一份客户权限，不在 platform/auth 中保存客户归属。
- Stoka 不显示本地账号管理页面。Stoka 本地 profile 只保留 `auth_user_id` 绑定、显示名、角色、状态和操作日志归属；profile 初始化、显示名同步、角色和状态由 PassAuth 通过 Stoka 内部管理 API 调整。
- Seal 不通过 PassAuth 管理印章库、签名库、用印记录或归档。PassAuth 可以通过 Seal 内部 API 初始化/查询普通账号的 Seal profile、入口状态、管理员/用印员角色和页面权限，并转发角色/页面权限变更；Seal 应用内自行保存、校验并审计用印权限、资产版本、搜索索引和归档记录。平台管理员始终按 Seal 管理员生效。
- Richer 不在 PassAuth 保存业务权限或财务数据。PassAuth 可以通过 Richer 内部 API 初始化/查询 profile、入口状态、角色、本地启停状态和功能权限覆盖，并转发管理员变更；Richer 后端独立强制角色、用户级功能权限、Deal Owner 数据范围、写入事务和审计。平台管理员始终按 Richer 管理员完整权限生效。
- 在 `PLATFORM_AUTH_MODE=required` 下，FormDesk/Stoka 的本地账号生命周期 API 必须拒绝创建账号、修改密码、重置密码、删除账号、模拟账号或直接改角色。

Stoka 当前权限模型是 `role + business permission overrides + customer scope`：PassAuth 展示“角色权限明细”，通过 Stoka 内部接口设置角色、状态、业务权限 override 和客户范围；这些数据仍只由 Stoka 本地 profile 持久化、校验和审计。备份、恢复与系统参数等敏感系统权限不可通过用户 override 下放，并由 Stoka 路由再次执行管理员门禁。默认管理客户由 Stoka 的 `/api/user-preferences/default-managed-customers` 提供用户自助设置，并由 `/internal/platform/users/:authUserId/default-managed-customers` 提供 PassAuth 管理员代管设置，只影响默认筛选，不写入 platform/auth。旧 `/internal/platform/users/:authUserId/module-permissions` 兼容接口已退役，不能重新描述成另一套独立权限存储。

Stoka 数据恢复后的强制重新认证也归 Stoka 边界：Stoka 对已经由 PassAuth 验证成功、且实际发起恢复的高熵 session cookie 计算 SHA-256 指纹，在恢复成功事务中持久化到 Stoka 自己的 `platform_session_reauth_blocks`。这里不保存 cookie/token，不把门禁写入 platform/auth，也不扩展共享 session 业务字段。旧会话后续只能读取或执行退出，所有业务写入由 Stoka 服务端返回 `STOKA_REAUTH_REQUIRED_AFTER_RESTORE`；同一用户重新登录 PassAuth 获得新 cookie 后自然放行。客户端标记只改善刷新后的恢复体验，删除或篡改标记不能绕过服务端门禁。

当前 Stoka 角色或状态由 PassAuth 修改时，PassAuth 会把平台管理员的 `actorAuthUserId`、username 和 displayName 传给 Stoka 内部 API。Stoka 会优先把 `actorAuthUserId` 映射到本地用户并写入 `operation_logs.user_id`；如果平台管理员没有 Stoka 本地 profile，Stoka 仍允许本次平台管理操作，但会在 `operation_logs.new_value.platformActor` 中记录 `source=passauth`、`actorAuthUserId`、`actorUsername`、`actorDisplayName` 和 `stokaUserId=null`，避免为了审计而要求平台管理员伪装成本地业务用户。

## Session 规则

优先使用服务端 session 和安全 cookie。Stoka 已采用 Express session 方向，因此统一平台也应优先沿用这一方向，除非后续有明确理由改为显式 token session。

Session 中只保存共享身份需要的最小信息，例如 `authUserId`。不要把 FormDesk、Stoka、Seal 或 Richer 业务权限塞进共享 session。

服务端会话和客户端工作区必须 fail-closed 地联动：任一 App 的已认证请求返回 401 时，API adapter 派发本 App 的 session-expired 事件，由共享 `@trada/ui/sessionGuard` 立即显示不可关闭的 `SessionExpiredDialog` 并阻止全部业务交互。manifest 中所有运行中 App 都必须接入该 guard；不能只在首次 bootstrap 处理 401，也不能在过期后继续保留可点击的旧工作区。

主动退出不是一次页面导航。每个 App 必须先等待 PassAuth `POST /trada/passauth/api/auth/logout` 成功；有模块本地会话时继续按该 App 的安全顺序完成本地撤销。失败必须保留工作区和重试入口，不得展示假成功；全部必要撤销成功后调用共享 `notifySessionRevoked()`，再进入登录页。共享通知只通过同源浏览器事件和非敏感 `localStorage` nonce 传播，不包含 cookie、账号、权限或业务数据；其它标签页收到后立即进入会话硬门禁。

客户端 idle 阈值与当前服务端 idle 策略保持为 1 小时。keepalive 只能由真实用户活动触发并在页面可见时执行，不能用固定后台轮询维持无人操作的会话。`/trada/` 应用切换器不持有业务会话状态：它在初次加载、重新聚焦/可见及每次 App 卡片点击前调用 `/trada/passauth/api/auth/me`，并监听同一跨标签页撤销信号；结果不是已登录账号时不得继续进入业务 App。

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

离线迁移入口是 `trada/tooling/scripts/ops/passauth-required-cutover.mjs`，计划由 `backend/apps/platform/server/migration/requiredCutover.ts` 生成。早期只返回计划、不执行写入的 `accountMigration.ts` 已删除；它不再是迁移入口或安全契约。

构建 Platform 后，运维脚本提供三个显式步骤（真实环境必须先确认目标与备份，不能作为日常开发命令运行）：

```bash
node trada/tooling/scripts/ops/passauth-required-cutover.mjs dry-run
node trada/tooling/scripts/ops/passauth-required-cutover.mjs manifest --backup-dir <backup-dir>
node trada/tooling/scripts/ops/passauth-required-cutover.mjs apply --confirmation 确认迁移 --backup-dir <backup-dir>
```

- `dry-run` 只读指定的 PassAuth / FormDesk SQLite 和 Stoka PostgreSQL，输出账号、模块关联、授权、旧管理员禁用和密码冲突摘要，不输出密码哈希。
- `manifest` 校验已准备的三库备份并生成备份清单；它不会创建数据库备份。备份包含 PassAuth SQLite、FormDesk SQLite 和 Stoka PostgreSQL，并按脚本要求核对身份、表结构及校验和。
- `apply` 重新读取来源并生成计划，要求精确确认文本、有效备份清单、无密码冲突和可用平台管理员。它实际写入共享账号/授权以及模块本地 `auth_user_id`，不是无副作用的预演。
- 分阶段 checkpoint 绑定计划及备份身份；恢复执行时先检查已完成阶段有无漂移。不得用旧 dry-run、失效备份或手改 checkpoint 绕过校验。

来源路径和 PostgreSQL Compose 目录由显式环境变量提供，真实值仅保存在仓库外服务器信息目录。电话、签章、客户权限、Stoka 角色、仓库、产品、备份权限和业务操作日志始终留在模块自身，不写入共享账号表。

## MFA 状态（未启用）

当前共享账号库保留了 MFA 预留字段（mfa_secret_ciphertext、mfa_enabled_at、mfa_last_totp_counter、mfa_recovery_code_hashes_json）和 platform_mfa_login_challenges 表，但没有对应 API、前端入口或登录流程；管理员与普通账号仍只使用密码登录。现有回归测试也明确断言 MFA 接口返回 404。

在上述字段启用前，不要删除列或表，也不要根据源码推断存量数据为空；不能把 MFA 字段当作已交付能力。真正启用时必须另立计划，覆盖加密密钥管理、TOTP 时钟窗口与重放保护、恢复码、限流、会话升级、审计、迁移和回滚，并保持账号中心与各 App 的边界不变。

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
rg -n "signature|phone|customerIds|backup|operationLog|warehouse|product" backend/apps/platform frontend/apps/platform trada/foundation/shared
```

命中结果必须逐条解释；共享 auth 不应持久化业务数据。

## Folio 资料中心

Folio 是独立业务 App，保存共同资料与同步审计，不把这些数据写入 PassAuth。它要求有效 PassAuth 会话及显式 Folio grant（平台管理员按现有管理员规则放行）；已开通 Folio 的用户可以直接新增、编辑，来源投影冲突管理仍仅平台管理员可操作。Folio 不创建模块 profile，不继承来源应用的业务角色。

FormDesk、Stoka、Richer 的受控投影端点分别验证各自独立的 Folio 服务令牌、已确认来源 ID 与逐字段 Folio 身份映射。仅共同字段纳入投影，签章、业务角色、联系人、财务与历史单据保持应用归属。服务身份不能通过外部用户参数冒充。账号中心只管理模块授权，不读取 Folio 主档。

## 无本地 profile App 的功能权限

Expenses、Calculator、Folio、Buttercheck、Label 的身份继续从 PassAuth 派生；功能权限覆盖及审计保存在各 App 自己的 SQLite，不能写入 platform/auth 或共享包。每个用户的默认能力保持原行为，取消能力只限制对应功能，不扩大原数据归属、Folio read-model/primary 或管理员专属边界。平台管理员不可在功能编辑器内降权。

PassAuth 通过受内部令牌保护的接口读写各 App 权限，保存使用版本比较，避免覆盖其他管理员的更新；写入与审计同事务。权限读取按 App 隔离，一个 App 的 profile 修复失败不阻断其他 App 的面板。响应丢失后先读回核对，不能自动重发写入。Folio 跨 App 最小删除通知和服务接口保持各自授权；Label 应用内打印先取得最新服务端授权，这不限制用户自行截取已读取的内容。
