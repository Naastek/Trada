# Stoka 部署说明

## 服务器访问上下文

Server access is shared at the Trada project level.
Use local-only details in `/Users/junyu/DevProjects/Trada/.private/ops/server-access.md`.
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
2. 上传完整 Trada 仓库到服务器。Stoka Docker build 使用仓库根目录作为 build context，以读取根 `package-lock.json`、`packages/shared`、`frontend/packages/ui`、`frontend/apps/stoka` 和 `backend/apps/stoka`。
3. 在服务器的 Stoka compose 目录（例如 `/opt/trada/backend/apps/stoka/.env`）设置生产环境变量，至少修改：

```env
STOKA_POSTGRES_PASSWORD=replace-with-long-random-password
STOKA_SESSION_SECRET=replace-with-long-random-secret
AUTH_BRIDGE_SECRET=replace-with-same-secret-as-formdesk
TRADA_INTERNAL_TOKEN=replace-with-same-internal-token-as-passauth-and-formdesk
STOKA_PORT=3000
PLATFORM_AUTH_MODE=bridge
PLATFORM_AUTH_VERIFY_URL=http://host.docker.internal/internal/passauth
PLATFORM_SESSION_COOKIE_NAME=passauth_session
STOKA_INITIAL_ADMIN_PASSWORD=replace-before-first-seed
# Optional: {"junyu":"replace-with-password","jessie":"replace-with-password","lizizhao":"replace-with-password"}
STOKA_COMPAT_USER_PASSWORDS_JSON=
```

生产环境必须显式配置 `STOKA_SESSION_SECRET` 和 `AUTH_BRIDGE_SECRET`，不能使用开发默认值。`STOKA_PORT` 默认 `3000`，需要和 Nginx 的 `/Trada/stoka/api/`、`/Trada/stoka/assets/`、`/Trada/stoka/` 代理目标保持一致。FormDesk 兼容账号只会在 `STOKA_COMPAT_USER_PASSWORDS_JSON` 中显式提供初始密码时创建。

4. 启动服务：

```bash
docker compose --env-file .env up -d --build
```

`backend/apps/stoka/docker-compose.yml` 的 app build context 指向仓库根目录，Dockerfile 使用 npm workspace 命令安装并构建 Stoka web 和 API。容器启动时会自动执行数据库迁移和 seed。首次生产 seed 必须提供 `STOKA_INITIAL_ADMIN_PASSWORD`；已有 admin 用户时不会覆盖现有密码。

5. 查看服务状态：

```bash
docker compose logs -f app
```

## 备份目录

备份文件挂载到 Docker volume `backups`，容器内路径为 `/app/backups`。第一版备份恢复 API 在后续 Task 11 完整实现；Task 0-9 先保留表结构和管理员权限入口。
