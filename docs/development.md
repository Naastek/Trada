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

1. **Grounding**：按 `AGENTS.md` 和当前任务约定核对工作区与已有服务，复用没有冲突的主工作区，读取相关领域文档和当前实现；用 `git status --short` 核对并保留用户已有改动。
2. **Scope**：明确目标应用、共享层、数据边界、权限边界以及是否需要前端入口。不要因文件相似就上移共享模块。
3. **Implement**：保持改动小而聚焦；复用现有目录、命名、错误处理和测试方式。共享 UI 按实际消费者选择检查，不增加独立审批。
4. **Verify**：按 `AGENTS.md` 的风险分级验证。环境限制与产品回归要分开记录。
5. **Run locally**：需要时按 `AGENTS.md` 的「本地可验收交付」在本地走通关键流程。
6. **Deliver**：报告已运行和未运行的验证、访问方式和未覆盖风险；按 `AGENTS.md` 的「Git / 提交约定」继续到用户指定且已授权的交付终点。

## 变更范围与最小验证

| 变更范围 | 最小验证 |
|---|---|
| 纯文档 | 链接/路径检查、`git diff --check` |
| 单应用 | 目标应用聚焦测试 + `lint` 或 `build`，按风险补齐另一项 |
| `@trada/ui` 或跨应用 UI | 实际消费者的 test/lint/build |
| 跨应用/共享 package/架构 | 按依赖关系运行受影响的 test/lint/build |
| 数据迁移、seed、财务、库存、权限、认证 | 对应回归测试 + 服务端校验/事务/越权检查；严格遵守 `AGENTS.md` 的数据安全硬约束 |
| 部署或生产配置 | 对应 ops 测试、备份/回滚准备、部署后独立健康与受保护路由验证 |

命令通过只证明已覆盖的契约，不替代必要的登录态、权限、窄屏、焦点或真实业务流程验收。

验证半径跟随依赖和风险，而不是跟随仓库规模。单 App 的高风险改动应加强该 App 内部的迁移、事务、权限和回归验证，不因风险高而自动运行无关 App 的业务测试。低成本的全局静态门禁（例如目录边界与敏感文件检查）可以保留；扫描全仓不等于测试或构建全部 App。

本机多 Session 工作时，启动大范围测试或构建前先检查已有验证进程及 CPU、内存负载。已有重负载任务时，默认等待或先做独立的轻量检查，不叠加大套测试；通过协调、串行或分批执行完成必要验证，不降低验证范围，也不擅自终止其他任务。证据仅在对应输入未变且范围一致时复用。

本地验证入口：

```bash
npm run verify                         # 检查工作区相对 HEAD 的改动
npm run verify -- --full                # 显式全库检查，仅在确有需要时运行
npm run verify:release -- --base HEAD~1 # 发布前：同一受影响检查入口
npm run verify:affected -- --base HEAD~1 # 对基线以来的变更做增量验证
node trada/tooling/scripts/verify.mjs --base HEAD~1 --json # 查看计划
```

增量验证按工作区及声明的传递依赖选择 lint、test 和 App 构建，只构建所需的共享依赖。lockfile 变化沿依赖解析关系选择消费者。工具修改只运行同名测试；未能归属的路径在计划的 `unmapped` 中明示，由开发者选择对应检查，不自动回退全库。纯文档不执行测试。共享包、依赖和未知路径本身不构成额外审批理由。CI 复用同一入口，取消重复完整 lane；完整验证和 ops 集成测试仍可显式运行，用于确实涉及这些行为的改动。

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

新增或更新依赖使用真实 `npm ci` 和受影响验证，不重复运行 dry-run 安装。涉及 Linux 原生依赖时在目标 Linux/Node 环境验证安装；macOS 通过不能证明 Linux 可安装。CI 安装一次，不自动重写 lock，也不使用 `--force` 或省略可选依赖来绕过失败。

## 版本追溯

构建保留版本号、完整 Git 提交号、提交时间和工作区指纹，不再生成应用更新说明或界面版本记录。提交不需要特殊说明字段，也没有说明校验钩子。

`trada/foundation/shared/releaseVersionPolicy.json` 保存已确定的版本身份基线。从该基线起，实际涉及 App 路径的主线提交自动递增 patch；共享运行路径影响对应消费者。未提交改动只标记“开发”，不产生正式版本。该计数用于代码身份追溯，不证明已部署；部署范围独立按真实源码变化计算。

侧栏显示版本号，悬停可核对完整提交和时间。正式构建的 `release-metadata.json` 保留当前构建和 App 身份；无 Git 构建仍校验 `.trada-release.json` 的完整性和目标提交，拒绝错误或脏工作区归档。

## 提交、CI 与生产发布

授权、前置阶段及继续条件统一见 [AGENTS](../AGENTS.md#git--提交约定)。发布前先跑 `npm run deploy:status` 和 `npm run deploy:plan`；操作卡、常见错误和模式决策见 [发布 Quickstart](runbooks/release-quickstart.md)，实际发布入口、工具前置、空间、版本证明和故障恢复见 [按范围发布](runbooks/scoped-release.md)。本地检查可按前述输入一致性条件复用，CI 成功不能替代生产备份、迁移门禁、线上版本与业务验收。

CI 对 PR、main 和手动事件运行受影响检查。

### CI

单个 job 安装依赖并复用受影响检查计划。工作流不执行生产部署。只有在 GitHub 配置 `verify` 为 required check 后才构成合并门禁。

## Definition of Done

- 行为、接口、权限、数据和 UI 边界与现有架构一致。
- 数据、金额、权限、认证类修复有回归测试。
- 新增后端能力需要用户操作时，提供对应前端入口。
- 没有提交密钥、生产环境、数据库、备份、上传文件或本地会话产物。
- 文档描述当前事实；计划和历史结论有明确状态，不与当前规范并列冒充 source of truth。
- 需要本地验收的改动已按 `AGENTS.md` 走通关键流程；无法完成时明确标记为阻塞。
- 最终交付列出已运行和未运行的验证；未获授权时不 push、不部署。

## 快速入口

- UI 规范与例外：[Trada UI 设计系统](../docs/ui/trada-ui-design-system.md)
- UI 文档地图：[UI 文档索引](ui/README.md)
- 架构边界：[Dependency Boundaries](architecture/dependency-boundaries.md)
- 认证边界：[Auth Boundaries](architecture/auth-boundaries.md)
- Stoka 规则：[Stoka Rules](domain/stoka-rules.md)
- Richer 规则：[Richer Rules](domain/richer-rules.md)
- PR Review：[PR Review Checklist](checklists/PR_REVIEW_CHECKLIST.md)
- 回归：[Regression Checklist](checklists/REGRESSION_CHECKLIST.md)
