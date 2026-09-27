# Label backend

Label 使用 PassAuth required 模块授权，不创建本地账号或业务角色。模板保存在 Label 自己的 SQLite 中，按已验证的 `authUserId` 隔离。`SQLITE_PATH` 必须明确指向当前本地开发环境；默认相对路径是 `data/label.sqlite`。不要将生产或共享业务库作为本地验收数据源。

配置见 `.env.example`。`FOLIO_LABEL_TOKEN` 是 Label 与 Folio 两端相同的服务端私有凭据。Label 仅通过 Folio 的 `GET /internal/label/catalog` 读取可用主体及联系人；浏览器不获取服务凭据。未配置 Folio 时，`GET /api/catalog` 返回 503，其余模板接口仍可使用。生产环境必须配置强凭据。

受 PassAuth 保护的接口：`GET /api/bootstrap` 返回 `{actor}`，`GET /api/catalog` 返回 Folio `{entities,contacts}`，`GET /api/template` 返回 `{template,version}`，`PUT /api/template` 接收 `{template,version}` 并返回同形。新用户模板为 `null`、版本为 `0`；保存时传回读取到的版本，过期则返回 409，刷新后再编辑。`GET /api/health` 无需登录。

本地运行：`npm run dev:label`（仓库根目录）。前端地址以 Vite 启动输出为准；后端健康检查为 `http://127.0.0.1:8799/api/health`。服务启动不代表公开部署；Nginx、systemd 与生产发布需要独立流程。

浏览器端到端验收可从仓库根目录运行 `NODE_ENV=development node --import tsx backend/apps/label/scripts/labelQa.ts`，它只在 `127.0.0.1:18899` 启动模拟身份 `qa:label`，并读取 `127.0.0.1:18897` 的 Folio 本地验收服务。脚本先核对 `.codex-local/label-qa/label/.label-qa-marker` 才会复用 Label 独占的 SQLite；未知数据会拒绝启动。QA 服务只用于明确隔离的 fixture，正常 `dev` / `start` 入口始终执行 PassAuth 授权，不能使用模拟身份。验收结束后停止 QA 服务；仅在确认 marker 匹配且数据无保留需要时清理 `.codex-local/label-qa/label/`。
