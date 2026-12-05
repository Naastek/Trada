# PassAuth 与全站运行时部署约束

PassAuth 是 Trada 的共享账号宿主，仅持久化共享账号、密码哈希、状态、会话、两档系统身份、9 个可授权业务 App 的 `module_grants`、岗位模板/汇报树与平台审计；各业务应用的数据、细分权限、附件与日志保持独立。

> 真实服务器地址、Nginx 模板、目录路径、systemd 单元与生产凭据均保存在仓库外目录：
> - `/Users/junyu/DevProjects/SC Server Info/tencent cloud 1/server-access.md`
> - `/Users/junyu/DevProjects/SC Server Info/tencent cloud 1/trada/`
>
> 正式发布步骤、模式判定与回滚请以 [发布 Quickstart](release-quickstart.md) 为唯一入口，本页只保留 PassAuth 与生产环境门禁约束。

## 1. 公开路由与环境门禁

- **公开路由前缀**：以 `trada/foundation/shared/src/app-manifest.json` 全部 10 个运行中应用（PassAuth + FormDesk / Stoka / Seal / Expenses / Richer / Calculator / Folio / Label / Pacta）为准，统一收口于 `/trada/` 与 `/trada/<app>/api/*`；旧根 `/api/*` 与站点根路径已退役，未注册工作区统一返回 `404`。
- **生产 `NODE_ENV` 判定（Fail-Closed）**：仅空值、`development`、`test` 视为非生产，其余任何非空值（含 `production`、`staging`、`qa`）均触发全部生产硬门禁：
  - 所有密钥与 `TRADA_INTERNAL_TOKEN` 必须 `>= 32` UTF-8 字节且拒绝仓库占位值；
  - 必须显式配置 `PLATFORM_AUTH_MODE=required`（拒绝 `bridge` / `off`）；
  - Cookie 强制 `Secure` 且校验可信代理；
  - 首个管理员初始化完成后必须从运行时 env 移除 `PLATFORM_INITIAL_ADMIN_PASSWORD` 并重启 PassAuth（保留 `PLATFORM_INITIAL_ADMIN_USERNAME` 不触发初始化；空用户名配非空密码直接拒绝启动）。
- **PassAuth 全局管理员操作锁**：文件型 SQLite 固定派生锁库 `<PLATFORM_SQLITE_PATH>.admin-operation-lock.sqlite`，所有活进程必须指向同一主库与锁文件，运行中禁止单独复制或删除锁文件；等待超时返回可重试 `503`，业务已提交但锁释放失败返回不可重试的 `committed: true`。
- **环境变量模板**：各服务必填项以各自 `backend/apps/<app>/.env.example` 为唯一来源（Node.js 要求 `>= 22.16.0`）。

## 2. 现行发布路径与禁止项

- 现行生产发布已统一为**本机主线预构建 → `rsync` 增量直推 → 宿主机 `systemd` 切换**（不再在远端执行 `npm ci` 或运行旧应用 Docker Compose 容器；Core PG 容器 `richer-postgres-1` 保持不变）。
- 发布前依次执行只读 `npm run deploy:status` 与 `npm run deploy:plan`，获授权后严格按 plan 执行 `npm run deploy:production`；若发现已退役服务残留、维护脚本哈希漂移或 Nginx 保护路径变化，立即中止排查，不绕过维护门或部署锁。

## 3. 账号擦除工具原则

离线账号擦除 CLI 位于 `trada/tooling/account-erasure/delete-auth-user.mjs`（详细实现以源码与测试为准，不在本文复述）。核心不变量：

- 执行前先以只读方式打开各数据源校验兼容性、确认目标账号范围并生成经完整性校验的在线备份，失败即终止不留半删状态；
- 禁止为测试功能而删除正式账号；
- 若检测到独立飞书身份库（`feishu-identity.sqlite` 或初始化标记），在独立身份擦除方案获批前默认 fail-closed 拒绝擦除。
