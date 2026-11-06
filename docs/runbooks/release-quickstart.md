# 发布 Quickstart

本页是提交、推送和生产发布的单页操作卡。规则来源仍是 [AGENTS.md](../../AGENTS.md)；范围与回滚细节见 [按范围发布与中断恢复](scoped-release.md)，效率问题见 AI 开发效率审计。

## 仅整理文档并推送

先核对 `git status --short --branch`，只纳入本次获授权的改动。运行 `node trada/tooling/scripts/verify.mjs --base HEAD~1 --json`，确认计划后执行 `npm run verify:affected -- --base HEAD~1`；文档另检查链接、路径与命令，规范类文档补相关治理测试。完成检查后按授权提交并推送：

```bash
git add <本次文档路径>
git commit -m "docs: align project documentation with current implementation"
git push origin main
```

以上命令中的路径按实际 diff 填写，分支按当前授权核对。提交后若需复验，显式传入 `--base <本次实际基线>`；干净工作区的空 diff 不构成新提交的验证证据。纯文档提交没有 App 用户行为变化，不编造 `Release-Note-Zh`，也不触发生产发布。推送后读回远端 SHA 与对应 Verify 状态；CI 未实际执行或失败时如实记录。

五个 App 用户功能权限涉及 Buttercheck 独立权限库及主机每日备份前置补丁，发布前另读 [功能权限运维说明](capability-permissions.md)。

## 生产发布前先查状态

每个 clone 可先运行一次 `npm run setup:hooks` 安装 commit-msg 钩子；该命令会修改本地 Git 配置。获得生产发布授权后，依次运行两条只读命令：

```bash
npm run deploy:status    # 当前生产版本、read-model journal、维护门、部署锁
npm run deploy:plan      # 本次改动的发布范围、缺什么、下一条命令
```

`deploy:plan` 会给出可直接执行的命令。不要绕过它给出的 `blocked` 原因。

## 包含生产发布的交付链

1. 改代码，补测试。
2. `node trada/tooling/scripts/verify.mjs --base HEAD~1 --json`，再执行建议的验证。
3. 提交；为有功能或界面变化的 App 分别写中文说明：

   ```text
   fix(expenses): refresh state after upload

   Release-Note-Zh: [expenses] 修复报销附件上传后状态未刷新的问题。
   ```

4. 依次运行 `npm run deploy:status`、`npm run deploy:plan`；确认维护窗口。
5. 用 plan 输出的命令部署同一提交。
6. 线上核验健康、版本元数据和匿名门禁。
7. `git push origin main`（或按授权只推分支）。

同次改动涉及多个 App 时，每个 App 各写一行说明；只有有对应用户变化的 App 才升级。App 内部调整写 `Release-Internal: [app-key] 中文原因`，不生成该 App 新版本；只有共享或工具调整时可省略 App 标记。更新说明不改变测试、备份或部署的范围，详见[版本追溯](../development.md#版本追溯)。

纯文档、测试或本地工具变更通常不需要生产发布；`deploy:plan` 会明确说明。

线上计划使用与正式 launcher 相同的仓库外私有 Nginx 配置，离线检查使用仓库模板；缺少私有配置时先处理阻塞。Markdown 无论位于何处都属于文档；`docs/` 目录内除发布所需的 Compose override 外均非运行路径；`.github/workflows/` 与 `trada/tooling/`、根 `scripts/` 下的本地工具也不会进入生产运行时。符号链接仍保留审查门禁。

根 `package.json` 只改开发者命令（`test:*`、`verify:*`、`check:*` 等）不影响发布判定；`build*`、`start`、`prepare`/`install`/`postinstall` 等生产构建与生命周期命令任何变化都按配置变更拦截。依赖、engines 或 lockfile 顶层条目变化同样拦截。

## 发布模式决策树

| 改动范围 | 模式 |
|---|---|
| 只改单个 App 的前端或后端工作区 | 自动计划；单 App 可用 `--app <app>` |
| 只改多个 App 工作区 | 自动 `app` 批次 |
| 只改根 `package.json` 的开发者命令、`trada/tooling/` 本地工具、根 `scripts/` 或 `.github/workflows/` | 非运行路径，通常 `noop` |
| 改了 `trada/foundation/shared/`、依赖 / engines / lockfile 顶层、根 `build`/生命周期命令、迁移、Nginx、未知路径 | `blocked`；先完成针对性方案，不用完整发布绕过 |
| 经逐路径人工审查并确认有限 schema 兼容的新增迁移 / SQLite 初始化 | 按[迁移审查记录流程](scoped-release.md#审查后的向前兼容迁移)进入完整发布；工具先单独更新 |
| 经独立审查的 PassAuth 普通后端变更 | 按[审查记录流程](scoped-release.md#审查后的-passauth-完整发布)生成可执行计划 |
| 只改发布工具 | `--tools-only`（是否需要安装到服务器由发布人确认） |
| Folio 正式资料模式切换 | 先按[专用流程](folio-primary-cutover.md)生成 primary 审查记录，再执行计划给出的 `--folio-primary` 命令 |
| 上次 read-model 发布失败 | `--folio-read-model --recover-failed-commit <失败 SHA>` |

完整发布和 read-model 发布都会进入维护门，全部 Trada 应用短时返回 503。

## 常见错误与下一步

| 错误 | 原因 | 处理 |
|---|---|---|
| `requires App update notes` / `missing App update notes` | 当前 App 缺少独立说明 | 补 `Release-Note-Zh: [app-key] 用户变化`；App 内部调整补 `Release-Internal: [app-key] 中文原因` |
| `requires a Chinese update note` | 旧策略提交缺少中文说明 | 为该提交补齐经核对的中文说明 |
| `shared-runtime-changed` / `configuration-or-root-dependency-changed` | 改了共享包或根配置 | 先制定并验证专门方案；不能用 `--full` 绕过 |
| `Folio is persistently fenced` | 后端发布遇到生产 read-model journal | 按计划显式处理 read-model；失败态用 `--recover-failed-commit`。正常 `active` 保护记录允许经过校验的纯前端发布 |
| `deployment-tools-update-required` | 同一提交混合工具和业务改动 | 同一 SHA 先 `--tools-only`，再发布业务 |
| `migration-review-required` | 改了迁移/seed；同一 App 基线内容的逐字搬迁除外（记录为 `migration-source-relocated`） | 支持的增量 SQL / SQLite 初始化经有限 schema 兼容检查和逐路径人工审查后，按[迁移审查记录流程](scoped-release.md#审查后的向前兼容迁移)处理；seed / 执行器变化按现有审查要求处理 |
| `deploy.lock` / 维护门未释放 | 有发布进行中或中断 | 先跑 `deploy:status`，核对 journal 和证据，不要手工删锁 |

## 生产只读状态

`deploy:status` 读取：

- 当前生产 release 与 commit（`.trada-deploy/current`）
- Folio read-model journal（phase / commit / previous release）
- 维护门与部署锁占用
- 本地分支、HEAD、脏文件数

它只读，不写服务器、不触发部署。

## 红线

- 生产发布必须用确认完整 HEAD 的正式入口；commit / push / 部署是三个独立授权动作。
- 不手工删除 `deploy.lock`、folio journal、维护门或 pending 标记。
- 不用 `--full` 或 `--folio-read-model` 绕过业务判断；先处理 `blocked` 原因。
- 发布失败时保留维护、备份、候选和 journal，按 [恢复流程](scoped-release.md) 处理。

本地增量验证是便利工具，不保证覆盖所有跨 App 契约；CI 始终运行完整四条并行 lane。
