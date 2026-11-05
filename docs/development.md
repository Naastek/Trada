# Trada 开发规范

本文是开发者与 coding agent 共用的日常工作入口。它只定义工作流和完成标准，不复制领域规则、UI 细节或生产 runbook。

## 规范层级

发生表述冲突时，按以下顺序判断：

1. `AGENTS.md`：仓库硬约束、数据安全、权限边界、执行环境与交付终点；当前用户明确约定优先。
2. 目标应用 README 与领域文档：应用行为和领域不变量。
3. `docs/ui/trada-ui-design-system.md`：所有当前和未来 Trada 前端的 UI 唯一规范。
4. `trada/design-system/README.md`：`@trada/ui` 的包边界、公开入口和维护方式。
5. `docs/checklists/`：Review 与回归执行清单，不定义新规则。

计划、审计和执行报告不进仓库；需要追溯时看 git 历史。

## 标准工作流

1. **Grounding**：按 `AGENTS.md` 和当前任务约定核对工作区与已有服务，复用没有冲突的主工作区，再读取根 README、目标应用 README/package.json、相关领域文档、测试和当前实现；用 `git status --short` 核对并保留用户已有改动。
2. **Scope**：明确目标应用、共享层、数据边界、权限边界以及是否需要前端入口。不要因文件相似就上移共享模块。
3. **Implement**：保持改动小而聚焦；复用现有目录、命名、错误处理和测试方式。共享 UI 变更先确认授权，并检查全部 runtime-enabled 前端。
4. **Verify**：先跑聚焦测试，再按影响范围跑 lint、build、架构与边界门禁。环境限制与产品回归要分开记录。
5. **Run locally**：按 `AGENTS.md` 的「本地可验收交付」启动受影响服务，在安全隔离的本地开发数据源中准备幂等示例数据，并实际检查本次改动的关键流程。
6. **Deliver**：按 `AGENTS.md` 的「本地可验收交付」完成临时服务清理或明确保留，报告服务状态、复现命令及启动后的访问地址、示例数据/账号、准备与清理方式、验证证据和未覆盖风险。按 `AGENTS.md` 的「Git / 提交约定」继续到用户指定且已授权的交付终点，逐阶段记录完成或阻塞。

## 变更范围与最小验证

| 变更范围 | 最小验证 |
|---|---|
| 纯文档 | 链接/路径检查、`git diff --check`；规范类文档再跑相关治理测试 |
| 单应用 | 目标应用聚焦测试 + `lint` 或 `build`，按风险补齐另一项 |
| `@trada/ui` 或跨应用 UI | `npm run test:web`、`npm run lint:web`、`npm run build:web:apps`、`npm run check:architecture` |
| 跨应用/共享 package/架构 | `npm run check:architecture`（内部已含边界判定），再运行受影响的 test/lint/build |
| 数据迁移、seed、财务、库存、权限、认证 | 对应回归测试 + 服务端校验/事务/越权检查；严格遵守 `AGENTS.md` 的数据安全硬约束 |
| 部署或生产配置 | 对应 ops 测试、备份/回滚准备、部署后独立健康与受保护路由验证 |

命令通过只证明已覆盖的契约，不替代必要的登录态、权限、窄屏、焦点或真实业务流程验收。

验证半径跟随依赖和风险，而不是跟随仓库规模。单 App 的高风险改动应加强该 App 内部的迁移、事务、权限和回归验证，不因风险高而自动运行无关 App 的业务测试。低成本的全局静态门禁（例如目录边界与敏感文件检查）可以保留；扫描全仓不等于测试或构建全部 App。

本机多 Session 工作时，启动大范围测试或构建前先检查已有验证进程及 CPU、内存负载。已有重负载任务时，默认等待或先做独立的轻量检查，不叠加大套测试；通过协调、串行或分批执行完成必要验证，不降低验证范围，也不擅自终止其他任务。证据仅在对应输入未变且范围一致时复用。

本地验证入口：

```bash
npm run verify                         # 日常完整验证，等同 npm test
npm run verify:release                 # 发布前：日常验证 + ops 集成套件
npm run verify:affected -- --base HEAD~1 # 对基线以来的变更做增量验证
node trada/tooling/scripts/verify.mjs --base HEAD~1 --json # 查看计划
```

增量验证按工作区选择 lint、test 和 App 构建；基础设施、工具链、根配置和未知路径回退完整验证。纯文档或测试变更输出 docs-only。增量检查是本地便利工具，不能保证覆盖所有跨 App 契约；按风险补充检查。`test:ops` 只保留分钟级的 ops 契约测试；启动器与部署控制器的集成套件（含 SIGKILL 恢复场景）在 `test:ops:integration`，由 `verify:release` 和 CI 的 ops lane 执行。CI 对所有事件运行完整 shared、web、api、ops 四条并行 lane，由 verify 汇总结果。

Stoka 后端的内存数据库 fixture 会在当前测试 worker 内复用已完成真实迁移和 seed 的初始数据快照，以避免每个用例重复计算相同示例账号的密码哈希。每次借用先恢复基线，同时借用的数据库相互独立；关闭后的 pool、client 和快照句柄不能再访问下一次借用的数据。未 seed 的数据库、模拟时钟用例及发生 DDL/非普通数据语句的数据库不复用。生产迁移、seed、密码算法和真实 PostgreSQL 回归保持原路径；这只是测试准备数据的复用，不保存或跳过测试结果。隔离、密码校验、schema 与 seed 回归入口：

```bash
npm --workspace ./backend/apps/stoka run test:run -- tests/fixtures/testDb.test.ts tests/integration/schema.test.ts tests/integration/seed.test.ts
```

备份测试除数据库隔离外，还必须显式注入任务专属的系统临时目录。关闭测试 HTTP 服务后再清理该目录；不得让内存数据库测试落到 App 默认 `backups/`。Stoka 当前 helper 与回归入口见 [后端 README](../backend/apps/stoka/README.md)。既有历史测试备份的删除需要单独核实所有权，不由新 fixture 顺带清理。

脚手架恢复回归仅对拥有不同临时仓库的两组故障矩阵启用有限并行：可用 CPU 和内存满足条件时最多两个，否则串行。每个故障点仍执行原有恢复与真实构建检查；首个失败停止新增任务并等待已启动任务清理，测试取消会终止整个子进程组。测试 worker 收到 SIGTERM/SIGINT 时等待所有已登记子进程组停止后才以原信号退出；回归通过真实 Node 测试 CLI 检查两个进程组及忽略 TERM 的后代。SIGKILL 无法由进程自行处理。部署与备份操作不使用这一测试调度方式。

App baseline 目录回归仍逐一删除每个页面、证据、URL 证明和状态并检查原有命名规则。这个删除矩阵只调用其实际断言的 baseline 校验；真实目录正例和其余负例继续执行完整 v2 + baseline 校验，避免为同一矩阵反复执行无关的 v2 源码扫描。

Stoka API 使用显式 `forks` 和 `isolate: true`，内存数据库回归最多两个文件 worker，用例内保持串行；配置任一专用 PostgreSQL 验收变量时保留单 worker。需要串行复现时可运行 `npm --workspace ./backend/apps/stoka run test:run -- --fileParallelism=false`。测试服务器、备份目录和 pg-mem 基线保持 worker/fixture 私有，不能用关闭隔离来扩大复用。HTTP fixture 显式监听 `127.0.0.1` 的随机端口，重复关闭调用等待同一任务；即使部分关闭失败，也等待其余关闭尝试完成后再汇总错误。真实登录回归检查两个 fixture 的同 ID 账号、会话 cookie 与备份目录互相隔离。并行调度不代表 PostgreSQL、真实 Docker 或浏览器验收已通过；原有 opt-in/skip 边界仍逐项报告。

HTTP 路由测试应显式监听 `127.0.0.1` 并等待 listening，随后将 server 交给 Supertest。不要让 Supertest 对 Express 函数隐式 `listen(0)` 后再连接 IPv4：在部分系统上，IPv6 通配监听可与另一 IPv4 服务共用端口，请求会命中不同服务。Richer、Folio、Label、Calculator 和 Buttercheck 的原隐式监听测试统一使用 `trada/tooling/test-fixtures/http-server.mjs` 的逐文件登记器；已有显式 IPv4 server 保留原所有权。登记器等待启动完成，按 app 复用监听，并等待全部关闭尝试完成后再释放数据库、目录或全局替身；关闭失败保留所有权供清理重试，不能用请求重试掩盖传输问题。返回 Supertest Test 的 fluent helper 保持同步，先 await server 再构造请求链，避免 thenable 被提前执行。

仅修改验证工具或测试 fixture 时，验收对象是实际 CLI 计划、故障退出与隔离测试，不需要为未修改的业务 App 新建示例数据或启动服务。业务服务、数据库、上传目录与生产环境不属于这些测试的清理范围。

Expenses 的本地 SQLite/回环 HTTP 套件使用最多两个隔离 fork worker；临时目录、数据库、端口和 mock 状态均按文件/worker 隔离并清理。Stoka 模型测试切到 Node 的对照未获得显著收益，已恢复原 jsdom；URL/window 行为覆盖保留。

### 文件体量与依赖安装门禁

`npm run check:file-size` 检查 Git 跟踪及未忽略的新建 `frontend/`、`backend/`、`trada/tooling/scripts/`、`trada/design-system/` 源码、测试、样式和 SQL；不扫描生成的 JSON 快照。新文件最多 1000 个物理行，现有超限文件由 `trada/tooling/file-size-baseline.json` 登记，不能增长。缩小后必须同步降低基线，降至 1000 行以内或删除时移除条目；不得提高旧额度或为新巨文件补豁免。门禁已接入根 `test`、`verify` 和 CI；不进入无 Git 发布归档共用的 `build`/架构检查路径。规则和更新方法见[文件体量门禁](development/file-size-gate.md)。

新增或更新依赖必须在 Linux/Node.js `22.16.0` 环境先运行 `npm ci --dry-run --ignore-scripts`，再运行真实 `npm ci` 和所需验证。dry-run 只验证安装计划与 lock 一致性，不能替代原生依赖安装和构建；macOS 安装通过也不能证明 Linux 可安装。CI 在各 lane 执行真实安装，不自动重写 lock，也不使用 `--force` 或省略可选依赖来绕过失败。

## 版本追溯

界面版本由 `trada/tooling/scripts/release/resolve-release-metadata.mjs` 根据 Git 提交生成，10 个运行前端通过共享 Vite 插件注入同一份构建标识。无需逐个修改 `package.json`、版本常量或快照；npm 包版本不是界面发布版本。

- 从 `trada/foundation/shared/releaseVersionPolicy.json` 的固定基线开始，逐个处理主线提交。`appNotesMode: scoped` 生效后，文件和依赖只用于核对候选范围；只有为当前 App 写明功能、界面或具体使用问题变化的提交才升级该 App。其他 App 保留版本和最近修改提交。共享代码、根依赖、测试、工具或同批构建都不直接构成 App 升级理由；验证和部署范围仍按实际代码影响确定，不能按更新说明缩小。
- 独立模式按每个 App 自己的改动决定升级级别：默认 patch；`feat:` 命中本 App 代码时增加 minor；`feat(app):` 仅给对应 App 增加 minor，同次共享支持改动给其他 App 增加 patch，避免把其它 App 的修订号清零。`!` 或 `BREAKING CHANGE:` 的重大升级同样按 App 范围处理；App scope 明确表示该 App 的破坏性变更，同提交的共享修复仍为 patch；共享接口真正破坏兼容性时，使用 `feat(shared)!` 或显式 `Release-Bump: major` 覆盖所有消费者。明确的 `Release-Bump: minor` / `major` / `patch` 可统一指定本提交受影响 App 的等级。合并提交按各 App 实际引入的提交分别取最高等级，只计算一个主线事件；平台版本按本次各 App 的最高等级递增。
- 相同版本号不表示共用计数器：两款 App 若有相同的实际升级序列，允许同号。共享样式修复确实改变多个 App 的界面时，为每个受影响 App 分别写说明，再各自升级；不能把整段跨 App 的提交摘要复制到各自记录中。不得为使数字不同而添加无依据的编号。
- 各主线提交使用当时已提交的策略，独立模式只从采用该策略的新提交开始生效。既有发布编号不回退、不重算；`legacyHistoryPolicyCommit` 固定历史补号的分类依据，保留正式归档和已有提交的追溯结果。
- 同一提交重复构建得到同一编号；同一版本由完整提交号追溯。按 App 说明计版后，未提交工作区保留已提交版本并显示“开发”，记录工作区指纹；提交对应说明后才产生新编号。修改完成后重启开发服务或重新构建以刷新构建标识。
- 原版本列表的固定历史区间按主线顺序补号：基线之前的平台记录从 `0.0.1` 递增，各 App 按自身受影响记录从 `0.0.1` 独立递增，基线记录使用既有 `1.0.0`。保留原始日期、提交号、摘要与影响 App，不改变基线之后的已有版本。补号仅用于代码追溯，不表示历史部署成功；未来提交不会改变这些编号。
- 更新记录统一使用中文。新提交使用英文祈使句标题，在正文逐 App 写 `Release-Note-Zh: [app-key] 中文更新说明`，同 App 多行按顺序合并，key 使用 manifest 技术键（账号中心为 `passauth`）。只写全局中文摘要或中文标题不满足新规则；未知 App、与改动无关的 App，以及直接修改却遗漏说明的 App，均拒绝生成。App 内部整理使用 `Release-Internal: [app-key] 中文原因`，不生成该 App 新版本；混合提交也逐 App 说明未产生用户变化的部分。只有共享或工具调整、没有直接修改 App 时，可省略内部说明的 App 标记。合并提交继承本次引入提交的逐 App 说明；合并正文只覆盖同 App 的说明，不能抹去其他 App 的变化。
- 说明写用户能做什么、界面哪里变了、什么操作问题被修复；写进当前 App 的版本记录。比如“删除测算记录的按钮移至页头，与保存操作放在一起”，而不是“重构记录管理组件”；“修复附件上传后状态没有刷新的问题”，而不是“完善工作流与数据契约”。测试、迁移实现、备份脚本、模块边界和开发者验收过程留在工程记录，不进入用户更新说明，也不编造尚未交付的功能。说明必须以中文为主：排除应用名及常用技术缩写后，至少包含两个汉字，汉字数不得少于英文字母数。
- 历史版本号不回退、不重算。最近版本的说明按对应 App 的实际差异人工核对，纯内部调整在该 App 的用户记录中隐藏；较早历史维持原归档。原 Git 标题保留在归档的 `originalSubject` 中，浏览器只接收当前 App 的说明，不携带其他 App 的文案或开发标题。
- 点击桌面侧栏分隔线上方的版本号查看当前 App 记录；登录页及应用切换器显示平台版本。每个前端构建输出的 `release-metadata.json` 只包含当前构建和 App 标识，供独立核对；浏览器仅包含当前 App 最近 100 条记录并说明总数，完整历史留在发布归档和本地生成器输出中。
- 正式发布由已确认提交内的生成器读取该提交的 Git 记录，将 `.trada-release.json` 写入临时归档。服务器的无 Git 构建必须验证归档元数据；缺失、损坏或与确认提交不一致时拒绝构建，禁止静默退回 `1.0.0`。生成后的应用切换器位于 `frontend/apps/platform/dist-selector/`，源模板保持不变。

查看本地开发版本及历史（不提交、不部署）：

```bash
node trada/tooling/scripts/release/resolve-release-metadata.mjs --include-working-tree --json
```

逐 App 更新说明示例：

```text
fix: improve record actions and upload feedback

Release-Note-Zh: [calculator] 删除测算记录的按钮移至页头，与保存操作放在一起。
Release-Note-Zh: [expenses] 修复附件上传后状态没有刷新的问题。
```

本地构建 Stoka / Richer 容器时，从干净、已提交的检出运行隔离构建入口：

```bash
node trada/tooling/scripts/release/build-container-release.mjs --app stoka
# Richer 使用 --app richer；可用 --tag 指定镜像标签，--target build 只验证构建阶段。
```

该入口准备版本元数据后，从同一提交生成临时 Git 归档作为 Docker 上下文；后续工作区修改不会混入镜像，结束后清理临时目录。它不会提交或部署，默认镜像标签为 `trada-<app>:<短提交>`。有未提交修改时拒绝，并使此前生成的版本元数据失效。`prepare-container-release.mjs` 只负责元数据准备，不能保证后续可变工作区的源码一致性；不要绕过隔离入口直接从工作区执行 compose build。无元数据的 Docker 构建会拒绝执行。本地未提交修改的验收使用 `npm run dev:<app-key>`，界面明确显示开发状态。

版本引擎的真实 Git 回归由共享包测试执行；Vite 注入和切换器一致性测试由 `test:tooling` 执行。修改版本生成策略时必须同时验证单 App、共享依赖、合并、重复构建、开发状态和无 Git 发布归档。

## 提交、CI 与生产发布

授权、前置阶段及继续条件统一见 [AGENTS](../AGENTS.md#git--提交约定)。发布前先跑 `npm run deploy:status` 和 `npm run deploy:plan`；操作卡、常见错误和模式决策见 [发布 Quickstart](runbooks/release-quickstart.md)，实际发布入口、工具前置、空间、版本证明和故障恢复见 [按范围发布](runbooks/scoped-release.md)。本地检查可按前述输入一致性条件复用，CI 成功不能替代生产备份、迁移门禁、线上版本与业务验收。

CI 对 PR、main、手动和每日定时运行完整四条 lane。

### CI

四条 lane 各自安装依赖和构建共享包，覆盖架构、lint、测试和构建；汇总 job 要求全部成功。工作流不执行生产部署。只有在 GitHub 配置 `verify` 为 required check 后才构成合并门禁。

## Definition of Done

- 行为、接口、权限、数据和 UI 边界与现有架构一致。
- Medium 及以上修复有可重复回归测试；新增行为有对应测试或明确验证证据。
- 新增后端能力已判断 required field、workflow action、permission、error code、async job 是否需要前端入口；无需入口时记录明确豁免原因。
- 没有提交密钥、生产环境、数据库、备份、上传文件或本地会话产物。
- 文档描述当前事实；计划和历史结论有明确状态，不与当前规范并列冒充 source of truth。
- 存在可运行入口时，受影响的本地服务已运行，安全的示例数据已准备，关键流程已实际检查，并已按 `AGENTS.md` 完成临时资源清理或明确保留，提供复现方式与服务状态；无法完成验收时明确标记为阻塞而不是完整交付。
- 最终交付列出已运行和未运行的验证；未获授权时不 commit、不 push、不部署。

## 快速入口

- UI 规范与例外：[Trada UI 设计系统](../docs/ui/trada-ui-design-system.md)
- UI 文档地图：[UI 文档索引](ui/README.md)
- 架构边界：[Dependency Boundaries](architecture/dependency-boundaries.md)
- 认证边界：[Auth Boundaries](architecture/auth-boundaries.md)
- Stoka 规则：[Stoka Rules](domain/stoka-rules.md)
- Richer 规则：[Richer Rules](domain/richer-rules.md)
- PR Review：[PR Review Checklist](checklists/PR_REVIEW_CHECKLIST.md)
- 回归：[Regression Checklist](checklists/REGRESSION_CHECKLIST.md)
