# Label 后端（`@trada/label-api`）

Label（标签）后端服务，无本地 profile，使用独立 SQLite（默认 `data/label.sqlite`，可用 `SQLITE_PATH` 覆盖）按 `authUserId` 严格隔离保存个人样品标签模板与乐观并发版本号（管理员亦不可读取他人模板）。

- 服务端通过专用 `FOLIO_LABEL_TOKEN` 只读调用 Folio `GET /internal/label/catalog` 获取在用主体与联系人，凭据绝不下发浏览器；未配置 Folio 时目录返回 `503`，模板读写保持可用。
- 本地隔离 QA 验收脚本位于 `backend/apps/label/scripts/labelQa.ts`（仅用于独立隔离 fixture，正常入口强制 PassAuth required 鉴权）。
- **详细规范**：[Label 业务规则](../../../docs/domain/label-rules.md)、环境变量见 `.env.example`。

```bash
npm run dev:label
npm --workspace ./backend/apps/label run test:run
npm --workspace ./backend/apps/label run lint
npm --workspace ./backend/apps/label run build
```
