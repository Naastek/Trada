# 发布 Quickstart

本页是提交、推送和生产发布的单页操作卡。规则来源见 [AGENTS.md](../../AGENTS.md)；范围与回滚细节见 [按范围发布与中断恢复](scoped-release.md)。

## 仅整理文档并推送

先核对 `git status --short --branch`，确认只纳入本次改动。运行 `node trada/tooling/scripts/verify.mjs --base HEAD~1 --json`，按计划执行 `npm run verify:affected -- --base HEAD~1`，并核对文档链接、路径与命令。完成后按授权提交并推送：

```bash
git add <本次文档路径>
git commit -m "docs: align project documentation with current implementation"
git push origin main
```

提交后复验需显式传入 `--base <本次实际基线>`。纯文档提交不触发生产发布。

涉及五个 App 用户功能权限（含 Buttercheck 独立权限库及主机每日备份前置补丁）时，发布前另读 [功能权限运维说明](capability-permissions.md)。

## 生产发布前先查状态

获得生产发布授权后，依次运行两条只读命令：

```bash
npm run deploy:status    # 当前生产版本、维护门、部署锁与恢复状态
npm run deploy:plan      # 本次改动的发布范围、阻塞项与下一条命令
```

按 `deploy:plan` 输出的命令执行；报 `blocked` 时先处理原因。

## 包含生产发布的交付链

1. 改代码，补测试。
2. 运行 `node trada/tooling/scripts/verify.mjs --base HEAD~1 --json`，执行建议的验证。
3. 提交已验证的改动。
4. 依次运行 `npm run deploy:status`、`npm run deploy:plan`，确认维护窗口。
5. 用 plan 输出的命令部署同一提交。
6. 线上核验健康、版本元数据和匿名门禁。
7. `git push origin main`（或按授权推送目标分支）。

版本身份自动生成，部署和验证范围按实际源码变化计算，详见[版本追溯](../development.md#版本追溯)。

线上计划使用仓库外私有 Nginx 配置，离线检查使用仓库模板。Markdown 文件、`docs/` 内非发布配置、`.github/workflows/`、`trada/tooling/` 与根 `scripts/` 下的本地工具以及根 `package.json` 中的开发者脚本均不进入生产运行时。

## 发布模式决策树

| 改动范围 | 模式 |
|---|---|
| 单个 App 前端或后端工作区、或无 PassAuth 后端消费的共享前端/契约/业务后端库（无表结构变动） | 自动计划 `frontend` / `app`；单 App 可用 `--app <app>`；静态切换保留上一版哈希 `assets/*` 分片并在下轮有界清理 |
| 多个 App 工作区 | 自动 `app` 批次 |
| 仅本地工具、CI 工作流或根开发者脚本 | 非运行路径，通常 `noop` |
| PassAuth 后端及被其消费的共享运行时、根依赖、根构建配置、未知路径 | `full`（验证仍按实际影响执行） |
| 迁移 / seed 或内联启动结构变化 | 说明影响并取得一次确认，使用 `--confirm-risky-change`，见[迁移确认](scoped-release.md#迁移与一次人工确认) |
| 只改发布工具 | `--tools-only`（是否安装到服务器由发布人确认） |
| 上次发布失败待恢复 | `--folio-read-model --recover-failed-commit <失败 SHA>` |

完整发布进入全局维护门（Nginx 返回 503 并展示中文维护页），单应用发布仅在目标应用入口展示维护页。

## 常见错误与下一步

| 错误 | 原因 | 处理 |
|---|---|---|
| `shared-runtime-changed` / `configuration-or-root-dependency-changed` | 改了共享包或根配置 | 按 plan 使用完整安装器 |
| `Folio is persistently fenced` | 后端发布缺少已验证保护记录绑定，或完整发布未声明 read-model 处理 | 核对运行目录及保护记录；完整发布使用 `--folio-read-model`，失败态按 `--recover-failed-commit` 恢复 |
| `deployment-tools-update-required` | 同一提交混合工具和业务改动 | 按 plan 执行同一 SHA 的完整发布 |
| `migration-review-required` | 改了迁移 / seed | 说明影响并取得一次确认后使用 `--confirm-risky-change` |
| `deploy.lock` / 维护门未释放 | 有发布进行中或中断 | 先跑 `deploy:status` 核对状态和证据，不手工删锁 |

## 生产只读状态

`deploy:status` 只读查询以下信息：

- 当前生产 release 与 commit（`.trada-deploy/current`）
- 维护门、部署锁与恢复状态
- 本地分支、HEAD、脏文件数

## 红线

- 生产发布必须通过确认完整 HEAD 的正式入口执行。
- 不手工删除 `deploy.lock`、维护门或 pending 标记。
- 不绕过 `blocked` 原因，先处理阻塞项。
- 发布失败时保留维护、备份与候选现场，按[恢复流程](scoped-release.md)处理。
