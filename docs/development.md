# Trada 开发规范

本文是开发者与 coding agent 共用的日常工作入口，定义工作流和完成标准，不复制领域规则、UI 细节或生产 runbook。

## 规范层级

发生表述冲突时，按以下顺序判断：

1. `AGENTS.md`：仓库硬约束、数据安全、权限边界与交付约定；当前用户明确约定优先。
2. 目标应用 README 与领域文档：应用行为和领域不变量。
3. `docs/ui/trada-ui-design-system.md`：所有当前和未来 Trada 前端的 UI 唯一规范。
4. `trada/design-system/README.md`：`@trada/ui` 的包边界、公开入口和维护方式。

计划、审计和执行报告按 [AGENTS.md](../AGENTS.md) 约定存放，变更过程从 Git 追溯。

## 标准工作流

1. **Grounding**：核对工作区与已有服务，读取相关领域文档和当前实现；用 `git status --short` 核对并保留已有改动。
2. **Scope**：明确目标应用、共享层、数据边界、权限边界以及是否需要前端入口；不因文件相似就上移共享模块。
3. **Implement**：保持改动小而聚焦，复用现有目录、命名、错误处理和测试方式。
4. **Verify**：按 `AGENTS.md` 的风险分级验证，分开记录环境限制与产品问题。
5. **Run locally**：涉及用户可见流程或后端行为时，按 `AGENTS.md` 在本地走通关键流程。
6. **Deliver**：报告已运行和未运行的验证、访问方式和未覆盖风险，按授权范围交付。

## 变更范围与最小验证

| 变更范围 | 最小验证 |
|---|---|
| 纯文档 | 链接/路径检查、`git diff --check` |
| 单应用 | 目标应用聚焦测试 + `lint` 或 `build`，按风险补齐另一项 |
| `@trada/ui` 或跨应用 UI | 实际消费者的 test/lint/build |
| 跨应用/共享 package/架构 | 按依赖关系运行受影响的 test/lint/build |
| 数据迁移、seed、财务、库存、权限、认证 | 对应回归测试 + 服务端校验/事务/越权检查；严格遵守 `AGENTS.md` 数据安全硬约束 |
| 部署或生产配置 | 对应 ops 测试、备份/回滚准备、部署后健康与受保护路由验证 |

自动化测试之外，涉及用户可见流程、权限或布局的改动需做登录态、权限与关键路径验收。

验证半径跟随依赖和风险，单 App 高风险改动应加强该 App 内部的迁移、事务、权限和回归验证。目录边界与 manifest 一致性通过 `npm run check:architecture` 显式执行。

本机多会话并行工作时，启动大范围测试或构建前先确认系统负载，避免叠加多套重负载任务，也不要终止其他任务。

本地验证入口：

```bash
npm run verify                         # 检查工作区相对 HEAD 的改动
npm run verify -- --full                # 显式全库检查，仅在确有需要时运行
npm run verify:release -- --base HEAD~1 # 发布前：受影响检查入口
npm run verify:affected -- --base HEAD~1 # 对基线以来的变更做增量验证
node trada/tooling/scripts/verify.mjs --base HEAD~1 --json # 查看计划
```

增量验证按工作区及实际消费子模块选择 lint、test 和 App 构建，仅构建所需共享依赖；未归属路径在计划的 `unmapped` 中列出，由开发者按需补充检查；纯文档不执行测试。

### 测试 Fixture 约定

- **Stoka 内存数据库**：worker 内复用已完成迁移和 seed 的初始快照，每次借用恢复基线并保持实例隔离；未 seed、模拟时钟或发生 DDL 的用例不复用。回归入口：
  ```bash
  npm --workspace ./backend/apps/stoka run test:run -- tests/fixtures/testDb.test.ts tests/integration/schema.test.ts tests/integration/seed.test.ts
  ```
  需要串行复现时加 `-- --fileParallelism=false`。
- **备份测试**：除数据库隔离外，必须显式注入任务专属系统临时目录，在关闭测试 HTTP 服务后清理，不写入 App 默认 `backups/`。
- **HTTP 路由测试**：显式监听 `127.0.0.1` 并等待 `listening` 后再交给 Supertest（共享登记器位于 `trada/tooling/test-fixtures/http-server.mjs`），避免隐式 `listen(0)` 在 IPv6/IPv4 间产生端口冲突。
- **验证工具或 fixture 改动**：验收对象为 CLI 计划、故障退出与隔离测试，无需启动未改动的业务 App。

### 依赖安装

新增或更新依赖使用真实 `npm ci` 和受影响验证；涉及 Linux 原生依赖时在目标 Linux/Node 环境验证安装。CI 安装一次，不自动重写 lockfile，也不使用 `--force` 或跳过可选依赖。

## 版本追溯

构建保留版本号、完整 Git 提交号、提交时间和工作区指纹。

`trada/foundation/shared/releaseVersionPolicy.json` 保存平台与各子应用的版本身份基线及路径归属。主线提交按语义化版本（`X.Y.Z`）自动演进：`feat` / `feat(...)` 递增次版本并清零末位，修复/优化/重构递增修订末位，破坏性变更（`!:` 或 `BREAKING CHANGE:`）递增主版本；共享模块按消费关系仅联动实际消费它的子应用，纯文档、测试及发布/运维脚本不跳号。未提交改动标记“开发”。版本号用于代码身份追溯，部署范围按实际源码变化计算。

侧栏显示版本号，悬停可核对完整提交和时间。正式构建的 `release-metadata.json` 保留当前构建和 App 身份；无 Git 构建校验 `.trada-release.json` 的完整性和目标提交。

## 提交与生产发布

Trada 以本机主线（`/Users/junyu/DevProjects/Trada`）为准，更新完本机直接推送部署到生产服务器。授权与提交流程见 [AGENTS](../AGENTS.md#git--提交约定)。已通过 `verify:affected` 验证的主线提交上线时不重复跑全套本地测试；发布前跑 `npm run deploy:status` 和 `npm run deploy:plan`，操作卡见 [发布 Quickstart](runbooks/release-quickstart.md)，范围分流与故障恢复见 [按范围发布](runbooks/scoped-release.md)。生产发布仍须完成备份、真实表结构/迁移/权限门禁、线上版本与业务验收。

## Definition of Done

- 行为、接口、权限、数据和 UI 边界与现有架构一致。
- 数据、金额、权限、认证类修复有回归测试。
- 新增后端能力需要用户操作时，提供对应前端入口。
- 没有提交密钥、生产环境、数据库、备份、上传文件或本地会话产物。
- 文档描述当前真实状态。
- 需要本地验收的改动已按 `AGENTS.md` 走通关键流程；无法完成时明确标记为阻塞。
- 最终交付列出已运行和未运行的验证；未获授权时不 push、不部署。

## 快速入口

- UI 规范与例外：[Trada UI 设计系统](../docs/ui/trada-ui-design-system.md)
- UI 文档地图：[UI 文档索引](ui/README.md)
- 架构边界：[Dependency Boundaries](architecture/dependency-boundaries.md)
- 认证边界：[Auth Boundaries](architecture/auth-boundaries.md)
- Stoka 规则：[Stoka Rules](domain/stoka-rules.md)
- Richer 规则：[Richer Rules](domain/richer-rules.md)
