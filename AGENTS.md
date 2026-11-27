# Agent 工作指南

Trada 的 agent 约定唯一来源。这里只放**保护数据和生产**的硬约束与入口；UI、业务、发布细节在对应专题文档里，不在这里复制。

## 项目概览

Trada 是多 App 统一工作区：PassAuth、FormDesk、Stoka、Seal、Expenses、Richer、Calculator、Folio、Buttercheck、Label、Pacta。每个 App 有独立前端、后端、数据库、权限和备份，共用 PassAuth 登录壳层。

App 身份、端口、路径和生命周期以 `trada/foundation/shared/src/app-manifest.json` 为唯一机器来源（`runtimeEnabled` 表示在运行）。

技术栈：Node >= 22.16、TypeScript、React 19 + Vite、Express 5、Drizzle、Vitest、lucide-react。Folio / Richer / Stoka / Pacta（及 FormDesk 主档只读）共用 Core PostgreSQL（按 schema 隔离），其余应用各自独立 SQLite（Buttercheck 业务态仅存会话内存）。

## 文档入口

| 任务 | 文档 |
|---|---|
| 业务词典、应用定名与禁用旧词 | [CONTEXT.md](CONTEXT.md) |
| 日常开发、验证、完成标准 | [docs/development.md](docs/development.md) |
| 目录与运行时地图 | [docs/architecture/current-repo-map.md](docs/architecture/current-repo-map.md) |
| 认证、账号、跨 App 身份 | [docs/architecture/auth-boundaries.md](docs/architecture/auth-boundaries.md) |
| UI 与壳层规范 | [DESIGN.md](DESIGN.md)（硬约束速查）、[docs/ui/trada-ui-design-system.md](docs/ui/trada-ui-design-system.md)（完整规范） |
| 核心业务规则（Stoka / Pacta / Richer） | [stoka-rules](docs/domain/stoka-rules.md)、[Pacta 说明](backend/apps/pacta/README.md)、[richer-rules](docs/domain/richer-rules.md) |
| 发布、回滚、备份 | [docs/runbooks/release-quickstart.md](docs/runbooks/release-quickstart.md) |
| 全部文档索引 | [docs/README.md](docs/README.md) |

## 硬约束（违反会损坏数据或生产）

**数据与权限隔离**
- 各 App 的数据（独立 SQLite 或 Core PG 独立 schema）、上传、备份、日志和业务权限严格隔离；跨 App 交互除 Core PG 经由 `@trada/core-db` 的显式只读/同库事务契约外，均走明确 HTTP 契约。
- PassAuth 只存共享账号、密码哈希、状态、两档系统身份（系统管理员/普通用户）、模块 grant、岗位模板/汇报树和会话；细分业务权限持久化与服务端校验归各 App（已去子软件内固定角色）。`authUserId` 是跨 App 身份桥。
- 共享层（`trada/foundation/*`、`trada/design-system/`、`packages/*`）不放业务数据、业务权限、凭据或生产配置。

**迁移、seed、备份**
- 迁移默认只增不删；删列/表、`delete`/`truncate`、重写历史数据先说明影响并取得一次人工确认；不可逆迁移和权限变更同样只确认一次，不要求签名或审查回执。不改已应用的迁移文件。
- seed 只补缺失数据，已有数据跳过，不覆盖用户维护的值（Stoka 每次启动都会重跑 seed）。
- SQLite 在线备份只用 `.backup` / `db.backup()`，不裸复制主文件；Postgres 备份在单个快照事务内读取。恢复前先做 pre-restore 备份。

**后端**
- 鉴权、RBAC、IDOR 校验在服务端强制；前端隐藏按钮不算鉴权。
- 财务、库存、计划、月结类写入在后端校验输入，多表写入用事务；锁账期间拒绝历史写入。
- 金额、状态、权限的口径在数据库、API 与界面三层保持一致；改其中一层时同步核对另两层。
- 成本、价格、利润、提成、密码、token 不进入普通响应、导出或审计明文。
- 生产拒绝默认/占位/弱密钥；生产 cookie 必须 `Secure`。

**前端**
- 会话令牌只走 httpOnly cookie，不写 `localStorage` / `sessionStorage`。
- API 错误如实展示，不做假成功；不用 `eval` / `new Function`。

**仓库与生产**
- 不提交密码、token、密钥、真实 `.env`、证书、数据库、备份、日志或上传文件。
- 不手改 `dist/`、`dist-server/`。
- 不删除生产上的 Folio journal、维护门、部署锁或 pending 标记；发布失败保留现场，不把部分完成说成成功。

### Git / 提交约定
- 提交信息用英文祈使句。
- 本地提交无需单独授权；用户说“合并”即包含提交和合并；push 与生产部署按用户明确授权的范围执行；同次授权不重复确认。发布前跑 `npm run deploy:status` 和 `npm run deploy:plan`，按 plan 执行；plan 报 blocked 时先处理原因。
- 不自行 pull、建 PR、强推或删分支。修改 Nginx 或共享服务器资源前先确认；任务已授权的部署脚本治理直接实施。服务器信息在仓库外：`/Users/junyu/DevProjects/SC Server Info/`。

## 工作方式

- 改动小而聚焦，不顺手重构无关代码，不覆盖他人未提交的改动。
- 修 bug 先复现；涉及数据、金额、权限、认证的修复补最小回归测试；其余修复按实际风险决定，不为纯文档、样式或工具清理新增测试。
- 同类 UI 用共享 `@trada/ui` 组件，不在各 App 重造；细则见 UI 规范。
- 验证按风险分级：开发中跑受影响 App 的相关测试；共享包、认证、根依赖改动跑 `npm run verify:affected -- --base <sha>`；普通上线同样只跑受影响检查，不因共享代码、依赖或未知路径自动扩大范围；`verify:release -- --base <sha>` 是同一入口。纯文档、样式微调只核对改动结果。
- 文档写当前真实状态；计划、执行报告、审计不进仓库（放 PR 描述或私有目录），完成后靠 git 历史追溯。

## 本地可验收交付

- 改动影响用户可见流程或后端行为时，本地启动受影响 App，用隔离的本地数据源和幂等示例数据走通关键流程，交付时给出访问地址和示例账号/数据。纯文档、样式微调、测试与工具改动不需要。
- 验收后停止本任务启动的服务（用户要求继续预览除外），保留数据与备份；不停止其他任务的服务。

## 规则治理（防止规则自我膨胀）

- **加一条就要减一条或写明退役条件。** 新增规则、门禁、守卫测试、发布前检查时，必须同时删除被它取代的旧机制，或在规则旁写明何时可以删除（如"Folio 切换完成后删除"）。
- **测试只测代码行为，不测文档措辞。** 不写读取 md 并断言文字的测试。
- **一次性工具用完即删。** 迁移、切换、回填脚本在生产完成后删除，连同其测试和门禁；需要时从 git 历史恢复。
- **事故的修复是修代码，不是加流程。** 只有当同类问题重复出现且无法用代码/类型/测试防住时，才新增流程类规则。
- 本文件保持在约 100 行以内；超出时先删再加。

## 常用命令

```bash
npm run dev:<app>          # platform / formdesk / stoka / seal / expenses / richer / calculator / folio / buttercheck / label / pacta
npm run test / lint / build
npm run verify:affected -- --base <sha>  # 按改动范围验证
npm run verify:release                   # 发布前：受影响验证，传 -- --base <sha>
npm run check:boundaries
npm run deploy:status      # 只读：生产状态
npm run deploy:plan        # 只读：发布范围与建议命令
```
