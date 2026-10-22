# Agent 工作指南

本文件给 Codex、Claude Code、Cursor Agent 等 coding agent 使用。除非用户明确要求覆盖，这些约定适用于整个 Trada 仓库。Claude Code 通过根目录 `CLAUDE.md` 的 `@AGENTS.md` 导入读取本文件；本文件是 agent 约定的唯一真实来源，其它规则文件只允许引用，不允许复制。

## 项目概览

Trada 是统一平台，以 `trada/foundation/shared/src/app-manifest.json` 为应用清单，当前运行 App 为 PassAuth（共享登录壳层）及 FormDesk（制单台）、Stoka（进销存/调度）、Seal（用印归档）、Expenses（报销）、Richer（管理会计）、Calculator（盈利测算）、Folio（资料中心）、Buttercheck（为了黄油！）和 Label（样品标签）。它们共用 platform/auth host，并通过 npm workspaces 管理；业务应用之间必须保持数据和权限边界清晰。Fapiao 已退役，源码、运行时入口和生产历史业务数据均已删除；只保留旧 URL 的 404 门禁、必要审计和负向回归边界。

技术栈：Node >= 22.16.0、TypeScript ~5.9、React 19 + Vite 8（前端）、Express + Drizzle ORM（后端）、Vitest 4（测试）、lucide-react（图标）。数据库：Stoka / Richer 用 Postgres，FormDesk / Seal / Expenses / PassAuth / Calculator / Folio / Label 用 SQLite；Buttercheck 的任务资料仅存会话内存。

## 环境与任务隔离

- 默认复用 Mac 对应项目的主工作区或当前任务已有工作区，不因新任务或新会话自动创建 worktree；用户明确指定云端，或任务经核实适合云端时才选择云端，并说明依据。一个任务固定执行环境，记录主机、工作树、分支、HEAD 和资源归属。
- 动手前只读盘点 `git worktree list`、本地/远端跟踪分支及各工作树 dirty 状态，确认已有任务和 owner；远端跟踪引用未刷新时注明只是本地缓存。仅在确认现有并行任务存在无法在同一工作区安全协调的真实冲突时，才从核实基线新建 `codex/<主题>` worktree，并记录冲突原因、双方 owner、整合与退出清理条件。已有相关改动按文件和功能核对、在授权范围内整合，不因 dirty 或路径重叠自动另开工作区，不重置其他任务的工作树。
- 转移环境用已提交版本或可审查补丁，附未提交改动与验证记录；断连后先核对原任务、进程、部署锁和实际版本，不重复启动工作或发布。不覆盖、提交或清理其他任务的改动与资源；路径重叠先协调 owner 和整合顺序，只有满足上述冲突条件才使用新工作区。
- 任务结束后，在已授权范围内将有效改动整合回主工作区，完成对应验证；确认 owner 已释放、无运行依赖且未纳入改动可恢复后，按授权清理临时工作区和分支，收敛到一个主工作区。保留正常 Git 历史与必需的生产回滚能力，不积累无期限工作区副本；不可恢复的永久删除仍须精确操作审批。

## 边界分级

**必须做：**

- 改动前先读「先读上下文」列出的文档；完成后按「完成前检查」运行验证。
- 每次有可运行入口的改动完成后，必须复用或启动受影响的本地服务，准备可重复、非破坏的本地示例数据并完成验收；验收后默认清理本次临时服务，交付复现方式与验证证据，用户明确需要继续预览时才保留；详细要求见「本地可验收交付」。
- 涉及迁移、seed、备份、财务/月结写入、敏感字段、令牌、生产配置时，逐条遵守「工程与数据安全硬约束」。
- 统一 UI（页头/AppShell/侧栏/Modal/状态/权限展示）改动必须检查 manifest 中全部 `runtimeEnabled` 应用；页头只走共享 `Page`（见「UI 一致性与前端入口覆盖」）。
- Critical / High / Medium 级别修复必须补可重复的回归测试。

**先问再做：**

- 提交、生产发布和 push 按「Git / 提交约定」逐阶段核对授权；已获授权的阶段自动继续，范围扩大或缺少授权时说明原因并一次询问。
- 修改可复用/共享组件本体（相对于只改调用处）：先确认是否连组件一起改（见「变更原则」）。
- 删除列/表、`delete`、`truncate`、重写历史数据的迁移：默认迁移非破坏，例外条件见「工程与数据安全硬约束」。
- 修改 Nginx、部署脚本或共享服务器资源：先读仓库外服务器信息目录（见「认证和账号中心」），不得动其它项目占用的资源。

**绝不要做：**

- 提交密码、token、密钥、生产 `.env`、数据库/备份文件（完整清单见「安全和私密信息」）。
- 把 FormDesk / Stoka / Seal 的业务数据或业务权限混进 platform/auth、`trada/foundation/shared/`、`trada/foundation/contracts/` 或 `trada/design-system/`。
- 手改构建产物 `dist/`、`dist-server/`；改写已应用的 `backend/apps/stoka/drizzle/*.sql` 迁移文件。
- 在 seed 里覆盖用户维护的值；在运行期裸复制 SQLite 主文件当备份。
- 把会话令牌写入 `localStorage` / `sessionStorage`；前端吞掉 API 错误展示假成功。
- 把根 `/api/*` 退役路由当作新接口入口。

## 先读上下文

开始改动前先查看：

- 根目录 `README.md`
- 日常工作流、验证范围和完成标准：`trada/docs/development.md`
- 当前应用自己的 README，例如 `frontend/apps/formdesk/README.md` 或 `backend/apps/formdesk/README.md`
- 根目录和目标应用的 `package.json`
- 认证、边界或账号相关任务：`trada/docs/architecture/auth-boundaries.md`
- Stoka 业务规则相关任务：`docs/domain/stoka-rules.md`
- Richer 财务、利润、现金占用、合同、对账或特殊单相关任务：`docs/domain/richer-rules.md`
- UI、壳层、权限展示或新软件接入任务：`trada/docs/ui/trada-ui-design-system.md`
- 新增功能或增改任何用户可见文案（含字段、弹窗、提示、空态）：改动前必须读 UI 规范的「文案准入与交付门槛」及「信息分层与按需说明」，先决定删除、直接显示、按需提示或帮助页，再写 JSX；完成时提供分类依据并运行该节指定的文案护栏。纯文案改动也适用。
- 与任务相关的 `docs/`、测试和已有实现

不要基于猜测扩展架构。优先沿用现有目录、命名、测试方式和错误处理风格。

## 目录边界

### 共同资料单向化（实施目标与迁移边界）

- 新的共同基础资料能力以「飞书原生录入 → Folio 只读采集、校验、发布 → 各 App 消费」为目标。Trada 的录入入口可打开经配置的飞书原生页面；不能用 Trada 自建表单调用飞书写 API 冒充只读。
- 现有双向 `sync.run` 尚未退役，不能作为只读刷新入口；任何新采集路径必须证明不含远端创建、更新、附件上传或反向采纳 App 值。只读采集快照不等于已经校验业务关联并发布。
- 保留稳定 Folio ID、来源映射、版本审计、业务单据历史快照及 App 自有配置。App 本地选用登记、幂等恢复、投影和任务状态是允许的本地写入，不因主档只读而删除。
- 联系人尚无飞书来源，不擅自删除联系人。用户已确认允许 Expenses 报销审批（含重提）与相关业务附件继续写入飞书；此例外不允许共同基础资料回写，也不向 Folio 只读采集器开放上传或写能力。凭据/scope、存量对账、数据库迁移与生产切换均需单独核对授权。当前实现与分阶段门槛见 [单向主档契约](docs/product/master-data-center/FOLIO_READ_MODEL_CONTRACT.md)。


- `frontend/apps/formdesk/`、`backend/apps/formdesk/`：FormDesk 制单台，拥有自己的服务、资料库、签章、客户权限、SQLite 数据、日志和备份。
- `frontend/apps/stoka/`、`backend/apps/stoka/`：Stoka 进销存/调度应用，拥有自己的服务、Postgres 数据、操作日志、备份和业务规则。
- `frontend/apps/seal/`、`backend/apps/seal/`：Seal 用印归档系统，拥有自己的服务、SQLite 数据、上传原件、OA 截图、规范 PDF、归档 PDF、印章/签名资产版本、搜索索引、审计日志和用印权限。
- `frontend/apps/expenses/`、`backend/apps/expenses/`：Expenses 独立报销工具，拥有独立 SQLite、上传目录、路由和 `module_grants` 授权；发票规则、报销工作台和飞书费用流程均只在此模块演进。
- `frontend/apps/richer/`、`backend/apps/richer/`：Richer 管理会计应用，拥有自己的采销业务、执行、运费、结算、利润证据、PostgreSQL 数据和审计边界。
- `frontend/apps/calculator/`、`backend/apps/calculator/`：Calculator 盈利测算应用，拥有按 PassAuth 用户隔离的计算记录和 SQLite 数据，不承载其他应用的业务事实或权限。
- `frontend/apps/folio/`、`backend/apps/folio/`：Folio 资料中心，独立拥有共同资料、来源映射、同步、投影、通知与审计；业务应用只保留各自业务事实和权限。
- `frontend/apps/buttercheck/`、`backend/apps/buttercheck/`：Buttercheck 临时资料核对工具，原件和结果仅在已认证会话内存中处理，退出或过期后清除，不归档到其他应用。
- `frontend/apps/label/`、`backend/apps/label/`：Label 样品标签工具，模板按 PassAuth 用户隔离；主体和联系人从 Folio 只读获取，标签版式与打印边界由本模块维护。
- `frontend/apps/platform/`、`backend/apps/platform/`：PassAuth 共享登录、会话加载、模块切换和账号中心壳层。
- `trada/foundation/shared/`：仅放跨应用安全共享的代码（模块授权模型、运行时端口拓扑等）。
- `trada/foundation/contracts/`：跨包共享且已经稳定下来的 TypeScript 请求/响应 DTO 与 schema，不放组件、路由、数据库客户端或业务运行时逻辑。
- `trada/foundation/backend-kit/`：只放通过共享准入的后端传输不变量；当前包括 PassAuth 校验请求和内部 token 校验，不放 actor、业务权限、工作流、数据库或飞书实现。
- `packages/formdesk-domain/`：FormDesk 前后端 adapter 共用的纯原文解析领域逻辑；它属于 FormDesk，不是跨 App 共享层，不放 React、Express、认证、权限、数据库、PDF 或 I/O。
- `trada/design-system/`：跨应用共享的 AppShell、布局、表单、表格、状态、弹窗、会话保护、主题和设计 token，同样不能放业务数据或权限逻辑。
- `docs/`：迁移、运维、设计和执行计划文档。
- `trada/tooling/scripts/ops/`：生产部署脚本、PassAuth required 模式切换工具和兼容退役门禁检查。
- `.codex-local/`、`.private/`：本地私有目录，不进入版本控制；服务器访问、SSH、生产 env 和共享服务器资源清单统一放在仓库外共享目录。

自动生成的内容不要手改：`dist/`、`dist-server/` 是构建产物（已被 gitignore）；`backend/apps/stoka/drizzle/` 下的迁移 SQL 用 `npm run db:generate` 生成，已应用的迁移文件不要改写。

## 命令入口

启动、测试和构建命令见 [根 README](README.md#快速开始)，验证范围与完成标准见 [开发规范](trada/docs/development.md)。数据库命令以目标后端 README 与 `package.json` 为准；执行迁移和 seed 前仍须满足下文数据安全约束。

### 验证影子工具（第一阶段）

- `verify:shadow` 仅为显式本地影子入口，实际执行仍以原样 `verify:full` 为依据；现有 CI 未切换，候选选择不可作为缩减门禁授权。
- 未知依赖、共享、认证、迁移风险保守全量；import 图或路径命中不等于依赖闭合。合成漏测挑战不等于真实测试结果比较。`verify:shadow:compare` 只读校验归档与 Vitest JSON，缺同 SHA/环境/run attempt/独立清单/完整结果必须判缺证；旧失败或旧成功不得成为新 SHA 的资格，比较退出 0 也不授权 gate。
- 最小本地采集入口 `verify:collect -- --out <新目录> [--run]` 记录实际内容 sourceId；dirty 的 committedSha 必须为空。Node 观察清单不是独立完整清单，skip 与真实数据库/容器项须明确缺证或 blocked；完整门禁须先协调重测试窗口。
- 报告保存在仓库外新文件；缺失/跳过/取消状态不得写成通过。计时父子阶段不可相加；详细范围与后续门槛见 [影子验证](trada/docs/development/verification-shadow.md)。

## Git / 提交约定

- 用户指定交付终点时，补齐该终点必需且已授权的前置步骤。当前约定的交付链为：整合已完成且相关的改动 → 自动测试 → 必要人工/业务验收 → 本地提交 → 部署同一提交 → 线上验证 → GitHub 推送。整合只纳入已核实完成、归属明确且获授权的改动，不把其他任务的 dirty 文件一并提交。
- 用户说“push 到 GitHub”时，按上述已约定链条核对并补齐前置阶段；明确“只推分支备份、不部署”等较小范围时，以该限定为准。只要求文档、审查或本地修改不授权提交/发布/推送；只要求 commit 不授权部署。纯文档或测试没有可发布运行差异时，记录发布阶段不适用，不为走完链条调用部署器。
- 已授权阶段满足门槛后自动继续，不重复询问。缺少业务验收、生产范围/版本未确认、迁移或凭据操作超出授权、工具报告 `blocked` 时，先完成独立准备，推荐具体下一步并就缺口询问一次；审批与安全限制始终有效。本文描述流程，不授予无限生产操作权限，也不代替当前任务的用户授权。
- 本地提交前核对差异及敏感文件；提交信息用英文祈使句，影响 App 版本时按 [开发规范](trada/docs/development.md#版本追溯)补中文更新说明。有效的同版本、同输入、同环境检查可以复用；整合、修复或配置/依赖变化后补受影响验证，保留命令、SHA/工作区指纹、环境和结果。
- Folio 旧 writer 切换到只读模型时，维护前确认内部探针配置与公开资源权限；投影启动前按正式协议转换许可锁，不释放恢复/备份互斥锁。持久 fence 失败必须保留维护和证据，不自动启动旧 writer；详见 [发布规程](trada/docs/ops/scoped-release.md#folio-只读切换的发布门禁)。认证健康、运行身份和真实公网资源验证不可省略。
- 生产发布始终使用 [按范围发布与中断恢复](trada/docs/ops/scoped-release.md) 中校验完整当前 HEAD 的正式入口。commit 不自动触发部署；一次发布的制品、线上验证和发布收据须对应同一候选提交。分别记录 GitHub main、已安装发布工具和各应用实际运行的 SHA，不能默认三者相同。部署后仅追加发布/构建工具、测试或文档固化时，可验证后先集成 GitHub，并列明差异范围及生产尚未安装的部分；不得为追齐 SHA 再开维护。业务运行代码变化仍须补受影响验证并核对发布授权；范围扩大不得借 `--full` 自动放行。
- 推送前复核 `origin`、目标分支、提交范围和该终点的证据。远端操作仅在用户授权范围内执行；不得自行 pull、创建 PR、强推或删除分支。中途失败保留已完成阶段与证据，报告阻塞，不把部分完成称为交付成功。

## 数据和权限规则

- FormDesk、Stoka 和 Seal 的业务数据必须隔离，不能把客户、产品、仓库、单据、库存、操作日志、签章、用印记录、合同文件、印章库、签名库、归档 PDF 等数据混进共享 platform、`trada/foundation/shared/`、`trada/foundation/contracts/` 或 `trada/foundation/backend-kit/`。
- Platform/auth 只能持久化共享账号用户名、显示名、密码哈希、账号状态、平台管理员标记、模块访问授权和登录会话状态。
- `packages/feishu-identity/` 独立拥有经验证的个人飞书身份、租户映射、来源证据、撤销及对应审计，使用独立数据库；PassAuth 仅托管其认证入口，不把身份表写入账号库。应用凭据、审批配置、收款资料、用印权限与业务审计仍留在各 App。绑定不授予模块权限；生产启用、存量证据导入及回滚须独立核对，默认不开启。
- PassAuth 可以作为管理员统一入口调用 FormDesk/Stoka/Seal 的内部管理 API 来查询和初始化模块 profile；业务权限仍由各自应用存储、校验和审计，不能持久化到 platform/auth。Seal 的用印权限、资产、归档、搜索和审计只属于 Seal。
- `authUserId` 是跨应用唯一稳定身份桥。业务权限、业务 profile 和操作日志归属仍由各应用自己维护。
- `trada/foundation/shared/`、`trada/foundation/contracts/`、`trada/foundation/backend-kit/` 和 `trada/design-system/` 不能包含应用专属权限、业务资料、数据库凭据、备份逻辑或生产配置。`packages/formdesk-domain/` 只能包含 FormDesk 自己的纯领域解析规则，不能承载运行时或被当作跨 App 共享层。
- 任何跨应用认证桥接都必须显式校验边界，并避免把一个应用的业务权限隐式带到另一个应用。

## 认证和账号中心

- 当前 Trada 共享路由统一位于 `/trada/` 前缀下：`/trada/`、`/trada/login`、`/trada/account-center`，以及 manifest 中每个 `runtimeEnabled` App 的 `publicBasePath` 和 `apiBasePath`；技术键和路径以 manifest 为准。已退役的 `/trada/fapiao/*` 与 `/trada/fapiaorule/*` 必须返回 404，不得重定向到 Expenses。
- 共享服务器上的非 Trada 项目、保留公网前缀、本机端口、部署目录、证书路径和 SSH 信息只记录在 `/Users/junyu/DevProjects/SC Server Info/tencent cloud 1/server-access.md` 及同目录相关文件中。Trada 代码、部署脚本、Nginx 改动和新模块规划必须先读取该目录，不得复用、删除或改写其中标记为其它项目占用的资源。
- 账号中心直接管理共享账号用户名、显示名、账号类型、账号状态、密码修改或重置、模块访问授权，以及必要的创建/更新时间。
- 账号中心可以通过模块内部 API 管理 FormDesk 客户权限和 Stoka 角色/业务权限，但不能管理 FormDesk 电话、签章，不能管理 Seal 印章库、签名库、用印记录或归档，也不能把 Stoka/Seal 备份权限、操作日志权限或业务权限持久化到 platform/auth。
- Expenses 是共享工具：验证有效 PassAuth 会话和显式 module grant；新账号和新 App 默认不开通，由账号中心逐账号管理。Expenses 不创建模块本地 profile 或业务角色，也不把规则或审计记录写入 platform/auth。
- 共享 session 只保存最小认证信息，例如 `authUserId`。不要把模块业务权限塞进共享 session。
- 账号迁移必须先 dry-run，列出将创建、将关联、冲突和未关联的账号/profile；密码哈希冲突不能静默选择来源。

详细规则见 `trada/docs/architecture/auth-boundaries.md`。

## Stoka 业务规则

- Stoka 角色、业务权限、操作日志、备份和恢复权限属于 Stoka，不属于 platform/auth。
- SKU 必须独立计算；库存预测、历史回放和正式需求覆盖仅使用同仓同 SKU 的供给，既有备选产品配置仅保留为参考，不参与自动替代。详细口径见 `docs/domain/stoka-rules.md`。
- 产品不是默认对所有客户开放，需求必须校验启用的产品客户绑定。
- 客户计划和客户订单直接拆到港口大仓，不再维护客户 DC 或 DC 到仓库映射。
- 计划的大仓拆分直接取自飞书源记录；本地分摊模板与导入接口已退役，历史模板和审计保留，不参与当前计算。
- 计算引擎必须确定、可测试、可重复执行。
- 关键业务修改、人工调整、账号角色状态修改、备份恢复操作必须记录操作日志。

详细规则见 `docs/domain/stoka-rules.md`。

## 变更原则

- 改动保持小而聚焦，不顺手重构无关代码。
- 修改前后用 `git status --short` 确认工作区，不覆盖用户已有改动。
- 新增行为优先补对应测试；修 bug 时先用失败用例或明确复现锁定问题。
- 用户指定的修改如果涉及可复用组件、共享组件或被多个模块调用的组件，先询问用户是否需要连同组件本身一起修改，避免只改调用处造成行为不一致。
- 组件修改完成后，应检查并同步调整其他调用该组件的模块；必要时补充对应测试或验证，确保调用方展示、交互和权限行为一致。
- 前端改动要遵循现有视觉风格和交互密度，避免把业务工具做成营销页。
- 内部运营 UI 保持紧凑、表格优先、8px 圆角、lucide-react 图标；不要做营销页、大 Hero 或装饰性强的页面。
- manifest 中全部 `runtimeEnabled` App 的 UI 壳层、侧栏、主题、权限展示必须遵循 `trada/docs/ui/trada-ui-design-system.md`。
- 后端改动要明确输入校验、错误返回、会话权限和数据持久化边界。
- 文档要写当前真实状态；不确定的规划内容标明是未来目标。

### 模块化与 Agent 自动治理

- 新建或提升共享 module 前，必须在实现说明或测试中确认：至少两个**长期存在**的 adapter、真正相同的 invariant、明确排除的业务职责、deletion test，以及调用方生命周期。仅文件相似、使用同一第三方平台或复制代码，不足以证明共享 seam。
- 生命周期为 `retiring` / `retired` 的 App 不得塑造新的永久共享 interface。Fapiao 已从 manifest、源码、授权和运行时中删除；后续发票与报销业务只在 Expenses 演进。历史 Fapiao 数据的保留或擦除不构成恢复运行时的理由。
- 不同外部 App、租户、权限范围或业务流程默认保持独立。例如 Seal 与 Expenses 使用不同飞书 App 和流程，不共享飞书连接、token、secret、映射、审批状态或业务实现。
- App 身份、源码根、路径、端口与生命周期以 `trada/foundation/shared/src/app-manifest.json` 为机器可读来源；新增、退役或改名 App 时必须同步通过 manifest 完整性测试，禁止只改手写列表。
- 新建 App 必须先运行 `npm run scaffold:app -- ...` 的默认 dry-run 并审查计划，再显式追加 `--write`；生成结果保持 `runtimeEnabled=false`、`grantable=false`，不得由 scaffold 自动接入 App switch、Nginx、systemd 或生产部署。
- 每次发布和新 App 启用必须核对维护、发布备份、每日备份、保留校验和恢复验证；数据库/附件等持久化范围变化同步更新覆盖，不得遗漏新应用或新增存储。规则与自动门禁见 [备份维护与保留](trada/docs/ops/backup-maintenance.md)。无持久数据应用必须显式声明及说明；脚手架保持停用，不能自动扩大生产范围。
- 完成跨 App、共享 package、目录边界、AppShell 或基础设施改动前，必须运行 `npm run verify:architecture`；该命令通过不替代对应应用的 lint/test/build。
- 架构例外必须有可搜索的原因、owner 和退出条件；不得用无期限 allowlist 掩盖未纳管的新 App 或跨 App import。

## UI 一致性与前端入口覆盖（硬约束）

同类 UI 必须优先走共享 `@trada/ui` / Layout / Config，禁止各应用重复造同名组件或同名 CSS。当前 UI 规则只以 `trada/docs/ui/trada-ui-design-system.md` 为 source of truth；`docs/ui/UI_UNIFICATION_STRATEGY.md` 等审计/实施文档只作历史证据。后端入口覆盖见 `docs/product/BACKEND_FRONTEND_COVERAGE_STRATEGY.md`，PR 与回归勾选 `docs/checklists/`。

1. **页头单一来源**：标题/描述只走 `@trada/ui/surfaces` `Page`，默认紧凑（标题 `sr-only`、无装饰描述）；禁止手写 `className="workspace-header"` + `<h1>` 或本地覆盖共享 `Page`。
2. **AppHeader/PageHeader 标题和描述必须有统一 source of truth**；业务例外用显式 prop 声明并在 `trada-ui-design-system.md` 的例外登记表中登记。
3. **涉及统一 UI（页头/AppShell/侧栏/移动菜单/Modal/状态/通知/权限/上传）的修改必须检查 manifest 中全部 `runtimeEnabled` 应用**；改共享组件时同步迁移所有调用方并补测试。
   - **导航刷新定位是平台硬约束**：顶层页面、业务 Tab、侧栏记录及改变主工作区语义的下钻必须使用可校验的 URL 状态，刷新、保存后 reload 和权限 bootstrap 后保持原位置；无权限/失效位置回退到角色默认或首个可访问位置，并保留无关 query/hash。新 App 必须继承 scaffold 生成的导航状态与回归测试，禁止只把页面状态放在 React 内存。
   - 通用确认/编辑弹窗一律走 `@trada/ui/surfaces` `Modal`（业务专用抽屉如 Seal PDF 工作区、FormDesk 文档预览除外，不得误迁移）。加载/空/错误/成功/无权限走 `@trada/ui/states`（`LoadingState`/`EmptyState`/`ErrorState`/`SuccessState`/`PermissionGate`；前端显隐不替代后端鉴权）。
   - 瞬时 `info/loading/success/error` 通知一律走 `@trada/ui/toast`：manifest 中全部 `runtimeEnabled` 应用入口各挂载一个共享 `ToastProvider`，应用只保留自己的事件 adapter 和业务文案，不得自建队列、定时器、视口或通知 CSS，不得使用浏览器 `alert` 或系统 `Notification`。loading Toast 必须用同一 id 更新为终态或 dismiss；页面加载、字段校验、可重试错误和持久业务状态仍留在 `@trada/ui/states` / 表单 / 业务页面。完整调用边界见 `trada/docs/ui/trada-ui-design-system.md`。
   - **z-index 阶梯不可破坏**：`mobile-header(120) < modal(1000) < popover(2147483000) < session-gate(2147483600)`，token 唯一定义在 `@trada/ui/styles/foundation.css`；普通 `.modal-backdrop` 使用 `--trada-z-modal`，不可关闭的 `.session-expired-backdrop` 使用最高层 `--trada-z-session-gate`。护栏 `ui-unification-guards.test.mjs`。
   - **会话生命周期必须统一且 fail-closed**：所有 `runtimeEnabled` App 都必须接入 `@trada/ui/sessionGuard` 和不可关闭的 `SessionExpiredDialog`；任一已认证业务请求（含下载）返回 401、客户端连续闲置达到共享阈值、或其它标签页成功退出时，当前工作区必须立即进入硬门禁，不能继续点击或只保留陈旧 UI。退出动作必须先真实 `POST /trada/passauth/api/auth/logout`，失败时保留工作区并提供重试，成功且必要的模块本地退出完成后调用共享 `notifySessionRevoked()` 再跳转；禁止只导航到登录页。`/trada/` 应用切换器必须监听同一非敏感跨标签页撤销信号，并在每次 launcher 点击前重新校验 `/auth/me`，校验失败不得进入 App。覆盖清单由 manifest 驱动的 `app-entrypoints.test.mjs` 与静态切换器测试锁定。
   - **滚动条只能走共享定制视觉**：横向、纵向、双向和 `html/body` 根滚动统一由 `@trada/ui/styles/foundation.css` 的 `--trada-scrollbar-*` token 与全局规则接管。业务应用及其它共享样式不得声明 `scrollbar-width`、`scrollbar-color`、`::-webkit-scrollbar`，不得隐藏或复制滚动条视觉；只在业务布局处维护 `overflow*`、高度、overscroll 和 gutter。护栏 `scrollbar-theme.test.mjs`。
   - 文件、图片和附件上传一律走 `@trada/ui/form` `FileInput`；业务应用禁止直接渲染原生 `<input type="file">`。整框必须支持点击选择、聚焦后粘贴、拖拽和 Enter/Space；上传操作文案必须是完整短句，不换行、不使用省略号或 CSS ellipsis。护栏 `ui-unification-guards.test.mjs`。
   - 单选业务选项一律走 `@trada/ui/form` `SelectField`；表格单元格、工具条和无可见字段标签的紧凑场景走 `@trada/ui/choiceSelect` `ChoiceSelectControl`。业务应用禁止直接渲染原生 `<select>`，共享库不提供 native select 兼容组件，也不得通过导入别名绕过。业务顺序不能重排时显式设置 `sortOptions={false}`。护栏 `ui-unification-guards.test.mjs`。
4. **新增后端能力必须判断是否需要前端入口**；不需要的标注豁免原因（internal / system job / admin only / service-to-service / deprecated / future / feature flag / permission gated）。
5. 新增 **required field** 检查前端表单字段；新增 **workflow action** 检查 CTA 和成功/失败反馈；新增 **permission** 检查前端显隐/禁用/说明（后端独立鉴权）；新增 **error code** 检查用户友好提示；新增 **async job** 检查状态/进度/失败重试。
6. 判定某能力前端「缺失」前，必须 grep 到前端**实际实现**确认，避免大文件浅读把已有入口误判成缺失。

## 工程与数据安全硬约束

下列规则适用于所有应用，违反会直接造成数据损坏、越权或上线事故，改动前后必须遵守：

### 数据库迁移与 seed

- 迁移默认只做加列、加表、加索引、加约束。删除列/表、`delete`、`truncate`、重写历史数据的迁移属于例外，必须：只针对可重算的派生数据或已确认退役的字段；一次性、可重复执行安全（`if exists` / `on conflict`）；并在 PR 说明影响范围。严禁默认删除客户、产品、仓库、单据、库存、发运、计划、签章、用印、合同、归档等原始业务数据。
- seed 只能补齐“缺失的基础数据”，对已存在的数据必须 `on conflict ... do nothing` 或显式跳过。严禁在 seed 里覆盖用户维护的值。特别注意：Stoka 容器在每次启动都会重跑 `db:migrate` + `db:seed`（见 `backend/apps/stoka/Dockerfile`），所以任何 seed 写入对“已有数据”都必须是幂等且非破坏的。`parameters` 等运行时可调配置在 seed 里只能刷新 `label`/`category` 元数据，绝不能回写 `value_json`。
- 新增 seed/迁移要补回归测试，验证“再次运行不覆盖用户改动”和“缺失数据会被补齐”。

### 备份与恢复

- Stoka（Postgres）逻辑备份必须在单个 `repeatable read` 快照事务内读取所有表，保证跨表一致；恢复必须在事务内先建 pre-restore 备份、再覆盖，并要求确认文本。
- FormDesk / Seal / PassAuth（SQLite）在线备份必须使用 SQLite 在线备份接口（如 `.backup` / `db.backup()`），不得在运行期直接复制主 `.sqlite` 文件——WAL 模式下裸复制会得到不一致或损坏的副本。备份要校验（大小/checksum）并可恢复。

### 后端校验、权限与事务

- 所有财务、成本、报价、利润、提成、业绩、库存、计划、月结/锁账相关写入必须在后端强制校验（金额/数量/日期/枚举/ID/非空/非负/上限），并在涉及多表或多步时使用事务，失败回滚不留半写入。
- 一旦引入月结/锁账（lock）机制，锁定期间的历史数据写入必须在后端拒绝，不能只靠前端隐藏入口。
- RBAC 必须在服务端强制，读写权限分离；前端隐藏按钮不等于受保护，对应 API 必须独立鉴权和越权（IDOR）校验。

### 敏感字段与审计

- 成本、价格、利润、提成、密码、token、密钥不得出现在普通 API 响应、写入响应、导出文件或审计日志明文中。审计日志记录“谁、何时、做了什么、对象 ID”，不记录敏感值本身。
- 失败登录要可审计、可限流；不要在错误信息里暴露账号是否存在等过多细节。

### 前端与令牌

- 会话令牌只走 httpOnly cookie，不得持久化到 `localStorage` / `sessionStorage`。前端缓存（主题、视图、bootstrap 缓存等）不得写入令牌或越权业务数据，并要按用户隔离（如带 userId/etag）。
- 前端不得“假成功”：API 报错必须如实反馈，不得吞掉错误后展示成功。
- 动态公式/表达式不得用 `eval` / `new Function` 执行任意 JS；富文本/HTML 注入点（`dangerouslySetInnerHTML`、`innerHTML`）要严格规避或转义。

### 生产配置与部署

- 生产/预发必须拒绝默认、占位、弱密钥（session secret、internal token、bridge secret、初始管理员密码等）。各应用的 `env`/`runtimeConfig` 已有生产守卫，新增密钥要补同样的守卫。
- 生产会话 cookie 必须 `Secure`（TLS 边缘 + `trust proxy`）；新应用接入反代时同步确认。
- 安全响应头（`X-Content-Type-Options`、`X-Frame-Options`、`Referrer-Policy`、HSTS）在 Nginx 边缘统一下发；注意 Nginx `add_header` 不跨层合并，凡是自带 `add_header` 的 location 需自行重复安全头（见 `docs/ops/nginx-trada-dual-app.conf` 与其测试）。
- 升级 Docker / Node / 依赖后必须同步验证构建与运行（`build` + `test` + 容器 `compose config`/启动）。

### 验证与回归

- 验证范围必须依据实际变更和依赖关系确定。单 App 内部改动默认只验证目标 App；共享包、认证、根依赖、架构、部署或未知范围改动自动扩大验证。高风险的 App 内部改动应加强该 App 的专项回归，不因风险高而无条件运行无关 App 的业务测试。标准入口和范围矩阵见 `trada/docs/development.md`。
- 当前范围工具的 App/工具归属只是 `candidateScope`；实际执行看 `scope`。缺经审查运行时闭包的非文档变化自动 full，不能因已知 npm/import 消费者或已观察测试清单缩小。显式 `verify:app` 仅为聚焦诊断，不授予 affected/发布覆盖证明。不得把这些保守回退算成提速。
- 同一轮工作先用 `verify:affected -- --dry-run` 确认范围。已通过的检查记录命令、对应版本/工作区状态和环境；仅在相关输入变化、失败或出现具体未覆盖风险时重跑。提交和发布阶段复用仍适用的验证证据，部署过程另行完成真实环境检查。
- Critical / High / Medium 级别的修复必须带可重复的回归测试，证明问题被锁定。

## 安全和私密信息

禁止提交：

- 明文密码、token、private key、证书和生产数据库连接串
- 真实生产 `.env`、服务器登录信息、SSH 密钥和会话日志
- SQLite/Postgres 数据文件、备份文件、导出的敏感业务资料
- `.private/`、`.codex-local/`、`.playwright-cli/`、`tmp/`、`output/`、`outputs/` 里的内容
- 本地日志、上传文件、备份目录和浏览器验证产物

`.env.example` 可以作为模板提交。仓库中如果出现 `.env.production`，提交前必须逐项确认它只包含占位符或非敏感模板值。

服务器访问细节只放在仓库外共享服务器信息目录：

```text
/Users/junyu/DevProjects/SC Server Info/tencent cloud 1/server-access.md
```

不要复制到 README、应用目录或提交记录中。

## 本地可验收交付

每次改动完成并通过相应自动化验证后，必须把受影响范围运行起来并完成关键流程验收；测试、lint、build 通过不能替代这一步。验收完成后默认清理本次临时服务；只有用户明确需要继续预览时才保留运行。

- 启动前检查现有进程、端口归属、配置和健康状态，优先复用适用的本地服务，不因新 Session 重复启动。新建服务须记录任务归属、PID、工作目录、端口及停止方式；复用不转移服务归属。
- 按实际影响范围启动前端和后端：单 App 使用根目录对应的 `npm run dev:<app-key>`；共享 UI、认证、共享 package 或跨 App 改动要覆盖全部受影响 App，可分批启动、验收和清理，避免全部长期并行驻留。启动后检查进程未退出、健康接口可访问，并实际走通本次改动涉及的关键页面或 API。
- 只修改发布、验证或回滚工具时，本地验收以真实 CLI 计划、隔离 fixture、故障退出、proof 与回滚路径为准；未改业务时不强制启动全部业务 App，也不准备业务示例数据。
- 为本次验收准备足以覆盖主要路径、关键状态与权限差异的示例数据。示例数据必须可识别、可重复执行且幂等，重复准备不得产生无界重复记录，也不得覆盖用户维护的数据。
- 示例数据只允许写入明确的本地开发环境。优先使用专用的 development/临时数据库与存储；禁止连接生产、预发、共享服务器或复用不明确归属的本地业务数据库。若无法确认数据源为可安全写入的本地开发环境，先停止写入并向用户确认。
- 本地验收数据与产品基础 seed 分离：不得为了方便演示而修改生产启动 seed、迁移或默认业务数据。新增 fixture/demo-data 脚本时必须带环境守卫，在非 development/test 环境拒绝运行，并提供清理或重置方式；脚本本身不得包含真实密码、token、客户资料或其它敏感信息。
- 修复和验收完成后，默认停止本次创建且已无任务依赖的临时服务、watcher 及测试子进程，核对进程退出和端口释放；只清理已核实归属的资源，不停止用户原有服务、仍被其他任务使用的服务或正在运行的修复、构建和测试，不删除业务数据。用户明确要求保留预览时，列出保留的服务、用途及停止方式。
- 最终回复必须说明服务已停止或仍在运行、实际检查过的流程、重新启动命令及启动后的访问地址、示例账号（如需要）、示例数据标识或操作入口、数据准备命令和清理方式。已停止的地址不得描述为当前可访问；无法安全清理的残留须说明原因。
- 如果依赖、凭据、端口、数据库或运行环境导致服务/示例数据无法准备，不得把任务表述为已完整完成；应报告具体阻塞、已完成的自动化验证和用户仍无法本地验收的部分。

纯文档或没有任何可运行入口的变更，应在最终回复中明确标注“无受影响本地服务”，不得虚构启动或示例数据证据。

## 完成前检查

根据改动范围运行最小但有效的验证：

- 文档改动：检查链接、命令和路径是否真实存在。
- 单应用改动：运行 `npm run verify:app -- <app-key>`，或运行该应用的聚焦测试及必要 lint/build。
- 跨应用/共享改动：运行根目录 `npm run test`、`npm run lint`、`npm run build` 中相关命令。
- 认证或账号中心改动：额外检查共享 auth 没有持久化 FormDesk/Stoka 业务字段。
- 重要前端流程改动：用浏览器或 Playwright 验证登录、切换模块、普通用户权限和退出流程。
- 所有存在可运行入口的改动：按「本地可验收交付」复用或启动受影响服务、准备安全的本地示例数据、完成关键流程检查，并核对临时资源已清理或有明确的保留理由。

如果验证命令因为环境或依赖问题无法运行，最终回复要说明具体原因和未覆盖风险。

### 列表与事件队列优化验证

- Richer 列表优化必须保留历史条款、成本顺序、冻结资料和服务端可见范围；用确定的行处理预算验证复杂度，不能只依赖机器相关的耗时断言。
- 异步刷新须覆盖旧成功/旧失败、卸载、401 和重试；取消读取不能取消业务写入。Folio 事件重试须保留事件幂等及同记录顺序，失败队首不得阻塞其他记录；恢复与发布要求见 `docs/ops/folio-change-event-recovery.md`。
