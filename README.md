# Trada

Trada 是 npm workspaces monorepo，包含 PassAuth 和 9 个业务 App，共用登录与应用切换，各自维护业务数据、权限和运行时。技术栈为 TypeScript、React、Vite、Express 和 Drizzle，要求 Node.js `>=22.16.0`。

应用身份、生命周期、源码根、后端端口和公开路径以 [App manifest](trada/foundation/shared/src/app-manifest.json) 为准。Fapiao 已退役，旧路由只保留 404 门禁与负向回归。

当前代码与近期改动见 [2026-10-27 项目状态核对](docs/development/2026-10-27-project-status.md)。该记录区分仓库实现、本地验证、GitHub CI 和生产状态；线上版本仍须独立核对。

## 应用组成

| App | 职责 | 持久化 | 源码 |
| --- | --- | --- | --- |
| PassAuth | 登录、会话、账号中心、App grant 与业务权限转发 | 独立 SQLite；业务权限留在各 App | [前端](frontend/apps/platform/) / [后端](backend/apps/platform/) |
| FormDesk | 制单、客户资料、双 A4 预览、提货单与送货单 PDF、个人签名 | 独立 SQLite 与 App 文件 | [前端](frontend/apps/formdesk/) / [后端](backend/apps/formdesk/) |
| Stoka | 全盘透视、供需匹配、计划与订单、库存与在途、发运、角色与备份 | 独立 PostgreSQL | [前端](frontend/apps/stoka/) / [后端](backend/apps/stoka/) |
| Seal | 飞书审批接收、合同预览、电子章与签名、用印归档和搜索 | 独立 SQLite 与 App 文件 | [前端](frontend/apps/seal/) / [后端](backend/apps/seal/) |
| Expenses | 发票识别与复核、报销批次、规则、飞书审批、导出与审计 | 独立 SQLite 与 App 文件 | [前端](frontend/apps/expenses/) / [后端](backend/apps/expenses/) |
| Richer | 管理会计、采购与销售条款、执行、运费、结算与利润投影 | 独立 PostgreSQL 与 App 文件 | [前端](frontend/apps/richer/) / [后端](backend/apps/richer/) |
| Calculator | 盈利测算与按账号保存的命名记录 | 独立 SQLite | [前端](frontend/apps/calculator/) / [后端](backend/apps/calculator/) |
| Folio | 共同资料、来源映射、历史版本、校验与业务 App 投影 | 独立 SQLite | [前端](frontend/apps/folio/) / [后端](backend/apps/folio/) |
| Buttercheck（为了黄油！） | 临时送货资料识别、证据查看与核对 | 任务材料仅在已认证会话内存；权限覆盖与审计独立 SQLite | [前端](frontend/apps/buttercheck/) / [后端](backend/apps/buttercheck/) |
| Label | 样品标签模板、Folio 主体与联系人只读目录、A4 编辑与打印 | 独立 SQLite，模板按账号隔离 | [前端](frontend/apps/label/) / [后端](backend/apps/label/) |

普通账号通过 PassAuth `module_grants` 显式开通业务 App，新账号默认不开通。平台管理员可访问全部 App，并在各 App 内按管理员生效；账号、会话和强制改密门禁仍然适用。FormDesk、Stoka、Seal、Richer 保留本地业务 profile；Expenses、Calculator、Folio、Buttercheck、Label 从 PassAuth 派生身份，不创建本地 profile。这五个 App 的用户功能权限由各 App 自有表保存，PassAuth 提供独立编辑入口；未设置覆盖时保留原有能力。

共同资料已确定在 Folio 新增、编辑，业务 App 取用，飞书只接收单向备份。primary 装配支持本地验收及受持久许可约束的正式切换；原 read-model 历史保留，正式切换须核对资料、附件和映射并走专用发布入口。联系人与各 App 本地业务职责保留。详见 [正式资料与单向备份契约](docs/product/master-data-center/FOLIO_PRIMARY_CONTRACT.md)。

## 文档导航

| 要做的事 | 入口 |
| --- | --- |
| 了解当前代码状态、近期整合与未验证项 | [项目状态核对](docs/development/2026-10-27-project-status.md) |
| 开发、验证、完成交付 | [开发规范](trada/docs/development.md)、[Agent 硬约束](AGENTS.md) |
| 查找全部当前规范 | [文档索引](trada/docs/README.md) |
| 理解目录、依赖和运行边界 | [仓库地图](trada/docs/architecture/current-repo-map.md)、[公共层](trada/README.md) |
| 认证、账号中心、跨 App 身份 | [认证边界](trada/docs/architecture/auth-boundaries.md) |
| UI、表单、表格、状态与新 App 接入 | [UI 唯一规范](trada/docs/ui/trada-ui-design-system.md)、[UI 包契约](trada/design-system/README.md) |
| Stoka 业务与操作 | [领域规则](docs/domain/stoka-rules.md)、[用户说明](docs/user/stoka-user-guide.md) |
| Richer 财务与合同 | [领域规则](docs/domain/richer-rules.md) |
| 飞书身份、事件与组织应用统一 | [身份包](packages/feishu-identity/README.md)、[事件入口](backend/integrations/feishu-ingress/README.md)、[受控启用](docs/ops/feishu-unification-cutover.md) |
| 提交、推送与生产发布 | [发布 Quickstart](docs/ops/release-quickstart.md)、[范围发布与恢复](trada/docs/ops/scoped-release.md) |
| 生产运维与备份 | [运维入口](trada/docs/ops/online-dual-app-runbook.md)、[备份维护](trada/docs/ops/backup-maintenance.md) |
| 查阅 UI 计划、审计和验收证据 | [UI 文档索引](docs/ui/README.md) |

当前规范在 `trada/docs/` 维护，已迁移规范在根 `docs/` 留下兼容入口；领域、产品、部署配置和带日期的执行证据仍由原目录持有。历史记录只描述其时点，不替代当前代码、规范或新一轮验收。

## 本地开发

先按 [AGENTS.md](AGENTS.md) 和当前任务约定核对现有改动与服务，复用没有冲突的主工作区。本地配置参考各后端 `.env.example`，数据源须明确为安全的 development/test 环境。Stoka、Richer 需要各自独立的 PostgreSQL；受保护 App 需要 PassAuth。账号初始化和 App grant 按 [PassAuth 后端说明](backend/apps/platform/README.md) 准备。

在根目录安装锁定依赖，再按需启动：

```bash
npm ci
npm run dev:platform
# 另一个终端启动所需业务 App，例如：
npm run dev:expenses
```

| App | 根目录启动命令 | 前端默认地址 | 后端默认端口 |
| --- | --- | --- | --- |
| PassAuth | `npm run dev:platform` | http://127.0.0.1:5173 | `5176` |
| FormDesk | `npm run dev:formdesk` | http://127.0.0.1:5174 | `8791` |
| Stoka | `npm run dev:stoka` | http://127.0.0.1:5175 | `3000` |
| Seal | `npm run dev:seal` | http://127.0.0.1:5177 | `8792` |
| Expenses | `npm run dev:expenses` | http://127.0.0.1:5179 | `8794` |
| Richer | `npm run dev:richer` | http://127.0.0.1:5180 | `8795` |
| Calculator | `npm run dev:calculator` | http://127.0.0.1:5181 | `8796` |
| Folio | `npm run dev:folio` | http://127.0.0.1:5182 | `8797` |
| Buttercheck | `npm run dev:buttercheck` | http://127.0.0.1:5183 | `8798` |
| Label | `npm run dev:label` | http://127.0.0.1:5184 | `8799` |

前端默认端口来自各 App 的 `package.json` 或 Vite 配置；最终地址以启动输出为准。后端默认端口由 manifest 与各 App 运行配置约定，可被开发环境覆盖。生产公开入口统一在 `/trada/` 下，API 前缀以 manifest 为准；本地 Vite 负责相应代理。

验收后按 [本地可验收交付](AGENTS.md#本地可验收交付) 停止本任务启动的服务，保留需要复用的数据与备份。不要停止其他任务的服务或清理归属不明的资源。

## 验证与交付

```bash
npm run verify:affected -- --dry-run  # 先核对本轮完整改动的范围
npm run verify:affected              # 执行正式范围计划
npm run verify:app -- expenses       # 单 App 双端开发检查点
npm run check:boundaries             # 严格目录与依赖边界
npm run verify:architecture          # manifest、包与工具架构门禁
npm run verify:full                  # 显式完整检查
```

`verify:affected` 按 manifest、包消费者和具名 HTTP 边界组合检查。普通 App 前端只检查本前端，业务后端保留双端；协议生产者追加实际消费者。基础共享、PassAuth 后端、核心选择策略和未知归属仍扩大为 full。显式 `verify:app` 不替代本轮范围证明。文档改动检查路径、链接与差异，规范类文档补治理检查。详见 [范围验证](trada/docs/development/verification-scope.md)。

提交后的复核使用 `--base <本次实际基线>`，不能用干净工作区的空 diff 证明新提交已验证。同轮输入未变的证据复用、完整验证矩阵、数据库及浏览器验收要求见 [开发规范](trada/docs/development.md)。`verify:shadow` 与影子比较仍是显式观察工具，其状态见 [影子验证](trada/docs/development/verification-shadow.md)。

提交、推送和部署按用户授权分别执行。仅文档或工程固化可以完成检查后提交并推送；涉及生产时，先读取仓库外服务器资料，再依次运行 `npm run deploy:status` 和 `npm run deploy:plan`，按计划执行，不绕过 `blocked`。App 用户变化须逐 App 写中文 `Release-Note-Zh`；内部调整使用 `Release-Internal`，规则见 [版本追溯](trada/docs/development.md#版本追溯)。

[GitHub Verify](.github/workflows/verify.yml) 响应 PR、`main` push、手动运行及每日北京时间 02:30。普通变化使用正式范围计划，手动、定时、核心策略变化及无法确认的 push 基线使用完整矩阵。工作流不部署生产；配置 required check 后才构成合并门禁。CI 能否实际执行须读取对应提交的运行结果，不能根据工作流文件推断。

局部交付的实施与测量见 [2026-10-26 实施记录](docs/ops/fast-iteration-delivery-2026-10-26.md)；当前仓库已包含相关提交，其历史测试次数不代表本次重新执行。

## 架构与安全边界

`frontend/apps/<app>/` 与 `backend/apps/<app>/` 拥有各自业务、数据、文件、权限、审计和备份。跨 App 只通过明确 HTTP 契约，禁止直接导入其他 App 的内部实现或访问其数据库。

[公共层](trada/README.md) 集中 `trada/foundation/`、`trada/design-system/`、`trada/tooling/` 和当前规范。FormDesk 专属解析留在 `packages/formdesk-domain/`；通用文字提取留在 `packages/document-text/`，由 Expenses 与 Buttercheck 消费；飞书个人身份留在独立的 `packages/feishu-identity/` SQLite，由 PassAuth 托管接口。身份共享不改变 App grant、业务权限、审批和收款配置的归属。

真实密码、token、密钥、证书、生产连接串、真实 `.env`、数据库、备份、上传、日志、`.private/` 与 `.codex-local/` 不进入 Git。`.env.example` 可作为占位模板；`.env.production` 必须逐项确认没有敏感值。服务器资料只保存在 [AGENTS 指定的仓库外目录](AGENTS.md#安全和私密信息)，不要复制到项目文档或提交中。

使用 coding agent 前阅读 [AGENTS.md](AGENTS.md)；[CLAUDE.md](CLAUDE.md) 指向同一份仓库约束。
