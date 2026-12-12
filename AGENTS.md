# Agent 工作指南

Trada 多 App 统一工作区（PassAuth、FormDesk、Stoka、Seal、Expenses、Richer、Folio、Label、Pacta）；端口、路径与运行状态以 `trada/foundation/shared/src/app-manifest.json` 为唯一机器来源。技术栈：Node >= 22.16、TypeScript、React 19 + Vite、Express 5、Drizzle、Vitest、lucide-react。Folio / Richer / Stoka / Pacta 共用 Core PostgreSQL（按 schema 隔离），其余各自独立 SQLite。

## 文档入口（按需读取）

- 业务词典、定名与三层边界：[CONTEXT.md](CONTEXT.md)
- UI 判断核与例外登记：[DESIGN.md](DESIGN.md)、[docs/ui/trada-ui-design-system.md](docs/ui/trada-ui-design-system.md)、[trada/design-system/llms.txt](trada/design-system/llms.txt)
- 认证与权限边界：[docs/architecture/auth-boundaries.md](docs/architecture/auth-boundaries.md)
- 单应用业务规则：`docs/domain/<app>-rules.md`（按所改应用读取）
- 发布、回滚与运维手册：[docs/runbooks/release-quickstart.md](docs/runbooks/release-quickstart.md)、[docs/README.md](docs/README.md)
- 共享陷阱记忆：[trada-traps.md](.ai-memory/trada-traps.md)（跨 worktree 统一读主仓路径；现行代码胜过记忆，历史授权不可复用）

## 硬约束（违反会损坏数据或生产）

- **数据与权限隔离**：各 App 的数据、上传、备份、日志与细分业务权限严格隔离；跨 App 除 Core PG 经 `@trada/core-db/*` 受控子路径（由 `check:boundaries` 锁死消费方）外均走明确 HTTP 契约。PassAuth 仅存共享账号、会话、两档系统身份（系统管理员/普通用户）、模块 grant、岗位模板与汇报树（`subordinateAccountIds`，表/列由 `schemaWhitelist.test.ts` 锁死）；`authUserId` 为跨 App 身份桥。共享层不放业务数据、业务权限、凭据或生产配置。
- **鉴权、IDOR、锁账与脱敏**：服务端强制校验细分 capability 权限（禁硬编码退役固定角色）与本人 + `subordinateAccountIds` 汇报树防 IDOR，遵守 PassAuth 只读模拟拒写；财务/库存/计划/月结多表写入用事务，锁账期间拒绝改写历史事实。金额强带 ISO 币种且严禁跨币种直接相加；缺失/未知值（`null`）严禁静默当作 `0` 显示、存储或纳入汇总；数据库/API/界面与导出同口径；成本、单价、总额、税额、毛利、提成、密码与 token 严禁进入 Pacta 履约响应、普通导出或审计明文。
- **迁移、seed、备份与生产护城河**：迁移默认只增不删；删列/表、`delete`/`truncate`、重写历史数据、不可逆迁移与权限变更前须先说明影响并取得一次确认（历史 `drizzle/0*.sql` 防篡改与破坏性 DDL 标红由 `check:architecture` 与 `deploy:plan` 强制）。seed 只补缺不覆写；SQLite 在线备份走 `.backup`/`db.backup()`，PG 备份走单快照事务，恢复前先做 pre-restore 备份。生产拒绝弱密钥与非 `Secure` cookie；不手改 `dist/`、`dist-server/`、维护门或部署锁；发布失败保留现场并如实报告。
- **Git 与发布授权**：提交信息用英文祈使句；本机主线位于 `/Users/junyu/DevProjects/Trada`。本地提交、合入、远端推送与生产发布分别按本单授权执行；获授权发布先跑 `npm run deploy:status` 与 `npm run deploy:plan` 并严格按 plan 执行。不自行 pull、强推或删分支；改 Nginx 或共享服务器资源前先确认（服务器资料位于仓库外 `/Users/junyu/DevProjects/SC Server Info/`）。

## 工作方式与规则治理

- 改动小而聚焦；修 bug 先复现，涉数据/金额/权限/认证补最小回归测试；同类 UI 复用 `@trada/ui`；改动影响可见流程或后端行为时做本地隔离验收并停掉本任务所启服务。
- **活文档随改同步边界**：纯修 Bug、样式微调、补测试与内部重构不改文档；改业务规则/口径/契约顺手同步 `docs/domain/<app>-rules.md`（涉定名同步 `CONTEXT.md`），改共享 UI/权限/发布同步对应活文档；计划、执行报告与审计不进仓库，仅留对话或 `/Users/junyu/DevProjects/Trada-Docs-Archive/`。
- **规则治理**：加一条就要减一条或写明退役条件；测试只测代码行为不测文档措辞；一次性迁移工具用完即删；事故优先修代码/补门禁而非堆散文。

## 常用命令

```bash
npm run dev:<app>                        # platform/formdesk/stoka/seal/expenses/richer/folio/label/pacta
npm run verify:affected -- --base <sha>  # 按改动范围验证（verify:release 同一入口）
npm run check:boundaries && npm run check:architecture && npm run lint
npm run deploy:status && npm run deploy:plan  # 只读：生产状态与发布建议
```
