# 管理会计（Richer）前端

Richer 是 Trada 内的管理会计应用，入口为 `/trada/richer/`，生产 API 根路径为
`/trada/richer/api`。它通过 PassAuth 的 httpOnly 会话验证账号，并由 Richer 后端
强制执行本地角色和数据范围：销售仅可查看本人业务，财务和管理员可查看全局业务。

前端不保存会话令牌。所有业务数据、条款版本、利润快照、结算修订、资料与审计均通过
Richer 自己的 API 读写；PassAuth 只负责共享身份、会话和模块授权。

## 本地开发

```bash
cp .env.example .env
npm run dev
```

`VITE_API_BASE_PATH` 是构建期公开路径。本地通常保持 `/api`，由 Vite 代理转发到
Richer 后端；生产构建必须设置为 `/trada/richer/api`。

## 验证

```bash
npm run test:run
npm run lint
npm run build
```

关键流程覆盖 API 响应 envelope、生产 API 根路径、写入 payload 与幂等 header、受限
Base64 文件上传、结算确认/重开/调整和 PassAuth 退出。
