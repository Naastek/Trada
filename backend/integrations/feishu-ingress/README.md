# Feishu Event Ingress（`@trada/feishu-ingress`）

由 PassAuth 宿主挂载的飞书事件回调准入网关（不保存账号、会话、业务权限或业务数据库），负责解密校验飞书 `approval_instance` 事件并按固定本机 manifest 地址转发至 Seal 或 Expenses。

- **启用与配置安全**：仅当 `TRADA_FEISHU_INGRESS_CONFIG_PATH` 设置时启用；配置文件须为绝对规范路径、无符号链接、`0600` 权限、体积 `<= 64 KiB`（保存在仓库外），配置错误或 `TRADA_INTERNAL_TOKEN` 不合规直接拒绝启动。
- **发现与幂等契约**：通过 `x-trada-internal-token` 调用目标 App 的 `GET /internal/feishu/event-targets` 唯一匹配 `(appId, tenantKey, approvalCode)`（零或多命中返回 `422`），在 2500ms 总时限内推送至 `POST /internal/feishu/verified-events/:connectionId` 并要求接收端落库持久化幂等收据后返回 `200`（`configRevision` 过期返回非 200 触发清缓存等待飞书重试）。具体事件信封类型见本包 TypeScript 源码。
- **路由与停机**：挂载在 `/trada/passauth/api/passauth/integrations/feishu/events/:org`（位于 `express.json` 之前处理原始签名体）；进程关闭时宿主先调用 `stopAccepting()`。
