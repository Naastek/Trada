# Trada 旧功能与旧架构退役核查

> 后续用户已授权正式退役；本报告保留核查时点证据，当前实施与替代本报告建议的结论见 [退役实施记录](2026-11-08-trada-legacy-retirement-implementation.md)。

核查日期：2026-11-08。源码基点：`4bf5fb9e9b277650367b3756709243d073485875`。本报告只提出范围，不授权执行删除、数据转换、权限修改或部署。按本任务明确指定位置交付报告，作为“审计不进仓库”通用约定的本次例外。

## 结论

Folio 正式资料主写方案已经运行在生产，不只是提案。当前进程没有装配旧双向同步器，也没有装配飞书只读采集模型。旧运行装配和旧操作文档是本轮最明确的退役候选；但是它们与仍在使用的客户端、存储、历史身份和生产许可共用代码，不能整目录删除。

FormDesk 的共同资料旧增删改入口已经在服务端拒绝，自动接入存在真实实现；旧资料关联、业务配置、历史快照仍有独立用途。不能把“统一资料维护”解释为取消各 App 的业务维护，更不能删除本地数据库。

飞书身份与审批旧凭据、Fapiao 的拒绝路由、共用 UI 的兼容入口都有现行调用或保护用途。本轮没有证据支持一并删除。一次性迁移工具可作为下一批候选，但尚缺各适用环境完成证据。

未发现足以证明“所有消费者、所有旧数据、所有飞书审批均已完成替代”的证据。因此本报告不提供无条件可执行的整套删除清单，也不把未搜索到引用当成无人使用。

## 证据边界与生产核查

### 本轮实际读取

- 阅读开发规范、仓库地图、认证边界、UI 规范相关段落及 Folio primary/read-model、消费者、历史引用文档；追踪运行入口、服务装配、消费者路由、历史关联、运维控制器和测试引用。
- 运行只读 `npm run deploy:status`，通过已有 SSH 配置读取生产 Folio 台账及进程的白名单环境字段；没有输出凭据、资料正文或数据库。
- 请求生产回环受内部令牌保护的 `GET /internal/read-model/status`；只读取状态，没有调用同步或重试。
- 比较生产发布目录中下列源文件与本工作区 SHA-256。没有部署、启动应用、打开业务库或执行迁移。
- 本任务独立于文件/备份盘点，不计算空间收益，也不继承其他任务的删除结论。题目中的 #17/#18 是并行范围说明，本报告不以其报告为前提。

### 生产结果

| 观察 | 本轮结果 | 能证明与不能证明 |
| --- | --- | --- |
| 发布身份 | `0c5ca24dddb21381e8388d44d05a493f4a27d8af` | 与本地基点不同，不能宣称整个本地版本已上线 |
| Folio 台账 | phase=active，runtimeMode=primary，primaryBackupInitialized=true | 许可与初始化状态；不是所有历史数据核对结果 |
| 实际进程 | PID 460066；FOLIO_RUNTIME_MODE=primary；FOLIO_BACKGROUND_MODE=active | 当前运行模式，不是仅凭文档推断 |
| 实际工作目录 | `/opt/trada/.trada-deploy/releases/0c5ca24dddb2-20261107T080332Z-71828` | 本次采样的服务归属 |
| 内部就绪接口 | mode=primary，ready=true，deliveries=218 | 当前服务的就绪判断；不是 218 条业务档案或所有消费者逐条验收 |
| 发布状态 | maintenanceGates=0，deployLockUsers=0 | 采样时状态，不代表获准发布或删除 |

状态命令沿用“read-model=active”显示台账阶段；实际模式必须结合 runtimeMode 与进程、内部探针判断。本轮三者一致为 primary。

生产目录与本地以下文件摘要一致：

| 文件 | SHA-256 |
| --- | --- |
| backend/apps/folio/server/index.ts | 5ab727fcd03eee9950f2c98e393ef9d4013612d29049ea0c3b582446b89c817c |
| backend/apps/folio/server/primaryRuntime.ts | 9058d89ef54fffb29cf4c13ae5fc3471c1b8d0a3bd140331234814fb520ca57f |
| backend/apps/folio/server/primaryService.ts | 2dfd98efc48d62ff21f92316290f9d5773f129133b176035459160b911603bce |
| backend/apps/formdesk/server/automaticFolioRoutes.ts | ea88877ebf4810145d21302d79689a42f94879a9fc66eb0ed96c196656c71af6 |
| backend/apps/richer/server/automaticFolioRoutes.ts | ebf904c01078cfa9641e390edb0d1e387eaa1ce8c773c1d70768cf73a0686f48 |

源文件存在及摘要一致，不能替代消费服务当前加载的编译产物和业务验收。本轮未逐个验证消费者进程/容器、真实租户飞书权限、审批待办及历史数据库汇总；这些项目均保留为条件，不假定完成。Stoka 最初探测的 `src/routes` 路径不存在；实际源码位于 `server/modules/masterData/`，未取得该文件的生产摘要。

## 逐项退役判断

### 1. Folio 旧双向同步装配：有条件成套退役

**旧实现及调用者：** `backend/apps/folio/server/index.ts` 的 legacy 分支构造 `createSyncService`、飞书删除/变更 inbox、事件路由、订阅和 `startBackgroundWork`。相关文件为同目录 `syncService.ts`、`backgroundWork.ts`、`feishuChangeInbox.ts`、`deletionEventInbox.ts`、`feishuDeletionEvents.ts`、`deletionSubscription.ts` 及配套测试。运行模式解析在 `readModelRuntime.ts`，未设置模式仍默认 legacy，故旧本地/兼容环境仍可进入。

**实际替代：** `primaryRuntime.ts`、`primaryService.ts`、`primaryStore.ts` 在 Folio 本地保存共同资料、修订和待投递任务，以飞书为单向备份，并调用消费者投影。生产已核实 primary 且 ready。

**影响与保留范围：** 旧事件、冲突、删除恢复记录具有历史价值；不能删除其表、修订、来源映射或未处理事项。`feishuClient.ts` 被 primary 直接导入，`repository.ts` 也是 primary 存储入口，不能随旧同步器删除。共享的 `createApp.ts`、投影、版本和来源快照接口也不是旧装配独占。

**退役条件和最小范围：** 先列出其余部署/开发使用者，确认不再需要 legacy 装配，并核对旧 inbox 未决事项和恢复用途。首批只去掉 legacy 分支、该模式配置和独占的后台 writer/事件服务及其测试、文档入口；逐项做导入闭包核对，共用模块保留。历史表不在此批范围。

**验证：** primary 启动、保存及并发、附件、飞书备份失败重试、消费者回执、历史精确读取、停止后台任务测试；确认旧模式无法静默启用。任何后续生产变更仍按既有发布规则，不新增门禁。

### 2. 飞书只读采集运行模型：现行生产已替代，恢复代码需拆分

**旧实现：** `readModelRuntime.ts`、`readModelLifecycle.ts`、`readModelService.ts`、`readModelStore.ts`、`readModelHttp.ts` 及 `index.ts` 的 read-model 分支，方向是飞书录入、Folio 采集。

**替代与上线：** primary 的 Folio 主写、飞书备份已经在线。`docs/runbooks/folio-read-model-cutover.md` 仍写默认 legacy、线上尚未切换及飞书原生录入；这些当前操作指导已被生产事实及 `FOLIO_PRIMARY_CONTRACT.md` 取代。

**仍有调用：** `primaryRuntime.ts` 从 `readModelPermit.ts` 导入正式启动许可。`trada/tooling/scripts/ops/folio-read-model-cutover.mjs` 明确同时处理 primary 和 read-model，并在 primary active 阶段记录备份初始化。名称带 read-model 不等于仅服务旧架构。

**成套范围和条件：** 可先更新/撤下旧 read-model 操作指引及主线索引，标明历史定位，避免执行错误方向。删除旧采集装配需先证明没有其他 read-model 环境；控制器必须逐函数区分首次切换、后续绑定及失败恢复。不得整删 `folio-read-model-*` 文件、`folio-runtime-fence.mjs`、许可、台账、维护门、pending 或被保留源码。

**影响与验证：** 不改历史 ID、版本、表和恢复归属。验证 primary 已 active 后的下一次发布、拒绝旧 writer、失败保留现场和恢复绑定；首次切换工具的删除条件是全部适用环境完成且未完成现场已收敛，不是单个进程 ready。

### 3. 各 App 旧共同字段维护：部分已拒绝，业务维护不能退役

**旧实现：** FormDesk `server/registerFormdeskMasterDataRoutes.ts` 的 `/api/master-data/:resource` 通用增删改。代码现已对 Folio 管理资源调用 `retiredMasterDataWriteError()`；读取和非共同资料资源仍走原权限与 repository。

**替代：** Folio primary 共同资料编辑，FormDesk `automaticFolioRoutes.ts`、`automaticFolioStorage.ts` 负责自动接入；三个消费 App 的 `folioProjectionRoutes.ts` 处理共同字段投影。Stoka 自动接入位于 `server/modules/masterData/automaticFolioRoutes.ts`；Richer 位于 `server/automaticFolioRoutes.ts`。生产 Folio 已在线；FormDesk/Richer 源码摘要已对应，消费者实际产物与全流程未逐一验收。

**调用者和影响：** FormDesk `createApp.ts` 仍装配目录、权限和业务版本解析；本地业务编号、签章、默认抬头、服务客户、个人偏好及历史单据并未被 Folio 取代。Stoka/Richer 的业务组、客户范围、库存包装约束也不是公共字段。

**退役范围：** 候选只限已拒绝的共同字段旧编辑界面及其独占处理分支，不能删通用 master-data router、repository 或资料表。拒绝响应可继续为旧客户端提供明确错误，不必为了减少几行代码立即去掉。

**条件与验证：** 按资源列出前端调用与服务端判定，再证明新资料新增/编辑/停用、无 Folio 权限、离线错误、旧业务读回均正确；验证服务配置不被投影覆盖。没有完整替代的本地业务维护保持原样。

### 4. 手工关联、旧身份转换与历史快照：当前保留

**旧入口：** FormDesk `folioSourceBindingStorage.ts`、`folioCustomerReview.ts`；Stoka `server/modules/masterData/folioBindingRoutes.ts`；Richer `server/folioBindingRoutes.ts`、`folioExistingBinding.ts`。这些处理既有 source ID 与 Folio ID 的明确关联、暂存及激活。

**替代边界：** 自动接入替代“新资料必须人工接入”，没有替代“存量旧资料必须人工核对稳定身份”。`FOLIO_PRIMARY_CONTRACT.md` 明确保留历史未关联资料，不能从名称猜合并。生产 ready 不证明未关联数为零。

**数据/权限影响：** 删入口可能让旧资料无法接入；删映射会打断历史引用；绕过人工 pending 会改变责任和权限。`folio_customer_identity_reviews` 是身份转换证据，不是真实集团归属表。FormDesk 的集团/主体关系不能用 review 是否存在来判断。

**条件及验证：** 只在只读汇总确认所有存量已核对、无人工 pending/失败重试且不再需要人工更正后，考虑退役“关联操作”分支；稳定映射和历史快照保留。以原 ID、旧编号、客户权限、包装冲突、原发起人重试和精确历史版本做回归。当前不具备删除条件。

### 5. 一次性目录/SKU 转换工具：候选，未证明用完

**旧实现：** `backend/apps/folio/scripts/migrateCatalogV2.ts`、`migrateSkuPackaging.ts` 及同名测试；前者有独立 CLI 与目录计划，后者维护 SKU 包装转换计划及回执。

**替代：** 现行正式目录和 SKU 校验位于 `server/catalog.ts`、`server/domain/skuPackaging.ts`，primary 保存仍需遵守包装事实；两者不是继续运行旧迁移的理由。

**上线和调用证据：** 脚本及测试仍存在，代码搜索可见 CLI 入口；本轮没有读取各环境转换台账、回执或确认不存在外部手工使用。primary active 不能证明这两个不同迁移都已完成。

**最小范围：** 全部适用环境完成、无 pending、无需继续转换时，可一起删两组一次性脚本及独占测试、调用说明；`scripts/catalogV2.ts` 等辅助模块须先检查复用，不整删 scripts。已应用迁移、业务校验、历史映射和回执不删。验证现行构建/目录与包装回归及运维引用，恢复工具可从历史取得，不重写已应用迁移。

### 6. 飞书身份统一、事件入口与旧审批凭据：不能整体退役

**旧实现和实际调用：** Seal `server/feishuIntegration.ts` 的 `legacyWebhookConnection`、`legacyEventConnection` 与按实例解析凭据；Expenses `server/feishuEventMaintenance.ts` 的旧 reader 和重试资格，`feishuIntegration.test.ts` 覆盖旧交接记录转为可重试提交。

**替代：** `packages/feishu-identity/` 提供统一个人身份与规范凭据契约，`backend/integrations/feishu-ingress/src/discovery.ts` 发现当前接收版本。该文件明确旧归档版本继续留在原 public callback；其 README 明确网关不会代为退役旧 callback。

**上线缺口：** 本轮未查询真实飞书控制台订阅、各连接版本、未完审批与旧 credential reader 归属，因此只确认代码具有替代与兼容能力，不宣称切换完成。

**影响及条件：** 旧实例查询、撤回、重试、事件验签可能依赖旧应用凭据。须按连接/版本核对所有在途实例、读权限、回调及失败任务，证明新入口不丢事件、不串租户且旧历史仍可读取，再移除该连接的独占旧回调和新建写入口。历史 reader、实例归属、不可变上下文不能随之删除。Expenses 审批写飞书不属于 Folio 主档旧 writer，不在共同资料退役范围。

### 7. Fapiao：功能已退役，残余主要是拒绝和隔离保护

**证据：** 现行 manifest 只有十个运行 App，无 Fapiao；`docs/ops/nginx-trada-dual-app.conf` 保留 `/trada/fapiao` 与 `/trada/fapiaorule` 拒绝位置。`deploy-production-remote.sh` 的 `assert_fapiaorule_retired` 检测旧服务、库和代码路径，明确不负责备份/恢复该 App。`delete-auth-user.label-calculator.mjs` 及相关测试保留跳过旧 App 的处理。

**替代及状态：** 这是已取消的功能，不应虚构由 Expenses 等 App 全面替代。本轮未逐个请求公网旧路径或盘点旧服务文件；生产发布状态不等于这部分完整验收。

**范围与风险：** 404 和防复活检测有实际用途，删除 Nginx location 可能落入其他兜底路由。旧可选参数和占位结果可以作为精简候选，但要成套核对 launcher、位置参数协议、备份/恢复与删账号测试，不能只删变量。保留拒绝契约，不触及旧备份和磁盘统计。

### 8. 通用 UI 与旧兼容样式：有真实消费者，不能按名字删除

**现状：** `trada/design-system/src/styles.css` 导入 `styles/foundation.css`；FormDesk、Seal、Expenses、platform 的 App CSS 仍直接导入该共享入口，Folio 页面大量使用 `@trada/ui`。Stoka 的 `src/App.css` 仍导入 `styles/trada-redesign-foundation.css`。

**替代边界：** 共享组件/tokens 是当前方案，但兼容 CSS 入口自身仍服务当前调用者；同名或看起来相似的业务布局并不意味着可相互替代。本轮没有完成所有弹窗、表格、滚动面及窄屏行为逐项比较，也没有生产浏览器样式验收。

**范围、条件和验证：** 只在逐个控件确认共享替代覆盖语义、键盘、滚动、布局后删除独占旧实现及其失效样式/测试。不得删除共用入口或把业务组件上移共享层。需要真实页面宽窄屏、主题、Modal 和焦点验证；当前不列为可直接删除项。

## 最小退役批次与真正需要决定的事项

| 批次 | 可提交的最小范围 | 执行前证据或决定 | 验证方式 |
| --- | --- | --- | --- |
| 先校正文档 | 旧 read-model 操作方向、未上线表述及导航引用 | 以本轮生产 primary 事实为依据；不改业务取舍 | 链接、文档互相引用与当前控制器参数核对 |
| 旧装配精简 | Folio legacy/read-model 独占运行分支、服务、配置及测试 | 确认其他环境不再支持旧模式；旧未决事项与恢复依赖核对 | primary 正常/故障、后台生命周期、生产许可与下一次发布恢复回归 |
| 一次性工具 | 目录/SKU 转换脚本及独占测试/说明 | 各适用环境完成证明；不留未完成现场 | 导入/运维调用闭包、目录与包装行为测试 |
| 旧手工入口 | 仅未来已无存量使用的关联操作 | 稳定身份与 pending 汇总；是否继续保留人工更正能力 | 存量关联、权限、历史引用回归 |
| 暂缓 | 飞书旧审批 reader/callback、Fapiao 拒绝、UI 兼容入口 | 逐连接/逐控件事实，不以整体授权代替 | 实例生命周期、拒绝路由、真实 UI 验收 |

需要用户取舍的实际问题是：是否继续支持旧 Folio 运行环境，以及在存量完全核对后是否仍保留人工关联能力。primary 共同资料主写、业务权限继续归各 App 已有明确实现与契约，本轮不重新发明方案。当前无需用户批准任何删除；本报告没有执行退役。

## 限制与交付核对

本报告覆盖题目给出的主档、身份、UI 线索以及检索发现的明确兼容链路，不声称已经枚举全部 App 的每个产品功能。未查询数据库业务正文，未统计所有历史未决数，未验证所有外部调用者或租户配置；对应候选均有条件，不以缺证据推定可删。

本轮仅新增本报告；未改源码、测试、配置和规范。验证采用路径核对与 `git diff --check`，没有为研究报告新增测试，也没有启动本地服务或执行生产发布。后续实施应在原有验证机制内完成，不新增流程、守卫或退役框架。
