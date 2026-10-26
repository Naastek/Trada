# Trada 高速迭代：按影响验证与局部交付改造计划

日期：2026-10-25。实施跟进：用户已另行批准全部七批实现；提交、push、生产部署仍未授权。当前实现与验证结论见 [局部交付实施记录](../../ops/fast-iteration-delivery-2026-10-26.md)，本地原始记录见 `.codex-local/delivery-efficiency/`；下文保留方案原文。

用户已确认的方向：项目处于高速迭代阶段。普通单 App 更新应默认局部交付，验证按实际影响扩大；交付速度是工程验收指标。此次授权是全库研究和制定计划，不包含实现、提交、推送、部署或生产业务数据变更。

## 1. 推荐决策与成功标准

推荐继续使用现有 npm workspaces、manifest、范围分类器和发布控制器，完成七个独立批次。优先顺序为：正式局部验证 → CI 使用同一范围 → 发布计划准确反映线上组合 → 新增普通后端模块可以局部发布 → 减少重复执行 → 优化长测试 → 部署已验证产物。

最小可行版本是前四批：日常修改能够真正走“局部测试 + 局部发布”，即使后续性能优化不做，也已经能获得主要收益。单纯把十个 App 分成更多并行 job，仍然让每次修改执行全仓内容，无法达到这个目标。

验收指标均从“候选代码定稿”开始计时，不包含功能设计、编写代码和修复新缺陷的时间：

| 指标 | 改造目标 | 口径 |
| --- | --- | --- |
| 无共享、无迁移的普通单 App 更新 | 定稿至上线以 10–15 分钟为目标 | 工程目标，尚非实测承诺；大文件处理、容器和复杂业务分别统计 |
| 单 App 前端修改 | 不测试或构建无关 App 后端 | 静态全库边界扫描可保留，相关真实用户流程仍验收 |
| 单 App 普通后端修改 | 该 App 前后端及具名契约消费者 | 不因为导入稳定的认证适配器而递归选择全部 App |
| 仅测试修改 | 对应测试、类型和 lint；通常无需部署 | 必要的 fixture/共享消费者随实际依赖加入 |
| 仅工具修改 | 对应工具及集成检查 | 工具故障矩阵不进入无关业务更新的必经路径 |
| 一轮验证内的共享准备 | 每个具名产物生产任务执行一次 | `contracts/shared` 联合生成不能重复执行两次 |
| 相同候选正式产物 | 构建一次，部署该产物 | 开发构建、提交后版本元数据变化不能冒充同一输入 |

不以降低金额校验、权限、事务、历史数据保护、备份、恢复、真实数据库或上线核验标准换取速度。正式测试第一版以完整的 App/包套件为选择单位，不直接缩到“改了几行就只跑几个测试”。

## 2. 研究范围与证据边界

研究覆盖全部 10 个运行 App、20 个 App 工作区、8 个共享/领域/集成包，以及三个 CI 工作流、验证选择器、构建入口、发布分类/执行/结构守卫、测试 fixture 和项目规范。采用清单、依赖与配置扫描，配合关键实现和跨 App 调用读取；不是对所有业务代码逐行做正确性审计。

本地研究基线为 `f51ed3f6f3bd0fe57a37d26d3d036872f953158d`。研究开始时主工作区有 22 个归属其他任务的修改/新增路径，包括 CI 分步计时、逐 App 版本说明、Expenses 飞书修改；这些内容没有被移动或覆盖。实施前必须重新核对这些任务最终整合后的基线，不能把它们混入本计划的验收证明。

本次执行的只读静态检查：

- `node trada/tooling/scripts/check-boundaries.mjs --strict`：通过，扫描 770 个源码文件和 28 个 package manifest。
- `node trada/tooling/scripts/verify-architecture.mjs`：通过，包含 manifest 产物一致性和发布维护/备份覆盖检查。
- 前序评估已执行正式范围 dry-run、显式 App dry-run，以及使用现有纯分类函数的路径模拟；它们仅证明计划输出，不是业务测试通过。

没有运行新的全量业务测试、启动 App/数据库/浏览器、创建容器或修改生产。下列耗时来自真实历史 CI，不能当作当前未提交候选的通过证明。

### 2.1 实测基线

来源：[Verify run 40115783379](https://github.com/Naastek/Trada/actions/runs/40115783379)，提交 `dfe74aa22902a5c987283ff7ec925626e192c477`；总时长约 23 分 50 秒。前一次成功运行 [40102261419](https://github.com/Naastek/Trada/actions/runs/40102261419) 约 23 分 04 秒。

| App | 当前前端/后端测试文件数 | 历史前端 Vitest 墙钟 | 历史后端 Vitest 墙钟 |
| --- | ---: | ---: | ---: |
| PassAuth | 25 / 27 | 67.87 秒 | 38.43 秒 |
| FormDesk | 38 / 29 | 137.08 秒 | 52.35 秒 |
| Stoka | 108 / 130 | 205.66 秒 | 340.74 秒 |
| Seal | 23 / 30 | 51.64 秒 | 59.84 秒 |
| Expenses | 23 / 38 | 70.53 秒 | 217.10 秒 |
| Richer | 27 / 39 | 69.77 秒 | 47.03 秒 |
| Calculator | 1 / 2 | 3.87 秒 | 0.722 秒 |
| Folio | 9 / 35 | 21.07 秒 | 16.42 秒 |
| Buttercheck | 4 / 11 | 6.28 秒 | 19.60 秒 |
| Label | 4 / 2 | 11.75 秒 | 0.863 秒 |

测试文件数来自当前工作区 `rg --files` 清单，共 605 个 App 测试文件，不是测试用例数，也不等于全部被各 Vitest include 发现。当前计数与历史运行源码不同，表格只用于呈现量级，不能计算精确提速比。历史测试墙钟不含 lint/build、安装、job 收尾和排队。

最新 CI 核心步骤：shared 约 2 分 25 秒、web 17 分 20 秒、api 14 分 55 秒、ops 22 分 30 秒；四组并行，不能相加当总墙钟。各组 `npm ci` 约 13–16 秒，下载缓存不是当前首要瓶颈。

[ops 日志](https://github.com/Naastek/Trada/actions/runs/40115783379/job/120936743167) 中，脚手架“每个提交边界 SIGKILL 后恢复”测试报告约 369.46 秒，另一个回滚恢复测试约 129.39 秒。它们属于新建 App 工具的完整故障矩阵。

### 2.2 已确认的结构性瓶颈

1. **正式选择器只允许 docs/full。** `verify-affected.mjs` 的 `classifyRequiredVerification` 没有使用现有 App/依赖候选来缩小正式范围；`verification-risk.mjs` 对非文档统一追加未证明闭包原因。
2. **CI 重复这一全量策略。** `verify.yml` 非文档 PR 为 full，main push 无条件 full；四组只是并行拆组，各组内部仍串行覆盖多个 App。
3. **稳定工具为每个业务修改付费。** `test:ops:core` 包含新 App 脚手架、部署器、恢复与备份矩阵。`test:packages:prepared` 又包含 CI/版本/验证工具测试。
4. **构建入口带测试。** 根 `build` 调用 `verify:architecture`，后者调用包测试和工具测试；完整生产发布又在服务器执行 `npm run build`。局部发布已使用较轻的 workspace 构建，不应倒退。
5. **准备任务仍有重复。** contracts 和 shared 的 build 都调用同一个 manifest 联合生成器；FormDesk 前后端的 test/lint wrapper 重建领域包；document-text 的 pretest 重建自身；全量入口和 ops 入口各有共享准备。
6. **后端新增文件被直接升级。** `app-release-schema.mjs` 在比较受保护指纹前，先要求旧/新运行模块名单完全相同；新增普通 helper、路由模块也被要求完整发布。导入和启动声明变化还可能触发更宽的指纹拒绝。
7. **部署路径归属过粗。** `app-release-plan.mjs` 将整个 `packages/` 视作共享运行时，连 FormDesk 专属领域包也阻止局部发布；工作区外的主题/飞书前端集成没有对应的局部发布归属。
8. **预检与实际控制器使用的基线不同。** `deploy-preflight.mjs` 主要比较全局完整 release；真正控制器通过 `selectPlan` 叠加前端、后端和工具状态。存在局部发布后，预检应使用同一有效组合。
9. **环境不同，不能随意复用结果/二进制。** 本次本机 Node 为 26.12.1、npm 11.20.0，CI 固定 Node 22.16.0，Dockerfile 使用 Node 24 系列；当前安装 Vitest 为 4.1.12。环境差异必须进入验证与产物口径。

## 3. 目标范围模型

继续以 manifest 定义 App 身份/路径，以 package.json/lockfile 定义编译依赖。保留并扩展现有 `verification-groups.mjs` 和 `verification-runtime-impact.mjs`，不另建一份 App 清单或通用任务平台。

```text
Git 精确 base + 候选文件集合
            |
            v
manifest / npm 消费者 / 具名 HTTP 与文件消费规则
            |
            v
受影响工作区 + 契约检查 + 必要工具检查 + 选择原因
       |                              |
       v                              v
本地正式计划                    CI 相同计划与最终汇总
       |
       v
本轮任务结果与最终产物 ——> 原发布控制器的目标备份/切换/线上核验
```

验证范围和部署范围共享归属事实，但各自保留执行门禁。一个消费稳定 PassAuth 协议的 App 修改，不意味着 PassAuth 生产者发生变化，也不沿“使用认证”关系反向选中所有 App。

### 3.1 首版范围规则

| 输入 | 正式验证 | 发布判定 |
| --- | --- | --- |
| App 自有前端源码 | 本 App 前端完整套件、类型/lint/build、必要界面流程 | 本 App 前端 |
| 业务 App 自有普通后端源码 | 本 App 前后端完整套件，命中的具名契约检查 | 本 App 后端，实际改前端时再带前端 |
| App 测试/fixture | 所属套件及 fixture 消费者、对应类型/lint | 不产生运行代码时不部署 |
| `packages/formdesk-domain` | 领域包 + FormDesk 前后端 | FormDesk 对应前后端 |
| `packages/document-text` | 包 + Expenses/Buttercheck 后端与相关契约 | 仅实际消费者后端 |
| `packages/feishu-identity` | 包 + PassAuth/Seal/Expenses 后端与身份契约 | 第一版仍按共享身份专门发布方案处理 |
| `backend/integrations/feishu-ingress` | 集成 + PassAuth，修改投递协议时带实际目的 App 契约 | PassAuth/受影响投递范围专门计划 |
| `frontend/integrations/themePreference` | 主题集成测试 + 全部运行前端 | 全部前端；变更服务端协议再加 PassAuth |
| `frontend/integrations/feishuIdentity` | 全部前端 + PassAuth/Seal/Expenses 的相关 HTTP 契约 | 全部前端；后端只在真实改变时发布 |
| 共享 UI | UI 套件 + 全部运行前端 | 全部前端；selector 排版/字体继续专门处理 |
| PassAuth 后端认证、会话、账号生命周期，manifest/全局基础运行时 | 广泛或全量，具名解释 | 保留正式完整/专门发布入口 |
| App 非破坏性 schema/seed | 目标 App 业务与真实数据库升级/备份恢复检查 | 本计划第一版仍阻止自动局部迁移，不静默转全量 |
| 验证选择器、CI 门禁、根工具链改变 | 对最终批次一次完整验证及选择器负例 | 工具变更本身不要求发布业务 |
| 未知归属/无法解析的根依赖 | full，并输出缺少哪项归属 | 停止自动局部发布，明确缺项；不得静默扩大授权 |

HTTP 关系按真实边界登记：

- PassAuth 的会话/模块授权生产者 → 全部业务 App；本地业务权限仍属于各 App。
- PassAuth 的模块管理转发 → FormDesk、Stoka、Seal、Richer；改变某一适配器只扩该端及对应契约。
- Folio 投影/快照/删除通知与反向读取 → FormDesk、Stoka、Richer；Label 使用独立窄目录契约。
- 共享飞书身份 → PassAuth、Seal、Expenses；共享前端入口由全部 App 承载。
- 主题偏好 → PassAuth API 与全部前端。

上述关系具有“编译消费、HTTP 生产/消费、源文件断言、部署输入”类型。只按被修改的边界传播，不把无关关系无条件求传递闭包。App 套件默认完整执行；跨 App 首版没有可靠独立契约入口时，选中对端现有完整套件，随后再抽取契约入口，不靠猜测省略。

最脆弱的假设是：登记的 HTTP/文件消费边界没有遗漏。应对方式是增加边界变化回归、未知路径解释、对照历史失败和定期全量；不要求先证明整个仓库才能开放一个已知局部路径。

## 4. 分批实施

工作量是相对工程估计，包含必要回归和评审，不是日历工期承诺；生产授权和维护窗口另计。

| 批次 | 工作量 / 风险 | 可独立获得的收益 |
| --- | --- | --- |
| 1 正式局部验证 | 中 / 中高 | 本地日常修改立即摆脱无关全仓检查 |
| 2 CI 同范围 | 中 / 中高 | PR/main 普通运行缩小，完整回归仍可执行 |
| 3 准确发布范围 | 中 / 中 | 专属包/集成不再误入整仓发布，预检与执行一致 |
| 4 普通后端新增准入 | 大 / 高 | 常见新增 helper/路由不再自动要求完整发布 |
| 5 准备去重与结果复用 | 大 / 中高 | 减少同一候选反复构建、测试和失败后重跑 |
| 6 套件性能 | 按 App 拆成小到中批次 / 中 | 大 App 与 full 自身更快，独立度最高 |
| 7 正式产物复用 | 大 / 高 | 减少现场编译与环境偏差，优先前端再容器 |

### 批次 1：正式本地验证默认按影响选择

**交付结果：** 修改单 App 后，普通 `verify:affected` 直接执行局部正式检查。现有 `verify:app` 继续是显式诊断入口，不替代真实变更范围。

**文件目标：** `trada/tooling/scripts/verify-affected.mjs`、`verification-runtime-impact.mjs`、`verification-risk.mjs`、`verification-groups.mjs`、`verification-dependencies.mjs` 及对应测试；`trada/docs/development.md`、`trada/docs/development/verification-scope.md`、`verification-shadow.md`。

**具体修改：**

1. 将现有 App/前后端、共享 UI、领域包、工具分组和 lockfile 消费者候选接入正式分类；删除“所有非文档一律未证明”的统一强制 full。
2. 登记第 3 节边界，补工作区外主题/飞书集成归属；声明 root 配置、shell、生成输入和源码断言消费者。不能只依赖 import 图。
3. 保留精确 base、删除/重命名双路径、未跟踪文件、未知归属和解析失败处理。backend 改动保留本 App 双端；纯前端不带后端。
4. 仅准备所选工作区所需包；保留文件体量、静态边界、manifest 和必要文案检查。所选正式任务缺少必需脚本时失败，避免 `--if-present` 隐藏漏接。
5. CLI 输出每项选择原因、将执行/不适用的任务以及范围扩大的具体输入。全量保留明确入口。

**验收：**

- 为 10 个 App 的前端、9 个业务 App 的后端、测试、fixture、共享包、集成、根依赖建立真实路径黄金矩阵。
- Calculator 普通前端例只选 Calculator 前端；其普通后端例选 Calculator 双端；两者都不含脚手架/部署器完整故障矩阵。
- FormDesk domain 仅命中领域包与 FormDesk；document-text 命中其两个适配器；共享 UI 命中全部前端。
- 对 HTTP 边界变化、删除/改名、动态 URL、内嵌 DDL、新 sourceRoot、未知 lock 条目、空/错误 base 做负例；不能凭一个已识别文件掩盖其余未知输入。
- 使用已有范围/运行时/依赖测试与真实 CLI dry-run 验收。此批是工具行为变化，无需启动全部业务 App。对最终选择器批次做一次全量对照和独立评审。

**回退：** 恢复旧正式分类开关/代码提交，重新执行原 full；不触碰业务数据。无需生产部署才能获得本地收益。

### 批次 2：PR/main CI 使用相同计划，保留独立全量回归

**交付结果：** push 单 App 变更也走受影响计划；四组全量仅在需要时执行。保持固定名称 `verification` 汇总门禁。

**文件目标：** `.github/workflows/verify.yml`、`.github/workflows/deploy-protocol.yml`、`trada/tooling/scripts/github-actions.test.mjs`、现有 verification 计时/采集工具及其测试。

**具体修改：**

1. PR 使用事件的精确 base/head；main push 使用精确 before/head。before 缺失、全零、对象不可读时 full。部署仍使用线上有效组合，不能把 CI base 当部署 base。
2. 由批次 1 的同一正式计划生成工作区/检查任务；取消 main 无条件 full。初始 CI 矩阵最多并行 4 个任务，各有独立 runner/安装/可写缓存；不共享一个可变工作目录。
3. 核心选择器、计划格式、CI 规则自身被修改时，独立 preflight 强制本批完整对照；不能由 PR 内的新选择器自行宣布缩减。其余已登记工具按相应工具组执行。
4. 保留最小权限、动作完整 SHA 固定、checkout 不保留凭据和每个必需任务的失败传播。汇总校验计划任务 ID 与实际结果：失败、取消、漏项、意外 skip 都不通过；文档/零任务分支须有可解释计划。
5. 在同一个 `verify.yml` 增加手动 full 入口及每日北京时间 02:30 的全量事件，避免再复制一套工作流。full 仍复用现有 shared/web/api/ops 四组并行和完整清单，不退回单 job 串行；原有真实 PG/Docker opt-in 仍如实区分。相关协议变化时，在所需路径实际执行 `deploy-protocol` 的隔离 PG/权限检查，不能等到夜间代替发布前义务。定期失败写入 Actions 结果和摘要，按实际故障归属安排修复，不自动回滚生产或让无关 App 一律停发。
6. 记录逐任务开始/结束、退出码和原始 Node/Vitest 结果，统一绑定 SHA、job、attempt 和环境。复用现有采集器；不要求先把旧单 job 影子比较器升级成通用逐测试证明平台才能开放局部路径。

**验收：** 同一输入的本地/CI 任务集合一致；PR/main 的文档、App、共享 UI、未知 base、选择器改动、任务取消/漏跑矩阵通过。实际 GitHub 运行确认局部和 full 两条路径；不只看 YAML 或本地契约测试。多 job 结果不完整时明确缺证，绝不沿用旧比较器的成功口径。

**回退：** 把普通 CI 分流恢复为 full，保持 `verification` 名称与结果汇总；不需要关闭测试或修改业务。此阶段只在获得 push 授权后才会出现在 GitHub。

### 批次 3：发布计划匹配真实线上组合，识别专属包与前端集成

**交付结果：** 本地 `deploy:plan` 与实际 controller 的源范围一致；专属领域包、两处前端集成和可归属的 App 独占依赖不会被整个目录一票否决。

**文件目标：** `trada/tooling/scripts/ops/deploy-preflight.mjs`、`app-release-plan.mjs`、`frontend-release-plan.mjs`、`frontend-release-artifacts.mjs`、`app-release-build.mjs`、`frontend-release-build.mjs`，`verification-dependencies.mjs` 的复用接口及相关 ops/preflight 测试。

**具体修改：**

1. 抽取/复用 `selectPlan` 的只读有效源码组合读取：完整基线 + 前后端 overlay + tooling overlay。预检和执行都以它为准。状态不存在、漂移或身份不符时说明原因，不猜测已局部上线版本。
2. 范围分类复用 manifest 与包消费者事实；FormDesk domain 归入 FormDesk，主题/飞书前端集成归入全部前端。共享身份等持久化集成继续专门发布，不借目录细分绕过其切换条件。
3. 对 lockfile 使用已存在的 base/head 解析和消费者追踪。仅 App 独占依赖、无运行拓扑/安装生命周期/Node 变更时允许相关 App；原生依赖须 Linux 安装、构建和目标启动验收。根 engines/overrides/workspaces、不能解析或未知依赖仍扩大范围。
4. 共用事实不代表共用结果：验证计划证明测试集合，发布仍校验 schema、私有配置、目标备份、运行身份、锁、维护和恢复点。
5. 保留 `--app` 作为范围上限，存在别的未发布源码时明确拒绝；不自动过滤、顺带发布或转换成 `--full`。

**验收：** 完整基线后连续局部发布两个 App、再更新其中一个、独立工具 overlay、文件删除/回退、静态/后端身份漂移、线上不能访问等 fixture。预检和执行器对同一组合的 mode/apps 一致；所有只读查询都无写操作。

**回退：** 恢复上一版工具；保留既有 overlay/journal，不删除或重置源码状态。此批不实施 schema 或业务数据迁移。发布脚本修改的影响在该批审阅时列明，获得实施授权后再改。

### 批次 4：普通后端模块和路由新增不再要求全库发布

**交付结果：** 给现有业务 App 增加 helper 或普通路由，可以通过该 App 的完整业务测试和启动验收进入 app 发布；真实 schema/初始化风险仍单独处理。

**文件目标：** `trada/tooling/scripts/ops/app-release-schema.mjs`、`app-release-schema.test.mjs`、`deploy-app-remote.sh`、`deploy-app-remote.test.mjs`、`app-release-plan.mjs`、相关容器/维护 fixture 和 `trada/docs/ops/scoped-release.md`。

**具体修改：**

1. 移除“运行文件名单有差异就必须 full”的先验结论，将变化分析分为普通模块/路由、schema/seed、其他启动副作用三类。继续复用 TypeScript AST、模块解析和已有受保护依赖分析，不引入执行任意候选脚本的检测器。
2. 首版自动接纳的新增模块仅含类型、函数声明、无执行副作用的字面量常量及可解析静态导入/导出。普通路由允许已识别的 Express 注册与延迟 handler，必须保持数据库初始化、运行配置和共享契约边界。
3. 比较旧/新可达的 schema/初始化依赖，而非只比较文件名。新增导入导致原有初始化首次变得可达、动态 SQL、构造/静态初始化、模块顶层 I/O、无法解析的动态加载，都不能被“函数文件”后缀放行。
4. 普通变化走目标 App 的启动、健康、版本、授权和旧/新代码切换 fixture；Stoka/Richer 验证各自候选容器，其他 App 和 PostgreSQL 服务不重启。
5. schema/seed 继续要求目标 App 的迁移计划。其他无法界定的启动副作用返回明确的“目标 App 启动变化待审查”，列出符号和原因；不再把全库发布当通用解决方案，也不新增 `skip-schema` 或任意绕过参数。
6. 任何自动接纳能力都先用隔离正/负例锁定。真实数据库未知写入没有足够证据时仍停止切换；一次全库测试成功不能替代这项判断。

**验收：**

- 正例：Calculator 新增纯计算 helper 并导入、增加带既有鉴权的普通路由、FormDesk 纯领域函数移动/导出，以及相关模块删除/重命名。
- 负例：新增模块顶层建表、藏在工厂/namespace/re-export 的 DDL、动态 SQL、新可达初始化、装饰器/静态字段副作用、动态加载、schema 与普通代码混合修改。
- 保留已有全部风险用例，重新检查其拒绝原因，不能删除断言制造通过。
- 目标 App 健康失败、备份失败、切换中断、开门前/开门后失败的原有恢复矩阵继续通过；实际进程和端口按任务归属清理。
- 本批必须由新的评审者单独审查 AST 边界和恢复影响。用隔离样例实际验证 app 路径；生产试发仍需单独授权。

**回退：** 回退该批工具代码即可重新采用旧严格守卫；业务数据库不回滚、不重置。进行中的 journal 必须先按原恢复流程完成，不能在运行中更换守卫或删标记。

### 批次 5：构建与测试分开，消除同轮重复准备和重复验证

**交付结果：** 生产构建不再自动执行开发工具测试；验证仍包含应有测试。每个准备任务执行一次，本轮已通过且输入稳定的纯任务可以显式复用。

**文件目标：** 根 `package.json`、`verify-affected.mjs`、`ops/app-release-build.mjs`、`ops/frontend-release-build.mjs`、FormDesk 前后端 package.json、document-text package.json、`config-presets/config-loading.test.ts`、`github-actions.test.mjs`、`scaffold-trada-app.test.mjs`、计时/采集脚本；新增小型 `verification-receipt.mjs` 及测试。

**具体修改：**

1. 增加 `check:architecture`，仅运行现有静态架构/manifest/发布覆盖扫描。保留 `verify:architecture` 的兼容完整验证语义。根 `build` 改为必要包构建、静态架构检查和业务构建；包/工具测试归入正式验证计划。
2. 将 ops 拆成公开、可独立准备的 `test:ops:core` 与供聚合编排复用的 `test:ops:prepared`。full 在共享准备后调用 prepared，故障场景、超时、清理和失败传播均不减少。
3. 为 FormDesk test/lint 和 document-text test 提供内部 prepared 入口；公开入口仍可在干净安装后独立执行。聚合计划只在依赖准备成功后使用 prepared。
4. contracts/shared 作为同一个具名生成生产任务，保留全部原子发布和完整性检查，但同一计划不从两个包重复调用联合生成器。其他包按真实依赖拓扑准备，不以命令字符串相同推断可去重。
5. `verify:affected` 增加 `--report <path>` 输出任务级结果，以及 `--reuse-report <path>` 显式复用本轮结果。未提供复用参数时正常执行完整的受影响计划。新增报告使用任务专属路径，不覆盖其他任务记录。
6. 报告记录任务 ID、实际命令/参数、相关源码及生成输入摘要、lockfile/工具配置摘要、Node/npm/OS/架构、允许的测试环境标志、状态和耗时。不记录 token、凭据或完整环境变量。
7. 只有输入集合、命令、环境匹配且先前明确通过的静态/纯测试任务可以复用。报告由本轮显式提供，不自动扫描其他会话或历史缓存。外部数据库、迁移、真实备份恢复、生产状态/健康、未完成或取消任务均重新执行；缺项也重新执行。
8. Git 敏感的版本/发布工具任务绑定 Git 上下文。普通代码测试可以在源码未变的提交前后复用，正式构建必须使用最终完整 SHA；“开发”标识产物不能部署，不能把旧 SHA 产物换标签冒充新版本。

**验收：** 冷安装下公开入口仍独立通过；聚合任务的每个准备阶段只出现一次；逐项对照原 full 清单，所有必要检查仍存在。源码、依赖、参数、环境或版本上下文变化分别使相应结果失效。失败/取消报告不可复用；对照 dry-run 和实际计时，确认没有悄悄重复执行。

**回退：** 恢复原脚本编排，忽略本轮报告并重新执行所需验证；报告不是生产状态，不需要修改数据库。此批影响超过八个文件，需完整命令消费者检索和新的独立评审。

### 批次 6：优化仍然较慢的 App 套件和完整工具矩阵

**交付结果：** 大 App 修改及必须执行的 full 更快；保持套件内检查、隔离和资源清理。

**优先文件：**

- Stoka：`backend/apps/stoka/vitest.config.ts`、`backend/apps/stoka/tests/integration/seed.test.ts`、测试数据库 fixture；前端 `planModel.test.ts`、`productQuantity.test.ts`、`pages/analytics/planAnalysisModel.test.ts` 等纯模型测试与 Vite test 配置。
- Expenses：`backend/apps/expenses/vitest.config.ts`、测试 server registry、`feishuIntegration.test.ts`、`feishuIntegration.revisions.test.ts`、`createApp.recognition.test.ts`、`createApp.rules.test.ts`、`createApp.workbench.test.ts`。
- Richer：`backend/apps/richer/server/contractVision.test.ts` 的多页合成资料准备。
- 工具：`trada/tooling/scripts/scaffold-trada-app.test.mjs`、现有恢复 scheduler、ops 分组和发布 fixture。

**具体修改：**

1. 先用最新逐文件结果定位，再改变配置。历史上 Stoka seed 文件约 35.37 秒；Expenses 飞书集成文件约 34 秒；Richer 五个 contractVision 用例约 34 秒，其中 50 页扫描合同用例约 25.83 秒。这是优化目标，不是已经确定的根因。
2. Stoka 继续保持内存 fixture 已有的最多两个隔离 worker；专用 PostgreSQL 测试保持单 worker。优化重复迁移/seed 准备时保留重跑不覆盖用户值和真实密码校验。
3. Expenses 先验证 DB、端口、目录、timer/mock 均 worker 私有，再将内存/独立 SQLite 套件设为最多两个 worker。真实共享资源套件继续串行，不全局关闭隔离。
4. 对确实不依赖 DOM 的 Stoka 前端模型测试使用 Node 环境，保留 UI 测试的 jsdom。禁止全仓换 DOM 实现或通过 `isolate:false` 提速。历史 Stoka 前端环境准备约 68 秒，说明该方向值得有界验证。
5. 多页 PDF/图片、迁移后初始数据等 fixture 可以复用不可变输入并为每例建立独立可写副本；不减少页数、错误分支、金额/权限断言或生产算法复杂度。
6. 脚手架故障点按已有独立临时仓库分片；优先在不同 CI runner 隔离执行，保留每个故障点的真实构建/恢复。CPU/内存预算计入现有内部并行，禁止简单叠乘 worker。
7. 对测试中的等待，业务时序可注入时钟/事件；进程死亡、锁、文件系统和恢复真实性相关等待保留真实条件。不缩短生产超时，不以重试掩盖 flake。

**验收：** 针对改变的套件做同源码、同环境的基线/候选对照，记录测试文件/用例、skip/todo、失败与资源残留；先做一次有代表性的对照，只有差异或波动才补跑。隔离负例和取消清理单独验证。最终内容只做所需完整回归，不为计时重复跑多个小时全仓。

**回退：** 每个 App 独立恢复旧 worker/环境/fixture 实现；不影响前几批已启用的范围选择。没有显著收益或出现串扰的优化不保留。

### 批次 7：复用正式产物，减少部署时重新编译

**交付结果：** 对同一个已提交候选，正式产物只构建一次，部署消费经过核对的产物；没有产物时仍保留既有源码构建路径。

**文件目标：** `frontend-release-build.mjs`、`app-release-build.mjs`、`frontend-release-artifacts.mjs`、`deploy-production.sh`、`deploy-frontend-remote.sh`、`deploy-app-remote.sh`、现有 `prebuilt-container-bundle.py` 与构建器、相关测试及 `docs/ops/prebuilt-container-release.md`。

**实施顺序：**

1. 先支持前端静态 bundle：使用已确认 clean SHA、现有 release metadata 和文件清单。manifest 记录 App/前后端 surface、源码/依赖/工具配置摘要、构建环境及文件摘要。
2. 新增 `--prebuilt-apps <bundle>`，复用已有 `--prebuilt-manifest-sha256 <digest>` 做独立来源绑定；与既有镜像 bundle 参数互斥。明确提供的产物缺失或身份不符时停止，不能静默回退重建后宣称仍部署了原产物。
3. 远端保留目录边界、字节与身份检查、旧静态副本、journal、原子源码状态和公网验证；仅替换“现场编译”步骤。不得把应用切换器或其他 App 的产物顺带纳入。
4. 再扩展现有 Stoka/Richer 预构建镜像到按 App 发布。当前能力仅支持特定完整发布和 rehearsal 分支组合，且仍执行宿主全量 build；这不是已经完成的通用 artifact 流程。
5. 容器继续使用 Linux/amd64、准确源 SHA、镜像配置/层摘要和 cold runtime 验证。Node 后端只在原生依赖/ABI/启动环境已匹配时接纳；macOS 的 node_modules 不上传到 Linux。第一版 systemd 后端仍可在目标环境安装受影响生产依赖，不强求一次性取消所有安装。
6. 保持当前“本地验证/验收 → 提交 → 授权部署 → 线上验证 → 授权 push”顺序。前端 bundle 可本地生成；镜像使用现有可用的受控 Linux builder。若以后采用 CI 产物作为发布前置，应另行明确调整交付顺序，不能在本计划内悄悄把 push 变成部署授权。

**验收：** 正确同 SHA bundle、缺失/损坏文件、错误 App/环境、额外载荷、路径/链接、旧开发 metadata、镜像身份不符、切换中断和恢复；核对实际运行的是已验证字节。保留正式部署前备份、迁移门禁和独立线上验证。

**回退：** 未提供产物时使用已验证的原源码构建流程；已声明却不合法的产物必须先解决，不能自动 fallback。发生切换后按现有 journal 处理，代码回退不覆盖业务数据。

## 5. 每批的执行与交付要求

预计涉及超过八个文件，跨验证、CI、部署工具和文档。按上面的批次独立实现、独立审查和验收，不做一次大重写。批次 1 最先改善本地交付，批次 2 使 CI 同步；批次 3/4 消除常见的局部发布拒绝；批次 5/6/7 可分别保留或回退。

1. 实施前重读状态，确认本批文件归属和其他会话改动；默认使用现有主工作区。只有实际并发冲突无法协调时才按项目规则建立额外 worktree。
2. 先跑本批聚焦回归和 CLI 故障 fixture，再做受影响的广泛验证。修改正式选择器/全局编排本身时，对最终批次做一次完整对照；普通业务随后使用新正式范围。输入不变的已通过检查不因进入下一阶段人工重跑。
3. 选择器、CI 汇总、AST 启动判断、报告复用和部署切换都需要全新的独立评审者。计划阶段未启动 worker；实施阶段按项目模型/叶子节点约定分配，避免并行编辑同一批文件。
4. 工具改动主要验收真实 CLI、隔离 fixture、故障退出与恢复证明。需要真实 App 旅程时只启动目标及必要依赖，使用本地 development/test 合成数据。真实登录/权限与模拟身份的证据分开报告。
5. 临时服务记录 PID、端口、源码/配置和停止方式；容器、卷、builder 用任务名与所有权标签。执行前读全局 `instructions/browser.md` 和 `instructions/local-test-resources.md`；成功、失败和取消均清理本任务资源，保留数据、备份和其他任务资源。
6. 提交、push、生产工具安装、业务部署和生产业务数据写入分别遵循授权。计划的实施批准不自动代表生产发布批准；不自行创建 PR 或切换分支。
7. 获得部署授权后，仍先执行 `deploy:status`、`deploy:plan`；保留 Folio active/recovery journal、维护门和锁，按同一确认 SHA 安装工具/发布业务，完成独立线上核验。

### 5.1 关键验证入口

以下是现有入口，实施后补齐该批新增测试。不得将纯 dry-run 表述为测试通过：

```bash
node --test trada/tooling/scripts/verify-affected.test.mjs trada/tooling/scripts/verification-dependencies.test.mjs trada/tooling/scripts/verification-runtime-impact.test.mjs
node --test trada/tooling/scripts/github-actions.test.mjs
node --test trada/tooling/scripts/deploy-preflight.test.mjs trada/tooling/scripts/ops/app-release-plan.test.mjs trada/tooling/scripts/ops/app-release-build.test.mjs
node --test trada/tooling/scripts/ops/app-release-schema.test.mjs
npm run check:boundaries
node trada/tooling/scripts/verify-architecture.mjs
npm run verify:affected -- --base <实际完整基线SHA> --dry-run --explain
```

`check:architecture`、`test:ops:prepared`、prepared App 入口、`--report`、`--reuse-report`、`--prebuilt-apps` 是本轮已实现的新增接口，使用方法见当前开发规范及预构建发布文档。没有新增数据库、后台服务、MCP、外部缓存账号或生产密钥要求。

### 5.2 与当前规则的差异及处理

- 当前开发文档/影子工具写明非文档 full、main 无条件 full、选择不参与放行；批次 1/2 会有意替换这一临时策略，必须同步正文、契约测试和实际实现，不能只改预期数字。
- 当前 `build` 经架构验证运行包/工具测试；批次 5 有意分离构建和测试，需同步 `config-loading.test.ts`、工作流、脚手架及所有命令消费者。完整验证清单保持覆盖。
- 当前后端守卫把文件新增/启动指纹变化统一导向 full；批次 4 改为具名、有限的局部准入和目标审查，数据库/未知初始化不会因此自动放行。
- 当前部署/缓存文档禁止跳过真实数据库、迁移、运维备份及生产验收；本文继续遵守。复用报告仅用于本轮输入稳定的纯任务，不引入跨环境通用结果缓存。
- 共享 UI 必须检查 manifest 中全部运行 App 的规则继续保留；现有交付顺序和各阶段授权不改变。

## 6. 本轮不展开的高成本方向

| 方向 | 决策与后续归属 |
| --- | --- |
| 拆十个 Git 仓库 | 不采用。当前源码/数据边界已经适合局部交付，拆仓会增加版本和共享升级成本 |
| 立即迁移 pnpm/Nx/Turbo | 不采用。先用现有选择器、npm workspace 和原生 runner；新框架不替代 HTTP/文件消费规则 |
| App 内按单个测试自动放行 | 仅用于开发反馈；正式第一版运行完整受影响工作区套件。后续由验证工具维护者在确有瓶颈时单独评估 |
| 通用局部迁移执行器 | 不纳入前七批，避免让低风险更新等待数据发布体系重写。后续由发布维护者独立实现“单 App、非破坏性、可验证”的迁移能力，必须有真实升级/备份/恢复证据；Folio/read-model 和破坏性迁移继续专门计划 |
| 本计划中升级 Node/依赖 | 不顺带做。环境版本差异进入证据与产物匹配；若决定升级，另按 build/test/容器启动要求验证 |
| 自动生产部署/修改线上数据 | 不采用。缩短已授权交付时间不改变正式动作授权 |

这些方向不阻塞前四批完成；不存在“先做完整可观测平台/完整图谱，才能让 Calculator 少跑全仓”的前置条件。

## 7. 研究参考与采用的机制

### 7.1 当前仓库依据

- [项目约定](../../../AGENTS.md)、[开发规范](../../../trada/docs/development.md)、[范围说明](../../../trada/docs/development/verification-scope.md)。
- [仓库地图](../../../trada/docs/architecture/current-repo-map.md)、[依赖边界](../../../trada/docs/architecture/dependency-boundaries.md)、[认证边界](../../../trada/docs/architecture/auth-boundaries.md)。
- [正式选择器](../../../trada/tooling/scripts/verify-affected.mjs)、[运行时关系](../../../trada/tooling/scripts/verification-runtime-impact.mjs)、[锁文件分析](../../../trada/tooling/scripts/verification-dependencies.mjs)。
- [发布分类](../../../trada/tooling/scripts/ops/app-release-plan.mjs)、[发布预检](../../../trada/tooling/scripts/ops/deploy-preflight.mjs)、[线上组合与产物](../../../trada/tooling/scripts/ops/frontend-release-artifacts.mjs)、[结构守卫](../../../trada/tooling/scripts/ops/app-release-schema.mjs)。
- [按范围发布](../../../trada/docs/ops/scoped-release.md)、[预构建镜像现状](../../ops/prebuilt-container-release.md)、[影子验证限制](../../../trada/docs/development/verification-shadow.md)。

### 7.2 官方能力和成熟实现

1. [npm v10 ci/workspaces](https://docs.npmjs.com/cli/v10/commands/npm-ci/)：现有工具已经支持限定 workspace 的安装，不必为范围选择更换包管理器。
2. [Vitest CLI](https://vitest.dev/guide/cli)：related 基于可分析导入，不覆盖任意动态导入/HTTP；可用于开发反馈。分片/worker 优化采用本仓已安装 4.1.12 确实支持的能力，不使用网站新版本才有的诊断选项，也不关闭隔离。
3. [pnpm 的真实范围选择实现](https://github.com/pnpm/pnpm/blob/main/.github/scripts/ts-test-scope.mjs) 与 [CI 工作流](https://github.com/pnpm/pnpm/blob/main/.github/workflows/ci.yml)：借鉴精确 base、具名全局输入、独立汇总和一次编译后分发产物。其主线策略不直接照搬，Trada 按已确认的高速迭代目标选择。
4. [Sentry 的真实文件过滤表](https://github.com/getsentry/sentry/blob/master/.github/file-filters.yml)：借鉴按检查类型组合范围，以及把非 import 的 CODEOWNERS 等输入也显式登记；不照搬其项目目录。
5. [Playwright 的真实 CI 分组/分片](https://github.com/microsoft/playwright/blob/main/.github/workflows/tests_primary.yml)：借鉴按子系统拆任务、runner 隔离、保留测试环境与汇总；不引入其大型专用 runner 要求。

## 8. 首批交付的明确终点

首批实施先完成批次 1，随后批次 2；不能以“影子报告已输出”代替启用正式局部路径。首个实用验证例固定为 Calculator：前端普通修改只运行它的前端计划，后端普通修改运行它的双端计划，两者不运行无关 App 或脚手架矩阵。

完成批次 3/4 后，再验证“Calculator 新增普通 helper + 路由”的端到端交付路径：范围正确、目标 App 测试通过、局部构建/备份/切换/核验通过，其他 App 不构建、不重启。生产试发由届时单独授权决定；本地/隔离验收不能冒充已上线。

每批交付均报告：输入基线、所改文件、所选任务和原因、实际耗时、执行/未执行/skip、独立评审结果、残留资源和回退方法。前四批完成后用代表性普通更新检验 10–15 分钟目标，再决定后续批次的收益优先级。
