# 发布 Quickstart

本页是本机主线提交与生产直推发布的单页操作卡。规则来源见 [AGENTS.md](../../AGENTS.md)；范围与回滚细节见 [按范围发布与中断恢复](scoped-release.md)。

## 仅整理文档并提交

先核对 `git status --short --branch`，确认只纳入本次改动，并核对文档链接、路径与命令后本地提交：

```bash
git add <本次文档路径>
git commit -m "docs: align project documentation with current implementation"
```

纯文档提交不触发生产发布。

涉及五个 App 用户功能权限（含 Buttercheck 独立权限库及主机每日备份前置补丁）时，发布前另读 [功能权限运维说明](capability-permissions.md)。

## 生产发布前先查状态

获得生产发布授权后，在已更新的本机主线依次运行两条只读命令：

```bash
npm run deploy:status    # 当前生产版本、维护门、部署锁与恢复状态
npm run deploy:plan      # 本次改动的发布范围、阻塞项与下一条命令
```

按 `deploy:plan` 输出的命令执行；报 `blocked` 时先处理原因。

## 本机直推生产交付链

1. 改代码，补测试，运行受影响检查 `npm run verify:affected -- --base <基线提交>`。
2. 提交已验证的改动到本机 `main`（已通过受影响验证的主线提交上线时不再重复跑全套本地测试）。
3. 依次运行 `npm run deploy:status`、`npm run deploy:plan`，确认发布范围与维护窗口。
4. 用 plan 输出的命令直接推送并部署同一提交到生产服务器。
5. 线上核验健康、版本元数据和匿名门禁。

版本身份自动生成，部署和验证范围按实际消费子模块计算，详见[版本追溯](../development.md#版本追溯)。

线上计划使用仓库外私有 Nginx 配置，离线检查使用仓库模板。Markdown 文件、`docs/` 内非发布配置、`trada/tooling/` 与根 `scripts/` 下的本地工具以及根 `package.json` 中的开发者脚本均不进入生产运行时。

## 发布模式决策树

| 改动范围 | 模式 |
|---|---|
| 单个或多个业务 App 前端/后端源码，或按子模块精确匹配的共享前端组件（`@trada/ui` 叶子模块）、纯前端/契约模块、无表结构变动的共享后端模块 | 自动计划 `frontend` / `app`；单 App 可用 `--app <app>`；静态切换保留上一版哈希 `assets/*` 分片并在下轮有界清理 |
| 仅本地工具或根开发者脚本 | 非运行路径，通常 `noop` |
| PassAuth 后端及被其消费的共享运行时、根依赖、根构建配置、未知路径 | `full`（验证仍按实际影响执行） |
| 真实数据库表结构 / DDL、迁移 / seed 或权限配置变更 | 说明影响并取得一次确认，使用 `--confirm-risky-change`，见[迁移确认](scoped-release.md#迁移与一次人工确认) |
| 只改发布工具 | `--tools-only`（是否安装到服务器由发布人确认） |

完整发布进入全局维护门（Nginx 返回 503 并展示中文维护页），单应用发布仅在目标应用入口展示维护页。

## 常见错误与下一步

| 错误 | 原因 | 处理 |
|---|---|---|
| `shared-runtime-changed` / `configuration-or-root-dependency-changed` | 改了共享包或根配置 | 按 plan 使用完整安装器 |
| `migration-review-required` / `schema/DDL fingerprint changed` | 改了表结构 / DDL / 迁移 / seed | 说明影响并取得一次确认后使用 `--confirm-risky-change` |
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
