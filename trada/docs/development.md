# Trada 开发规范

本文是开发者与 coding agent 共用的日常工作入口。它只定义工作流和完成标准，不复制领域规则、UI 细节或生产 runbook。

## 规范层级

发生表述冲突时，按以下顺序判断：

1. `AGENTS.md`：仓库硬约束、数据安全、权限边界、执行环境与交付终点；当前用户明确约定优先。
2. 目标应用 README 与领域文档：应用行为和领域不变量。
3. `trada/docs/ui/trada-ui-design-system.md`：所有当前和未来 Trada 前端的 UI 唯一规范。
4. `trada/design-system/README.md`：`@trada/ui` 的包边界、公开入口和维护方式。
5. `trada/docs/checklists/`：Review 与回归执行清单，不定义新规则；旧 `docs/checklists/` 保留兼容入口。

审计报告、实施计划、执行台账和 release handoff 只记录历史证据，不能覆盖上述当前规范。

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
| `@trada/ui` 或跨应用 UI | `npm run test:web`、`npm run lint:web`、`npm run build:web`、`npm run verify:architecture` |
| 跨应用/共享 package/架构 | `npm run verify:architecture`、`npm run check:boundaries`，再运行受影响的 test/lint/build |
| 数据迁移、seed、财务、库存、权限、认证 | 对应回归测试 + 服务端校验/事务/越权检查；严格遵守 `AGENTS.md` 的数据安全硬约束 |
| 部署或生产配置 | 对应 ops 测试、备份/回滚准备、部署后独立健康与受保护路由验证 |

命令通过只证明已覆盖的契约，不替代必要的登录态、权限、窄屏、焦点或真实业务流程验收。

验证半径跟随依赖和风险，而不是跟随仓库规模。单 App 的高风险改动应加强该 App 内部的迁移、事务、权限和回归验证，不因风险高而自动运行无关 App 的业务测试。低成本的全局静态门禁（例如目录边界与敏感文件检查）可以保留；扫描全仓不等于测试或构建全部 App。

本机多 Session 工作时，启动大范围测试或构建前先检查已有验证进程及 CPU、内存负载。已有重负载任务时，默认等待或先做独立的轻量检查，不叠加大套测试；通过协调、串行或分批执行完成必要验证，不降低验证范围，也不擅自终止其他任务。证据仅在对应输入未变且范围一致时复用。

使用标准入口避免误跑根级全仓命令：

```bash
npm run verify:app -- richer        # 明确验证单个 App 的前后端
npm run verify:affected             # 根据当前 Git diff 自动选择最小安全范围
npm run verify:affected -- --dry-run # 只查看判定结果和计划命令
node trada/tooling/scripts/verify-affected.mjs --json # 输出实际范围、基线和命令，不执行验证
node trada/tooling/scripts/verify-affected.mjs --json --explain # 额外计算候选归属和依赖诊断
npm run verify:full                 # 显式运行完整 test + lint + build
npm run deploy:production -- --confirm-production-head "$(git rev-parse HEAD)" # 仅明确授权的生产发布
```

**当前正式验证范围**：`verify:affected` 使用 manifest 工作区、已登记包消费者和具名 HTTP 边界，正式执行 `docs / apps / frontend / checks / full` 计划。普通 App 前端仅验证本 App 前端，业务后端保留本 App 双端；FormDesk domain、document-text、飞书身份/ingress 和工作区外前端集成按实际消费者扩大。稳定的认证消费不会递归选中所有 App。共享认证、全局基础代码、选择器自身和未知输入仍 full；迁移路径另列真实数据库、备份恢复验收义务，不把 unit 通过当作完成迁移验收。

局部计划仅准备声明的必要包，保留文件体量、静态架构/manifest/发布覆盖及必要文案门禁。完整执行所选工作区套件，缺少必需脚本失败；符号链接和未登记运行根不会借工作区前缀放行。`--json` 输出实际计划，`--explain` 追加范围解释；多个任务共享工作区时仍覆盖全部变化。显式 `verify:app` 仅作双端开发检查点，不替代 affected 或发布证明。具体规则见 [范围验证](development/verification-scope.md)。

验证入口必须能在只有 `npm ci` 结果的干净检出中独立运行，不能依赖工作区残留的 `dist`。因此局部 `verify:affected` 计划会先准备所选 workspace 的声明依赖，全量验证中的 `test:packages` 也会先构建共享 package，再进入任何会加载其 package exports 的测试；`test:delete-auth` 会先构建 Platform 后端，再运行依赖其迁移产物的运维回归；`test:ops:core` 会先统一构建共享包，再分别以 `build:workspace` 编译 Seal 与 Platform，公开的 `test:delete-auth` 仍独立准备依赖；不依赖残留 dist 或跨运行缓存。生产资源重压缩检查仍只加载已编译 JavaScript。Expenses API 集成测试统一通过自己的 test server registry 显式监听 `127.0.0.1`，并在 fixture 清理前等待关闭，不能依赖 Supertest `listen(0)` 的默认地址族；否则并发进程可能在 IPv4/IPv6 上复用同一端口，使请求命中错误服务。

App 的 `build` 是可独立调用的完整接口，会先构建自身依赖的共享 package；根级 `build:web`、`build:api` 和 `build:workspaces` 会统一准备共享 package，再通过各 App 的 `build:workspace` 只编译当前 workspace，避免在一次聚合构建中重复编译相同依赖。`build:workspace` 有“共享依赖已经构建”的前置条件，只供根级聚合任务和受控构建工具调用，日常单 App 构建仍使用 `npm run build`。

`verify:affected` 按所选工作区拓扑准备依赖，contracts/shared 联合生成只执行一次。FormDesk 和 document-text 提供内部 prepared 测试/检查入口；公开入口仍独立准备。根 `build` 只做必要共享准备、`check:architecture` 静态架构和业务构建；`verify:architecture` 保留包/工具测试的完整语义。`verify:full` 保留完整 lint/test/build/ops 清单；共享准备一次，最后的 ops:compiled 复用本轮已完成的 Seal/PassAuth 编译。CI 四个完整 lane 保留独立安装和原检查顺序，内部调用 prepared 入口。

每次范围验证输出各命令及总耗时，失败时报告失败命令与已完成比例。先依据实际耗时定位瓶颈；当前没有跨会话任务结果缓存，也不会根据一次历史成功自动跳过测试。已在同轮完成且输入未变的验证，不因进入 commit 或部署阶段而人工重复。提交之后使用 `--base` 指向本次实际变更基线；默认 `HEAD` 比较的是未提交改动，干净工作区的空 diff 不能证明新提交已验证。

验证提效第一阶段另提供显式 `verify:shadow`：风险和候选命令只观察，实际执行保持原样 `verify:full`。本阶段尚未接入 CI、真实测试 ID 比较或缩小检查范围。报告将内部 npm 阶段计时和未执行/未观测状态分开记录，保留认证、迁移、共享及未知依赖的全量回退；用法与限制见 [影子验证](development/verification-shadow.md)。

Stoka 后端的内存数据库 fixture 会在当前测试 worker 内复用已完成真实迁移和 seed 的初始数据快照，以避免每个用例重复计算相同示例账号的密码哈希。每次借用先恢复基线，同时借用的数据库相互独立；关闭后的 pool、client 和快照句柄不能再访问下一次借用的数据。未 seed 的数据库、模拟时钟用例及发生 DDL/非普通数据语句的数据库不复用。生产迁移、seed、密码算法和真实 PostgreSQL 回归保持原路径；这只是测试准备数据的复用，不保存或跳过测试结果。隔离、密码校验、schema 与 seed 回归入口：

```bash
npm --workspace ./backend/apps/stoka run test:run -- tests/fixtures/testDb.test.ts tests/integration/schema.test.ts tests/integration/seed.test.ts
```

备份测试除数据库隔离外，还必须显式注入任务专属的系统临时目录。关闭测试 HTTP 服务后再清理该目录；不得让内存数据库测试落到 App 默认 `backups/`。Stoka 当前 helper 与回归入口见 [后端 README](../../backend/apps/stoka/README.md)。既有历史测试备份的删除需要单独核实所有权，不由新 fixture 顺带清理。

脚手架恢复回归仅对拥有不同临时仓库的两组故障矩阵启用有限并行：可用 CPU 和内存满足条件时最多两个，否则串行。每个故障点仍执行原有恢复与真实构建检查；首个失败停止新增任务并等待已启动任务清理，测试取消会终止整个子进程组。测试 worker 收到 SIGTERM/SIGINT 时等待所有已登记子进程组停止后才以原信号退出；回归通过真实 Node 测试 CLI 检查两个进程组及忽略 TERM 的后代。SIGKILL 无法由进程自行处理。部署与备份操作不使用这一测试调度方式。

App baseline 目录回归仍逐一删除每个页面、证据、URL 证明和状态并检查原有命名规则。这个删除矩阵只调用其实际断言的 baseline 校验；真实目录正例和其余负例继续执行完整 v2 + baseline 校验，避免为同一矩阵反复执行无关的 v2 源码扫描。

完整 `test:ops:core` 把原有六文件发布回归组和完整脚手架组放入同一次 Node 测试调用，文件级并发上限为 2，其余阶段顺序不变。每个文件仍在独立测试进程中执行，全部文件结束且通过后才继续；不按改动范围选择、缓存或省略场景。脚手架内部已有最多两个恢复任务，资源预算须计入它们。fixture 只链接已安装依赖与 `.bin`，`.vite`、`.vite-temp` 等可写缓存留在各自临时目录；生产控制器的等待、监护、备份和回滚没有改动。

Stoka API 使用显式 `forks` 和 `isolate: true`，内存数据库回归最多两个文件 worker，用例内保持串行；配置任一专用 PostgreSQL 验收变量时保留单 worker。需要串行复现时可运行 `npm --workspace ./backend/apps/stoka run test:run -- --fileParallelism=false`。测试服务器、备份目录和 pg-mem 基线保持 worker/fixture 私有，不能用关闭隔离来扩大复用。HTTP fixture 显式监听 `127.0.0.1` 的随机端口，重复关闭调用等待同一任务；即使部分关闭失败，也等待其余关闭尝试完成后再汇总错误。真实登录回归检查两个 fixture 的同 ID 账号、会话 cookie 与备份目录互相隔离。并行调度不代表 PostgreSQL、真实 Docker 或浏览器验收已通过；原有 opt-in/skip 边界仍逐项报告。

HTTP 路由测试应显式监听 `127.0.0.1` 并等待 listening，随后将 server 交给 Supertest。不要让 Supertest 对 Express 函数隐式 `listen(0)` 后再连接 IPv4：在部分系统上，IPv6 通配监听可与另一 IPv4 服务共用端口，请求会命中不同服务。Richer、Folio、Label、Calculator 和 Buttercheck 的原隐式监听测试统一使用 `trada/tooling/test-fixtures/http-server.mjs` 的逐文件登记器；已有显式 IPv4 server 保留原所有权。登记器等待启动完成，按 app 复用监听，并等待全部关闭尝试完成后再释放数据库、目录或全局替身；关闭失败保留所有权供清理重试，不能用请求重试掩盖传输问题。返回 Supertest Test 的 fluent helper 保持同步，先 await server 再构造请求链，避免 thenable 被提前执行。

仅修改验证工具或测试 fixture 时，验收对象是实际 CLI 计划、故障退出与隔离测试，不需要为未修改的业务 App 新建示例数据或启动服务。业务服务、数据库、上传目录与生产环境不属于这些测试的清理范围。

Expenses 的本地 SQLite/回环 HTTP 套件使用最多两个隔离 fork worker；临时目录、数据库、端口和 mock 状态均按文件/worker 隔离并清理。Stoka 模型测试切到 Node 的对照未获得显著收益，已恢复原 jsdom；URL/window 行为覆盖保留。

### 显式本轮验证报告

```bash
npm run verify:affected -- --base <full-base-SHA> --report .codex-local/verification/run-1.json
npm run verify:affected -- --base <full-base-SHA> --reuse-report .codex-local/verification/run-1.json --report .codex-local/verification/run-2.json
```

报告路径须为仓库外目录或 `.codex-local` 中新的任务文件，不能覆盖既有报告。默认不启用复用。只有明确成功报告中的纯静态/lint 和 FormDesk domain 纯测试命中精确命令、源码、生成依赖、安装摘要、Node/npm/OS/架构及环境摘要时才能复用。构建、后端业务/外部数据库、ops、迁移、备份、生产状态和健康检查仍实际执行；失败/取消报告不能复用。源文件在执行中变化会停止当前证明。报告不是生产发布覆盖证明；`--app` 仍只是聚焦诊断。

### 文件体量与依赖安装门禁

`npm run check:file-size` 检查 Git 跟踪及未忽略的新建 `frontend/`、`backend/` 源码、测试、样式和 SQL；不扫描生成的 JSON 快照。新文件最多 1000 个物理行，现有超限文件由 `trada/tooling/file-size-baseline.json` 登记，不能增长。缩小后必须同步降低基线，降至 1000 行以内或删除时移除条目；不得提高旧额度或为新巨文件补豁免。门禁已接入根 `test`、`verify:full` 和 CI；不进入无 Git 发布归档共用的 `build`/架构检查路径。规则和更新方法见[文件体量门禁](development/file-size-gate.md)。

新增或更新依赖必须在 Linux/Node.js `22.16.0` 环境先运行 `npm ci --dry-run --ignore-scripts`，再运行真实 `npm ci` 和所需验证。dry-run 只验证安装计划与 lock 一致性，不能替代原生依赖安装和构建；macOS 安装通过也不能证明 Linux 可安装。CI 在 PR 和 main push 两条路径都执行这两步，不自动重写 lock，也不使用 `--force` 或省略可选依赖来绕过失败。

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

授权、前置阶段及继续条件统一见 [AGENTS](../../AGENTS.md#git--提交约定)。发布前先跑 `npm run deploy:status` 和 `npm run deploy:plan`；操作卡、常见错误和模式决策见 [发布 Quickstart](../../docs/ops/release-quickstart.md)，实际发布入口、工具前置、空间、版本证明和故障恢复见 [按范围发布](ops/scoped-release.md)。本地检查可按前述输入一致性条件复用，CI 成功不能替代生产备份、迁移门禁、线上版本与业务验收。

`.github/workflows/verify.yml` 对 PR/main 使用与本地相同的正式范围计划；普通 App 变更运行独立 App 任务及必要 checks，最多 4 个 runner 并行。核心选择器/CI 策略变化、无法读取 push before、手动运行和每日北京时间 02:30 回归仍执行 full。full 保留 shared、web、api、ops 四个固定 job；脚手架恢复边界由两个独立 recovery runner 分担，最终由 `verification` 一并汇总。该定义必须推送到 GitHub 后才会运行；在 GitHub 配置对应分支保护之前，它不是强制合并门禁。

### 为什么先引入 GitHub Actions

GitHub Actions 提供 PR 上可追溯、可复现的范围验证。当前约定的交付链在推送前完成本地验证、必要业务验收和已授权发布；推送后才运行的 CI 是额外回归证据，不能倒算为此前生产发布的前置门禁。工作流本身从不部署。

这项改造能够：

- 在固定 Node.js 和依赖安装方式下复现验证，减少本机版本差异造成的假失败或假通过；
- 以 PR 的精确 base 判断实际变更范围，让问题更早暴露，并保留可审计的检查记录；
- 降低未经验证或确认错版本就发布的概率，提高研发反馈效率、交付稳定性和发布可审计性。

它不能直接改变应用运行时、数据库、权限或业务逻辑，也不能保证生产环境永不故障。对生产运行时稳定性的帮助是间接的：减少未经验证发布进入生产的机会。备份、部署锁、schema 预检、回滚、健康检查、真实登录/权限验收和明确的生产授权仍然不可替代。

### 当前 CI 信任模型

当前 `.github/workflows/verify.yml` 的可信边界由实现和 `trada/tooling/scripts/github-actions.test.mjs` 共同锁定：

- 响应 `pull_request`、`main` 分支 `push`、`workflow_dispatch` 和每日北京时间 02:30 的定时 full；
- 顶层权限只有 `contents: read`，`actions/checkout` 与 `actions/setup-node` 固定到完整 commit SHA，checkout 设置 `persist-credentials: false`；PR 检出 `github.event.pull_request.head.sha`，main push 检出 `github.sha`，从实际提交生成版本记录；
- 使用 Node.js `22.16.0`，依次执行 `npm ci --dry-run --ignore-scripts` 和真实 `npm ci`；PR 完整拉取历史后校验并使用 `github.event.pull_request.base.sha`，缺失、全零或不存在的 base 均失败；
- job 级 `TRADA_FILE_SIZE_BASE` 在 PR 使用 base SHA、在 main push 使用 `event.before`；文件体量门禁读取此前基线，拒绝同一变更提高额度或新增巨文件豁免，push before 无法解析时执行 full，并对完整历史中的文件体量额度做显式审计；历史不全或额度增加时失败；
- job 运行在 GitHub 托管的 `ubuntu-latest` runner；各验证任务独立检出、安装和构建依赖，不共享可写目录；验证不连接生产服务器，也不要求生产服务器主动连接 GitHub；
- 明确安装 `poppler-utils` 与 `fonts-liberation`，供 Seal PDF/SVG 像素对照使用；不依赖 runner 预装字体，也不放宽日期文字渲染阈值；
- `setup-node` 的 `cache: npm` 只复用 npm 依赖下载缓存，`npm ci` 和验证仍会执行；它不是 Turbo 式任务输出缓存，不会跳过 build、lint 或 test；
- preflight 独立校验事件 base 和核心策略变化，再执行文件体量检查；docs 执行原文档检查，scoped 使用正式 App/checks 计划，full 才启动四个固定 job。full 保留原完整套件、故障矩阵及 PR supplemental 检查；
- 最终 `verification` 校验必需任务结果。scoped 结果绑定 head/base、run、命令及任务摘要；任务失败、取消、漏项、意外跳过、未知范围或产物不符均失败。只允许 GitHub matrix 本身成功时保留同 run 的已通过旧 attempt。docs/full 分支各自检查预期 job 状态。工作流不引用 `secrets.*`，不执行远端 SSH、rsync、scp、curl、wget 或生产部署命令；
- 同一 PR 的新运行会取消旧运行，避免过期结果继续占用资源或被误当成最新证据。

工作流按上述事件触发，实际执行结果须读回对应提交的 Verify；只有在 GitHub 将 `verification` 配置为目标分支的 required check 后，它才是不可绕过的合并门禁。`verify:affected` 只证明实际计划内的检查通过；本地 `verify:full`、端到端验收和生产发布验证仍按实际风险单独执行。

完整 CI 的 ops lane 执行 scaffold core；15 个提交边界和 4 个回滚边界按固定位置分到 `recovery` 的两个独立 runner（10 / 9 个），分别安装并使用私有可写缓存。`verification` 要求两份恢复任务成功；docs/scoped 不启动这两份任务。普通本地 `verify:full` / ops 完整文件不分片，意外继承分片环境变量会失败，不能悄悄减少覆盖。使用的 `--test-name-pattern` / `--test-skip-pattern` 均在当前 CI Node 22.16 支持，见 [Node 22.16 CLI](https://nodejs.org/download/release/v22.16.0/docs/api/cli.html#--test-skip-pattern)。

### 为什么暂缓 Turbo

当前没有引入 Turbo/Turborepo。Turbo 主要优化任务调度和缓存速度，不能替代 `verify:affected` 的风险判定、GitHub required check 或生产发布门禁；缓存配置错误还可能跳过应执行的验证，形成假通过。

先观察至少 1-2 周真实 CI 的总耗时、各步骤瓶颈、失败率和 flake 数据。只有量化证据表明重复的纯任务占主要耗时，并能证明缓存命中仍执行全部必要门禁时，才重新评估 Turbo。候选缓存范围只包括输入、输出和环境边界明确且确定性的纯 build、lint 或 unit test；数据库/迁移、App manifest 生成与完整性、架构和目录边界、运维、备份、部署及生产验收不得被缓存或绕过。若可信热缓存不能带来显著且稳定的耗时下降，就不引入。

## Definition of Done

- 行为、接口、权限、数据和 UI 边界与现有架构一致。
- Medium 及以上修复有可重复回归测试；新增行为有对应测试或明确验证证据。
- 新增后端能力已判断 required field、workflow action、permission、error code、async job 是否需要前端入口；无需入口时记录明确豁免原因。
- 没有提交密钥、生产环境、数据库、备份、上传文件或本地会话产物。
- 文档描述当前事实；计划和历史结论有明确状态，不与当前规范并列冒充 source of truth。
- 存在可运行入口时，受影响的本地服务已运行，安全的示例数据已准备，关键流程已实际检查，并已按 `AGENTS.md` 完成临时资源清理或明确保留，提供复现方式与服务状态；无法完成验收时明确标记为阻塞而不是完整交付。
- 最终交付列出已运行和未运行的验证；未获授权时不 commit、不 push、不部署。

## 快速入口

- UI 规范与例外：[Trada UI 设计系统](ui/trada-ui-design-system.md)
- UI 文档地图：[UI 文档索引](../../docs/ui/README.md)
- 架构边界：[Dependency Boundaries](architecture/dependency-boundaries.md)
- 认证边界：[Auth Boundaries](architecture/auth-boundaries.md)
- Stoka 规则：[Stoka Rules](../../docs/domain/stoka-rules.md)
- Richer 规则：[Richer Rules](../../docs/domain/richer-rules.md)
- PR Review：[PR Review Checklist](checklists/PR_REVIEW_CHECKLIST.md)
- 回归：[Regression Checklist](checklists/REGRESSION_CHECKLIST.md)
