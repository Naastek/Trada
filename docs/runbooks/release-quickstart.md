# 发布 Quickstart

本页是本机主线提交与生产直推发布的单页操作卡。硬约束见 [AGENTS.md](../../AGENTS.md)。

## 日常本机直推交付链

1. 改代码并补充必要测试，运行受影响检查：`npm run verify:affected -- --base <基线提交>`。
2. 提交已验证的改动到本机 `main`（已通过受影响验证的主线提交上线时不再重复跑全套本地测试）。
3. 依次运行两条只读命令核对生产状态与本次发布范围：

```bash
npm run deploy:status    # 当前生产 release、commit、维护门与 deploy.lock 状态
npm run deploy:plan      # 本次改动的发布模式（noop/frontend/app/full）、风险项与下一条命令
```

4. 按 `deploy:plan` 输出的命令执行 `npm run deploy:production -- ...`（本机多核并行预构建 + `rsync` 增量直推产物 + 单次 SSH 原子切换，并自动并发核验 `/api/health`、`release-metadata.json` 与受保护接口匿名 `401`）。

纯文档提交（仅 `.md` / `.mdx`）、测试或本地工具改动不触发生产运行变更（`noop`）。

## 发布模式与自动分流

| 改动范围 | 模式 | 数据库备份与维护门 |
|---|---|---|
| 单个或多个业务 App 前端源码，或受影响的纯前端共享模块 | `frontend`（单 App 可用 `--app <app>`） | 0 备份、0 停机，保留严格 `N-1` 代静态分片防切页白屏 |
| 单个或多个业务 App 后端源码（无表结构迁移/DDL/权限变更） | `app`（单 App 可用 `--app <app>`） | 仅备份受影响数据库；直接 `systemctl restart` 秒级重启，不挂 503 维护页 |
| PassAuth 后端、共享运行时、根依赖/配置、Nginx 模板或未知路径 | `full` | 单轮全库一致性快照（SQLite 在线 `.backup()` + Core PG 单次 `pg_dump -Fc`），切换窗口挂全站 503 中文维护页 |
| 真实数据库表结构 / DDL、迁移 / seed 或权限配置变更 | 需先说明影响并取得一次人工确认，执行时加 `--confirm-risky-change` | 按 `app` 或 `full` 执行单轮快照备份，携带迁移时挂 503 维护页 |

## 故障恢复与红线

- **自动回滚原则**：非迁移发布在健康检查或公网验收失败时，自动切回 `previous` 服务与静态软链，**不自动覆写业务数据库**；迁移失败时保留 503 维护门，不覆写库，须先用 `deploy:status` 核对现场再人工处置。
- **并发与状态锁**：所有远端变更在宿主机内核 `flock(deploy.lock)` 下执行，并在切换前校验基线防漂移；严禁手工删除 `deploy.lock` 或维护门标记。
- **网关与底线**：Nginx 更新保留非 Trada（如 `Cogentia` / `hwsc`）路由并在 `nginx -t` / reload 失败时自动回退；业务鉴权与匿名 `401` 门禁不可关闭。
- **低频运维**：账号擦除工具位于 `trada/tooling/account-erasure/delete-auth-user.mjs`（独立测试入口 `npm run test:account-erasure`）；功能权限与 Buttercheck 权限库运维见 [功能权限运维说明](capability-permissions.md)。
