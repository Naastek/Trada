# Stoka 部署说明

## 服务器访问上下文

Server access is shared at the Trada project level.
Use local-only details in `/Users/junyu/DevProjects/SC Server Info/tencent cloud 1/server-access.md`.
Do not duplicate SSH passwords or private keys inside app folders.

运行时数据仍按应用隔离：Stoka 的服务、数据库、日志和备份路径只属于 Stoka，不与 FormDesk 或未来 platform auth 数据混用。

## 本地开发

1. 安装 Node.js 24+。
2. 安装依赖：

```bash
npm install
```

3. 配置 `.env`，可从 `.env.example` 复制。
4. 启动开发服务：

```bash
npm run dev
```

没有 Docker 命令时，可以用测试内置的 `pg-mem` 运行自动化测试；生产仍使用 PostgreSQL。

## macOS 本机 Docker 验证

本机可用 Homebrew 安装 Docker CLI、Compose 插件和 Colima：

```bash
brew install docker docker-compose colima
colima start --cpu 2 --memory 4 --disk 30
docker context use colima
```

验证 Docker 与 Compose：

```bash
docker run --rm hello-world
docker compose config
```

## Ubuntu + Docker Compose

1. 安装 Docker 和 Docker Compose。
2. 上传完整 Trada 仓库到服务器。Stoka Docker build 使用仓库根目录作为 build context，以读取根 `package-lock.json`、`trada/foundation/shared`、`trada/design-system`、`frontend/apps/stoka` 和 `backend/apps/stoka`。
3. 在共享服务器信息目录记录的 Trada 远端根目录下，为 Stoka compose 目录设置生产环境变量，至少修改：

```env
STOKA_POSTGRES_PASSWORD=replace-with-long-random-password
STOKA_SESSION_SECRET=replace-with-long-random-secret
AUTH_BRIDGE_SECRET=replace-with-same-secret-as-formdesk
TRADA_INTERNAL_TOKEN=replace-with-same-internal-token-as-passauth-and-formdesk
STOKA_PORT=3000
PLATFORM_AUTH_MODE=required
PLATFORM_AUTH_VERIFY_URL=http://host.docker.internal/internal/passauth
PLATFORM_SESSION_COOKIE_NAME=passauth_session
STOKA_INITIAL_ADMIN_PASSWORD=
# Optional: {"junyu":"replace-with-password","jessie":"replace-with-password","lizizhao":"replace-with-password"}
STOKA_COMPAT_USER_PASSWORDS_JSON=
```

生产环境必须显式配置 `STOKA_SESSION_SECRET`、`AUTH_BRIDGE_SECRET`、`TRADA_INTERNAL_TOKEN` 和 `PLATFORM_AUTH_MODE`；密钥至少 32 字节且不能使用模板占位值。生产稳态使用 `required`，此时 `STOKA_INITIAL_ADMIN_PASSWORD` 保持为空；只有显式回到迁移期 `bridge` 模式且确实需要首次创建旧 admin 时才临时设置强密码。`STOKA_PORT` 默认 `3000`，需要和 Nginx 的 `/trada/stoka/api/`、`/trada/stoka/assets/`、`/trada/stoka/` 代理目标保持一致。兼容账号只会在 `STOKA_COMPAT_USER_PASSWORDS_JSON` / `COMPAT_USER_PASSWORDS_JSON` 中显式提供初始密码时创建；生产环境会对 JSON 中每一个口令执行同样的强度和占位符守卫，错误日志不会回显口令。

4. 启动服务：

```bash
docker compose --env-file .env up -d --build
```

`backend/apps/stoka/docker-compose.yml` 的 app build context 指向仓库根目录，Dockerfile 使用 npm workspace 命令安装并构建 Stoka web 和 API。容器启动时会自动执行数据库迁移和 seed；`required` 模式不会创建旧 admin。迁移期 `bridge` 模式若数据库没有 admin，seed 才要求 `STOKA_INITIAL_ADMIN_PASSWORD`，且已有 admin 用户时不会覆盖现有密码。

5. 查看服务状态：

```bash
docker compose logs -f app
```

## 备份目录

备份文件挂载到 Docker volume `backups`，容器内路径为 `/app/backups`。目录权限固定为 `0700`、文件为 `0600`；文件发布采用不可覆盖的原子落盘并同步文件与父目录，后续读取/删除按受控目录、普通文件、非符号链接/硬链接、稳定 inode、大小和 SHA-256 全量复核。应用按 `BACKUP_CRON` 注册唯一自动任务，默认每天 02:00 生成应用层 JSON 快照；手动、自动和恢复前备份复用同一事务快照/checksum 实现，按 `BACKUP_RETENTION_DAYS` 清理过期自动备份，失败会持久化记录并生成 P1 预警。物理删除已发生但目录同步失败时也必须留下 P1 耐久性证据；证据无法持久化则任务失败上抛。该能力不替代完整 PostgreSQL `pg_dump` 灾备。

备份和恢复数据库事务按阶段处理。业务阶段失败会回滚；`COMMIT` 报错时提交结果未知，服务返回 `retryable: false` 的 `STOKA_BACKUP_COMMIT_OUTCOME_UNKNOWN` / `STOKA_RESTORE_COMMIT_OUTCOME_UNKNOWN` 类错误，禁止随后回滚、删除文件、标记普通失败或重复执行。运维应刷新任务和数据状态后人工核对。已确认提交后仅连接释放失败时保留成功响应，并以脱敏 P1 记录连接异常。

恢复和部署共用 PostgreSQL advisory lock 约定：自动备份锁为 `821074001`，恢复维护锁为 `821074002`。恢复服务先取得 exclusive `821074002`，再创建 `running` 任务；业务写请求使用同一 key 的 shared lock，并由统一 Router completion 包装持有到异步 mutation handler 真正结束，不能因客户端断开或错误响应先发送而提前释放。部署在变更容器/数据库运行状态前必须同时取得这两个锁并 fail closed，避免与自动备份或恢复并发。进程异常退出留下的 `running` 恢复任务，会在确认没有 exclusive owner 后原子转为失败并记录 `restore_interrupted` 脱敏审计。

生产 `required` 模式下，成功恢复会在 Stoka 数据库保留发起会话的 SHA-256 指纹并拒绝该旧会话继续写入；指纹不属于业务 JSON 备份范围，也不是可用的登录凭据。浏览器会进入安全退出门禁，必须完成新的 PassAuth 登录后再继续操作。
