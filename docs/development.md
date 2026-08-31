# Trada 开发规范

本文是开发者与 coding agent 共用的日常工作入口。它只定义工作流和完成标准，不复制领域规则、UI 细节或生产 runbook。

## 规范层级

发生表述冲突时，按以下顺序判断：

1. `AGENTS.md`：仓库硬约束、数据安全、权限边界、提交与部署授权。
2. 目标应用 README 与领域文档：应用行为和领域不变量。
3. `docs/ui/trada-ui-design-system.md`：所有当前和未来 Trada 前端的 UI 唯一规范。
4. `frontend/packages/ui/README.md`：`@trada/ui` 的包边界、公开入口和维护方式。
5. `docs/checklists/`：Review 与回归执行清单，不定义新规则。

审计报告、实施计划、执行台账和 release handoff 只记录历史证据，不能覆盖上述当前规范。

## 标准工作流

1. **Grounding**：读取根 README、目标应用 README/package.json、相关领域文档、测试和当前实现；用 `git status --short` 保留用户已有改动。
2. **Scope**：明确目标应用、共享层、数据边界、权限边界以及是否需要前端入口。不要因文件相似就上移共享模块。
3. **Implement**：保持改动小而聚焦；复用现有目录、命名、错误处理和测试方式。共享 UI 变更先确认授权，并检查全部 runtime-enabled 前端。
4. **Verify**：先跑聚焦测试，再按影响范围跑 lint、build、架构与边界门禁。环境限制与产品回归要分开记录。
5. **Run locally**：按 `AGENTS.md` 的「本地可验收交付」启动受影响服务，在安全隔离的本地开发数据源中准备幂等示例数据，并实际检查本次改动的关键流程。
6. **Deliver**：保持本地服务运行并报告访问地址、示例数据/账号、准备与清理方式、验证证据和未覆盖风险。提交、push、部署是三个不同授权动作；commit 不会触发或授权生产部署。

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

使用标准入口避免误跑根级全仓命令：

```bash
npm run verify:app -- richer        # 明确验证单个 App 的前后端
npm run verify:affected             # 根据当前 Git diff 自动选择最小安全范围
npm run verify:affected -- --dry-run # 只查看判定结果和计划命令
npm run verify:full                 # 显式运行完整 test + lint + build
npm run deploy:production -- --confirm-production-head "$(git rev-parse HEAD)" # 仅明确授权的生产发布
```

`verify:affected` 以 App manifest 的 workspace 归属为依据：单 App 或多个独立 App 只验证命中的 App；`@trada/ui` 扩大到全部前端；FormDesk domain 只扩大到 FormDesk；共享 package、Platform/PassAuth、根依赖与工具链、部署设施及未知路径 fail closed 到全仓。显式 `verify:app` 只证明指定 App 已验证，不能覆盖同一工作区内其它未提交改动的交付结论。

App 的 `build` 是可独立调用的完整接口，会先构建自身依赖的共享 package；根级 `build:web`、`build:api` 和 `build:workspaces` 会统一准备共享 package，再通过各 App 的 `build:workspace` 只编译当前 workspace，避免在一次聚合构建中重复编译相同依赖。`build:workspace` 有“共享依赖已经构建”的前置条件，只供根级聚合任务和受控构建工具调用，日常单 App 构建仍使用 `npm run build`。

## 提交、CI 与生产发布

commit、push、部署彼此独立，commit 不会触发或授权生产部署。只有用户明确授权生产发布时，才可运行唯一正式入口：

```bash
npm run deploy:production -- --confirm-production-head "$(git rev-parse HEAD)"
```

该 launcher 在读取私有部署环境或发起网络操作前，要求确认值与完整当前 `HEAD` 完全一致；它会归档确认提交、校验 launcher/controller 字节，并在传输前再次检查 `HEAD`。这既避免意外部署，也使实际发布版本可复现、可审计。既有的备份、锁、回滚、schema 预检和健康检查继续生效，不能用 commit 或 CI 成功替代。

`.github/workflows/verify.yml` 定义 PR 验证：它以最小权限，针对精确 PR base 执行 `verify:affected`，且从不部署。该定义必须推送到 GitHub 后才会运行；在 GitHub 配置对应分支保护之前，它不是强制合并门禁。

## Definition of Done

- 行为、接口、权限、数据和 UI 边界与现有架构一致。
- Medium 及以上修复有可重复回归测试；新增行为有对应测试或明确验证证据。
- 新增后端能力已判断 required field、workflow action、permission、error code、async job 是否需要前端入口；无需入口时记录明确豁免原因。
- 没有提交密钥、生产环境、数据库、备份、上传文件或本地会话产物。
- 文档描述当前事实；计划和历史结论有明确状态，不与当前规范并列冒充 source of truth。
- 存在可运行入口时，受影响的本地服务已启动，安全的示例数据已准备，关键流程已实际检查，并已提供可直接验收的地址和说明；无法完成时明确标记为阻塞而不是完整交付。
- 最终交付列出已运行和未运行的验证；未获授权时不 commit、不 push、不部署。

## 快速入口

- UI 规范与例外：[Trada UI 设计系统](ui/trada-ui-design-system.md)
- UI 文档地图：[UI 文档索引](ui/README.md)
- 架构边界：[Dependency Boundaries](architecture/dependency-boundaries.md)
- 认证边界：[Auth Boundaries](architecture/auth-boundaries.md)
- Stoka 规则：[Stoka Rules](domain/stoka-rules.md)
- Richer 规则：[Richer Rules](domain/richer-rules.md)
- PR Review：[PR Review Checklist](checklists/PR_REVIEW_CHECKLIST.md)
- 回归：[Regression Checklist](checklists/REGRESSION_CHECKLIST.md)
