# PostgreSQL 日志保留与部署入口

Stoka、Richer 的 PostgreSQL 统一使用 `json-file`、`max-size: "10m"`、`max-file: "3"`。基础 Compose 与本目录 `postgres-logging.override.yml` 都携带此策略，不修改镜像、数据库凭据、数据卷、端口或业务 App 配置。

## 入口覆盖

- 正式 launcher `npm run deploy:production -- --confirm-production-head <完整HEAD>` 归档所确认提交，并调用 `trada/tooling/scripts/ops/deploy-production-remote.sh`。旧 `scripts/ops` 只是转发，不另设策略。
- 全量 Stoka/Richer 发布与自动回滚：所有四条 `compose up` 均在选中版本的基础 Compose 后追加**当前控制器 release_root** 的日志 override；三条配置预检也合并同一文件。回滚到没有日志配置的旧 release 仍维持限额。
- 按应用发布/回滚：`deploy-app-remote.sh` 的 `app_compose` 合并相同当前策略，保留原有 `--no-deps --no-build app` 范围，不因此重建数据库。
- Richer正式恢复脚本：Compose数组和恢复前config校验也携带override，恢复后启动App及其依赖不会遗漏策略。原有停服、备份验证与显式恢复确认不变。
- 纯前端发布不运行Docker Compose，不需要新增数据库操作。备份脚本、运行证明及PassAuth历史切换工具的Compose仅执行读取/exec，不会创建容器。
- 直接从新版本基础Compose启动也有相同限制；操作人员若绕过正式入口、手动执行旧版本Compose，必须显式追加当前版本override，旧归档本身不会被本次源码修复追溯改写。

## 离线验收

```sh
node --test docs/ops/postgres-logging.test.mjs
node --test docs/ops/stoka-compose-topology.test.mjs docs/ops/richer-compose-topology.test.mjs
```

测试使用临时目录、假环境和真实 `docker compose config --format json`，不访问生产环境、不执行up、不连接Docker daemon。覆盖新基础配置、缺日志设置的旧版本、数据库配置/卷/应用配置不变，以及从真实控制器提取的全量/回滚命令和按应用函数。缺少override必须失败，不能默默采用无限日志。

运行测试需要Docker Compose CLI；Homebrew环境只将Compose可执行文件链接到临时HOME，不读取用户Docker凭据。测试退出自动清理临时目录。本修复不需要启动业务页面或示例数据。

本次只修改源码并离线验证，没有提交、push、生产发布或数据库重启。生产现有10MB×3限制保持不变。可重建保证从包含这些修改的正式提交开始；下一次发布仍须确认相应HEAD，不能把未提交工作树说成已经部署。
