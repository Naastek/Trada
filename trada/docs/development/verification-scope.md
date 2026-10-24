# 按影响范围组合验证

`npm run verify:affected` 根据基线提交与当前工作区的差异生成验证计划。候选归属层对业务 App、前后端、运维工具和原型分别判断，再合并检查；命中一个运维脚本不再直接等同于七应用 test、lint、build。生产部署范围由发布器另行计算，本工具不授权或执行生产切换。

## 查看与执行

```bash
npm run verify:affected -- --dry-run
node trada/tooling/scripts/verify-affected.mjs --base <基线提交> --json
node trada/tooling/scripts/verify-affected.mjs --base <基线提交> --json --explain
npm run verify:affected -- --base <基线提交>
```

默认 JSON 只描述实际计划；显式 `--explain` 才额外返回 `candidateScope`、依赖见证和风险诊断。默认入口只判断纯文档或 full，不为全量执行预先构建候选依赖图。没有经审查的运行时闭包登记，非文档输入（含测试、工具、依赖和原型）一律 full；下表不能作为排除检查的证明。已知 HTTP/事件见证只解释义务，不是完整依赖图。纯文档沿用既有策略；显式 `verify:app` 是开发诊断检查点，输出 `releaseCoverageEstablished: false`。

`--json` 隐含 dry-run，输出已解析的基线 SHA、原始变更文件、实际范围及命令数组；应用归属、检查组和候选判定原因仅在 `--explain` 中提供，不执行检查。默认基线为 `HEAD`，包含暂存、未暂存、删除及未跟踪文件；重命名按旧路径删除与新路径增加处理。提交后必须明确指定实际基线，干净工作区不代表新提交已经验证。多个任务共享工作区时，判定覆盖工作区全部变化，不按任务名或最近一个提交擅自缩小。

## 候选归属矩阵（不是当前有效执行范围）

| 输入 | 检查计划 |
| --- | --- |
| 业务前端源码、测试或应用配置 | 对应前端 test/lint/build |
| 业务后端源码、测试、迁移或应用配置 | 对应 App 前后端 test/lint/build；迁移、数据安全与本地验收继续遵守应用契约 |
| FormDesk domain | domain 专项及 FormDesk 两端 |
| 共享 UI | 架构门禁、全部前端、同批变化的业务后端及存在的已登记原型 |
| 已登记发布工具 | ops 组：架构门禁和 `test:ops:core`，与业务 App 检查取并集 |
| 已登记验证工具、PR 验证工作流 | tooling 组：架构门禁（包含工具回归）、存在的已登记原型 |
| 根测试命令 `test:ops:core`、`test:ops:frontend`、`test:ops:app` | ops 组及根配置分析 |
| 根测试命令 `test:tooling` | tooling 组及根配置分析 |
| npm v3 锁文件 | 比较依赖解析变化，传递到前后两版图中所有消费者；保留 tooling 门禁 |
| 已登记原型 | 独立 Vite 构建，产物使用本次临时目录，完成或失败后清理 |
| Markdown 文档 | diff 空白检查；规范类文档追加文案护栏；人工核对链接与命令 |
| PassAuth 自有源码、共享 package、全局构建/安装命令、根工具链、运维配置或未知路径 | full；仍追加原型与本轮变化的独立容器 fixture |

`ops` 沿用当前完整运维测试入口，包括备份、回滚、发布编排、账号删除专项和必要构建准备；它仍可能构建 Seal 或 PassAuth 等测试前置依赖，不能将“没有跑全部 App 业务套件”理解成“只启动两个命令”。容器用例沿用原环境开关，未启用会明确 skip，不算真实 Docker 验收。

共享 UI 和全量配置变更需要重建存在的已登记原型，因为原型消费共享 UI 与根依赖。当前登记 `docs/prototypes/user-guide`；原型作为开发工具独立验收，不因此成为生产应用或获得发布入口。

## 锁文件与根配置

`verification-dependencies.mjs` 只处理 npm lockfile v3。它比较 `packages` 条目的完整解析信息（包括版本、integrity、依赖及 link），分别追踪 base 与当前版本的 workspace 消费者，覆盖依赖新增、删除、提升到根目录、嵌套版本及传递依赖。变更一个 App 独占的依赖，例如 Stoka 的 ECharts，可只扩大到该 App；共享依赖仍扩大到所有消费者。

以下情况保持 full：根依赖或其传递依赖变化、engines/overrides/workspaces 等全局配置变化、根锁条目变化、无法解析的锁文件、必要依赖解析失败或任一变化条目没有归属。已归属条目不能替其它未知条目背书。可选 peer 或平台可选依赖的正常缺失不视作解析失败。

根 `package.json` 的 scripts 单独分类，只有保留既有命令与测试顺序、追加已登记检查的变化可缩小范围；ops 子命令也检查实际内容。删除、替换、跳过测试或追加未知命令都 full。新增 ops 测试不等同于更换构建工具；未登记命令、安装生命周期和构建命令仍 full。版本、说明等元数据不独自扩大业务范围；这不改变独立的版本发布规则。

## 维护规则与验证

文件归属集中在 `trada/tooling/scripts/verification-groups.mjs`。新增工具不能简单按 `trada/tooling/scripts/**` 放行：先确认长期消费者和实际测试入口，再登记准确路径并补组合回归。未知路径默认 full，不能为了让某次 dry-run 变小而跳过它。新增原型需登记构建配置和入口文件，临时构建不得覆盖其它任务已有的预览产物。

```bash
node --test trada/tooling/scripts/verify-affected.test.mjs trada/tooling/scripts/verification-dependencies.test.mjs trada/tooling/scripts/verification-prototypes.test.mjs
npm run verify:architecture
node trada/tooling/scripts/verification-prototypes.mjs user-guide
```

验证工具的验收对象是实际 CLI、准确基线、计划组合、失败退出、隔离 fixture 和临时输出清理；无需为本次工具改动启动九个业务服务或写入业务示例数据。原型构建不启动监听服务。未修改的业务与发布工具在组合计划中保留应执行的检查，但本次范围判定器测试通过不表示共享工作区全部改动已经验证或发布。

范围分类不保存跨会话测试缓存。同轮代码、依赖和环境输入未变的通过结果可以按开发规范复用；真实数据库迁移、备份和生产验收仍需各自证据。

## 设计参考

- [Nx 受影响项目与锁文件分析](https://nx.dev/docs/features/ci-features/affected)：比较解析结果并沿消费者关系传播，不把所有锁文件变化等同于所有项目变化。
- [Sentry 文件检查分组](https://github.com/getsentry/sentry/blob/master/.github/file-filters.yml)：按检查类型维护可组合的范围。
- [dorny/paths-filter](https://github.com/dorny/paths-filter)：文件归属输出多个检查组。Trada 的本地 CLI 保留现有 manifest 和 npm workspaces，不依赖 GitHub Action 才能运行。

这些做法通过现有脚本实现，未安装 Nx、Turborepo 或新增远端缓存服务。

未来若要缩小范围，必须先证明具名路径的运行时生产者/消费者及独立测试入口，并覆盖新增、删除、重命名、动态 URL、内嵌 DDL 和漏选失败挑战；未证明或失效时仍 full。当前护栏不减用例、超时或 skip，也不将真实 PG/Docker 条件跳过算作通过。

### 固定 CI 组的补充检查

`npm run verify:ci:extras -- --base <基线提交>` 仅供已完成 full 固定组的 CI 编排使用：执行同一实际计划中除差异检查和 `verify:full` 之外的原型及变更相关 opt-in 检查，不构成独立全量证明。`--supplemental-json` 只输出该补充计划。普通开发和交付继续使用 `verify:affected` 或 `verify:full`；纯文档检查由 preflight 的普通入口执行。
