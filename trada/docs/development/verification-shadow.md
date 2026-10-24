# 影子验证：第一阶段

> 当前范围护栏已让 `verify:affected` 对未证明运行时闭包的非文档输入执行 full；下文“affected保持原样”仅说明第一阶段历史。影子执行器仍不缩减 gate；CI 现由四个固定组并行执行完整覆盖，影子诊断不参与放行。

本阶段提供可解释风险报告、原有全量门禁的计时观察器和漏测挑战评估函数。`verify:shadow` 是显式本地入口，尚未接入 CI；默认 `verify:affected` 已简化为纯文档/full 判定，候选解释需显式 `--explain`。没有减少测试、故障矩阵、超时或发布检查，没有引入结果缓存。

## 使用

```bash
npm run verify:shadow -- --base <本次变更基线> --json
# 需要完整验证窗口和已安装依赖；收据必须是仓库外的新文件：
npm run verify:shadow -- --base <本次变更基线> --report /tmp/trada-shadow-unique.json
```

`--json` / `--dry-run` 只输出计划；没有执行测试，不能作为验证通过证据。实际执行必须提供 `--report`，已有文件不会被覆盖。报告失败不静默放行。报告记录已解析 base、HEAD、包含未跟踪文件的工作区指纹、逐文件规则解释、候选命令、实际命令、状态和耗时。删除和改名按旧/新路径共同判定；路径中的空格和换行保持原样。发生变更的符号链接、穿过符号链接父目录的路径及非普通文件会拒绝指纹采集，避免读取仓库外数据或宣称无法证明的输入稳定性。结束时输入指纹变化使本轮失败。该指纹用于发现前后变化，不提供执行期间不可变快照保证；正式证据仍需隔离且稳定的工作树。

实际执行始终先检查 diff 空白，再原样运行 `npm run verify:full`。即使只有文档或空 diff，也不会把候选计划升为门禁。候选是现有选择器的观察结果，`eligibleForGate: false`；它用于寻找范围漏洞，不能据此删除检查。

## 六类风险与保守回退

| 路径风险标签 | 第一阶段义务 |
|---|---|
| 单应用 UI `app-ui` | 标注应用前端候选；不能只凭 TSX 后缀证明影响闭合 |
| 单应用业务 `app-business` | 标注应用后端候选；关注前后端及实际协议消费者 |
| 共享 UI `shared-ui` | 所有运行前端及关键旅程；共享 session 同时标记身份风险 |
| 身份 `identity` | 应用内 auth 也需全量；补认证/拒绝/跨用户旅程 |
| 迁移 `migration` | 全量，并另需隔离真实数据库升级、备份、恢复证明 |
| 发布工具 `release-tooling` | 全量，保留工具和运维故障矩阵 |

多类取并集。共享基础包、Folio/consumer/binding/projection 路径、未知归属均保守回退全量。尚无经审查的完整依赖闭包登记，因此即使有明确应用归属，代码变更也标记 `dependency-closure-unproven`。这些是路径提示，无法识别藏在普通文件中的所有认证或协议语义；最终全量回退不依赖命名命中。import 图不能证明 HTTP、全局 CSS、生成输入、shell 或 Docker COPY 的完整依赖。

`obligations` 是未证明的验收义务，不表示已执行。全量命令成功也不证明真实数据库、容器或 UX 门禁完成；现有 skip 和运行环境要求仍需独立核对。

## 计时与状态口径

观察器通过本轮子进程 `NODE_OPTIONS --import` 记录仓库根目录下 `npm run <stage>` 的开始、结束、退出码和父子 PID。不改脚本，不捕获测试输出、环境变量、令牌或业务数据。原有 npm pre/post hooks 继续执行。子工作区命令计入父阶段耗时，本阶段不逐工作区展开。

报告包括规划、空白检查、全量命令和总墙钟耗时；内部阶段覆盖 test、共享准备、架构、web/api/ops、lint 和 web/api build。父子阶段耗时重叠，`inclusiveDurations: true`，**不能相加计算总耗时**。有开始无结束是 `incomplete`，没有观察到开始是 `not-run-or-unobserved`，不能当作通过或零耗时。阶段失败保留退出码；全量命令退出与计时完整性分别记录。缺失计时不能用来作性能结论，根阶段清单变化后应同步观察器测试和预期阶段。

## 漏测验证边界与后续门槛

`evaluateSelectionChallenge` 只比较显式测试 ID：完整集合、候选集合、全量结果及完成标识。候选漏掉全量失败测试时给出 `missed-failure`；缺 ID、重复 ID、未知 ID、跳过、取消或全量未完成均为 `inconclusive`。零漏测观测不等于全量通过，也不证明其他改动安全。

第一阶段测试用合成挑战验证评估函数，尚未采集实际全量的 Node/Vitest 逐测试制品。第二小阶段新增只读 Vitest JSON 比较适配器，Node 文本日志仍不具备稳定 ID，详见下节。实际 CLI 的 `comparison.status` 保持 `not-run`，不会冒充完成了真实漏测比较。

后续才接入同 SHA、同输入的真实全量结果，回放已知缺陷的父提交失败/修复提交通过，覆盖本地 auth、共享 session、Folio 字段、schema、Docker/shell 输入、删除/改名等挑战。在足够代表性的历史和新变更中确认无遗漏，并独立核对 skip、数据库、容器和旅程门禁后，再审查是否允许候选范围影响放行。CI 激活、完整运行采样及是否收窄门禁均未在本阶段完成。


## 只读 CI 归档比较（第二小阶段）

`verify:shadow:compare` 不启动任何测试、不改 CI、不发放行资格。实际归档回放确认：run `37914531669` 的全量验证对应 `2c59ab99` 且取消；成功的 `34abb813` run 是补构建，其 checkout 也不是该工具提交本身。它们不能拼成当前 `4f6212eb` 的完整测试通过证明。

```bash
npm run verify:shadow:compare -- --run /path/run.json --log /path/job.log --target /path/target.json
# 有可信采集的独立清单、候选和逐测试制品后才追加：
# --log-binding /path/log-source.json --inventory /path/inventory.json --selection /path/selection.json --artifacts /path/artifacts.json
```

本比较器只支持历史单 job 运行；当前四组 CI 运行会返回 `inconclusive`，不能用于当前 CI 的全量覆盖证明。多 job 缺少逐 job 日志绑定协议，统一判缺证，即使结果分片看似齐全也不例外。所有参数都是只读输入文件，输出为 JSON（直接使用 node 入口可避免 npm 的命令提示前缀）。退出码 2 为 `inconclusive`，1 为 `missed-failure`，0 为 `no-missed-failure-observed`。**0 也不是 CI/发布通过**：即使候选选中了全部失败测试，仍可能是“未观察到遗漏”而全量失败。始终 `eligibleForGate: false`。

输入契约：

- `target`：完整 40 位 `sha` 和 `environment`，环境必须明确 `node`、`npm`、`image`、`imageVersion`、`arch`。这是本次比较的预期环境，不能默认用本机版本填充缺失 CI 字段。
- `run`：归档 GitHub run 元数据，包括 `headSha`、`url`、`status`、`conclusion`、`jobs`；还要求采集时保留实际 `runAttempt`。旧归档没有此字段时保持缺证，不默认 attempt=1。文本 checkout SHA 和运行环境必须与 target/run 一致；只打印 dry-run 全量计划不算实际执行。
- `log-binding`：可信归档时产生的 `schema: trada-ci-log-source/v1` 封装，包含 `runUrl`、`runAttempt`、`jobId`、原始日志字节 SHA-256 `digest` 以及 run 元数据的规范化 `metadataDigest`。不能事后为缺字段的旧日志补一个猜测的 attempt。
- `inventory`：`schema: trada-test-inventory/v1`、`sha`、`environment`、`shards`。每片包含唯一 `id`、对应 GitHub job 的 `jobId`（`databaseId`）、`runner: vitest-json`、该次运行的绝对 workspace `root`、独立枚举的 `tests`。测试 ID 为 `JSON.stringify([shardId, workspaceRelativeFile, assertion.fullName])`；重名重复 ID 拒绝。清单必须从独立测试发现阶段产生，不能从已经返回的结果倒推“完整”。
- `selection`：`schema: trada-test-selection/v1`、同一 `sha`/`environment`、`inventoryDigest`、显式 `ids`。命令名称不能替代测试 ID。
- `artifacts`：数组，每片必须且只能一个制品，包含 `shardId`、`jobId`、`sha`、`environment`、`runUrl`、`runAttempt`、`inventoryDigest`、`digest` 和原始 Vitest JSON `report`。digest 使用工具导出的 `evidenceDigest`，对对象键递归排序后的 JSON 做 SHA-256；它绑定内容，不能证明来源可信。

适配字段依据当前安装的 Vitest reporter `JsonTestResults` / `JsonAssertionResult` 声明：读取 `testResults[].name`、`assertionResults[].fullName/status` 和 passed/failed/pending/todo/total 计数。每片结果必须与独立清单完全一致，全部 run jobs 都必须有对应分片与可解释结果，再比较候选外失败；缺片、重片、缺测试、重复、计数矛盾、越出 workspace、hook 失败未映射（非空 suite.message）、日志中失败无法绑定到稳定 ID、skip/pending/todo/cancel、SHA/环境/run attempt 不一致均为缺证。未支持的 runner 同样缺证。

文本日志只提供带原行号的失败线索，标记 `unbound-log-observation`，不生成假的稳定 ID，也不因文本没有失败就认定完整。实际日志及元数据的摘要用于核对只读输入，不能代替 GitHub 可信下载链、同 attempt 制品归档和独立清单的来源保证。

当前状态：只有真实历史日志缺证回放，以及明确标记 synthetic 的完整/异常 Vitest schema 挑战；没有伪造真实全量制品。下一步最小缺口是：可信采集日志 source envelope、run attempt 与完整性元数据、独立测试清单、同 SHA/环境的全量逐测试 JSON，以及 Node runner 的稳定文件/标题结果适配。现有 workflow 不产生这些制品，本阶段没有修改它；在协调窗口内获取真实证据之前，不推进 gate 接入或范围缩减。


## 最小本地采集入口（最终门禁准备）

```bash
npm run verify:collect -- --out /tmp/trada-final-plan-unique
# 仅在获得重测试窗口、准备隔离依赖和数据源后执行一次最终内容：
npm run verify:collect -- --out /tmp/trada-final-run-unique --run
```

输出目录必须位于仓库外且尚不存在；不自动覆盖、续跑或复用旧 SHA。默认只记录计划。实际采集始终执行原样 `npm run verify:full`，保留全部测试、lint、build 和 npm pre/post hooks。命令顺序只由根 `package.json` 定义，采集器不再复制聚合脚本或维护第二套阶段展开清单。整体日志保留完整输出，`npm-timings.jsonl` 继续记录内部 npm 阶段的开始、结束和退出码；失败与未完成仍如实记录。这里不改变 CI。

`source-before.json` / `source-after.json` 哈希 Git 跟踪文件及未忽略的未跟踪文件，包含路径、可执行位、大小、内容 SHA-256 和总 `sourceId`。`baseHead` 只是来源提交；dirty 时 `committedSha: null`，不能把未提交候选当成该 HEAD 已验证。前后内容或 HEAD 变化使本轮失败。忽略的依赖、构建产物和外部数据库不在源码哈希内，需另行记录依赖准备和真实运行门禁；前后哈希不能证明执行期间从未有改动后还原。

本轮专用 PATH launcher 只在任务子进程内附加 Node/Vitest 报告；普通 node 命令与测试内部子进程直接 exec 原二进制，保留 PID 与信号清理语义，不额外套进程。原测试/退出码保留，命令行已有自定义 reporter 时不重写，记录 captureGap。本轮只适用于已审查没有自定义 config.test.reporters 的现有配置；配置出现自定义 reporter 时应先停止注入评审，不能覆盖它。Node 输出原始逐测试事件与 observed-inventory，后者明确为 execution-observed、independent=false、complete=false。Vitest 只执行原测试一次，保存原 JSON 结果并派生 execution-observed 清单，independent=false、complete=false；不前置 `list` 导入测试模块，避免顶层副作用影响权威执行。独立发现须另在隔离流程验证。直接 `process.execPath` 启动的子测试、已有特殊 reporter、动态 Node 发现仍是已知采集缺口，因此这些产物目前不是自动影子选择放行证据。

任务子进程会清除父测试 worker 的 NODE_TEST_CONTEXT/VITEST 标记再启动新验证会话，避免 Node 将显式 --test 误当 worker 而漏执行。取消只向本次创建的进程组转发，不停止别的会话。`artifacts.json` 将阶段日志、发现清单和结果的内容哈希绑定到 sourceId/本机环境；不伪造 GitHub run、attempt、runner image 或来源签名。

`collection.json` 的 full-commands-passed 只表示已列出的完整命令成功且输入前后稳定。skip/todo、缺 reporter、Node 独立清单、真实数据库/容器/UX 门禁仍需逐项判断，不能因此说所有验收完成。完整源状态只能采一次最终版本；失败或后续修复后按实际输入和受影响范围另行安排，不把旧版本耗时和结果混入新候选。
