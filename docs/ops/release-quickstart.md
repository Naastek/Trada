# 发布 Quickstart

本页是提交、推送和生产发布的单页操作卡。规则来源仍是 [AGENTS.md](../../AGENTS.md)；范围与回滚细节见 [按范围发布与中断恢复](scoped-release.md)，效率问题见 [AI 开发效率审计](ai-development-efficiency.md)。

## 先跑三条只读命令

```bash
npm run setup:hooks      # 每个 clone 一次：安装 commit-msg 钩子
npm run deploy:status    # 当前生产版本、read-model journal、维护门、部署锁
npm run deploy:plan      # 本次改动的发布范围、缺什么、下一条命令
```

`deploy:plan` 会给出可直接执行的命令。不要绕过它给出的 `blocked` 原因。

## 交付链

1. 改代码，补测试。
2. `npm run verify:affected -- --dry-run`，再执行建议的验证。
3. 提交；为有功能或界面变化的 App 分别写中文说明：

   ```text
   fix(expenses): refresh state after upload

   Release-Note-Zh: [expenses] 修复报销附件上传后状态未刷新的问题。
   ```

4. `npm run deploy:plan`；确认维护窗口。
5. 用 plan 输出的命令部署同一提交。
6. 线上核验健康、版本元数据和匿名门禁。
7. `git push origin main`（或按授权只推分支）。

同次改动涉及多个 App 时，每个 App 各写一行说明；只有有对应用户变化的 App 才升级。App 内部调整写 `Release-Internal: [app-key] 中文原因`，不生成该 App 新版本；只有共享或工具调整时可省略 App 标记。更新说明不改变测试、备份或部署的范围，详见[版本追溯](../../trada/docs/development.md#版本追溯)。

纯文档、测试或本地工具变更通常不需要生产发布；`deploy:plan` 会明确说明。

## 发布模式决策树

| 改动范围 | 模式 |
|---|---|
| 只改单个 App 的前端或后端工作区 | 自动计划；单 App 可用 `--app <app>` |
| 只改多个 App 工作区 | 自动 `app` 批次 |
| 改了 `trada/foundation/shared/`、根 `package.json`、迁移、Nginx、未知路径 | 完整发布；生产有 read-model journal 时用 `--folio-read-model` |
| 只改发布工具 | `--tools-only`（是否需要安装到服务器由发布人确认） |
| 上次 read-model 发布失败 | `--folio-read-model --recover-failed-commit <失败 SHA>` |

完整发布和 read-model 发布都会进入维护门，全部 Trada 应用短时返回 503。

## 常见错误与下一步

| 错误 | 原因 | 处理 |
|---|---|---|
| `requires App update notes` / `missing App update notes` | 当前 App 缺少独立说明 | 补 `Release-Note-Zh: [app-key] 用户变化`；App 内部调整补 `Release-Internal: [app-key] 中文原因` |
| `requires a Chinese update note` | 旧策略提交缺少中文说明 | 为该提交补齐经核对的中文说明 |
| `shared-runtime-changed` / `configuration-or-root-dependency-changed` | 改了共享包或根配置 | 必须完整发布，不能 `--app` |
| `Folio is persistently fenced` | 生产 read-model journal 存在 | 用 `--folio-read-model`；失败态用 `--recover-failed-commit` |
| `deployment-tools-update-required` | 同一提交混合工具和业务改动 | 同一 SHA 先 `--tools-only`，再发布业务 |
| `migration-review-required` | 改了迁移/seed | 单独发布计划、备份和恢复演练 |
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
