# Trada Frontend Workspaces

Frontend application packages live under `frontend/apps/`:

- `platform` (PassAuth), `formdesk`, `stoka`, `pacta`, `richer`, `seal`, `expenses`, `calculator`, `folio`, `label`

App routes and metadata are defined in `trada/foundation/shared/src/app-manifest.json`. Each app owns its routes, business pages, API adapter, and app-specific styles.

## Shared UI & Cross-App Integrations

- `trada/design-system`（`@trada/ui`）：无业务语义的共享壳层、表单、表格、浮层、状态、主题令牌、自托管字体（`/trada/fonts/`）与守卫测试。
- `frontend/integrations/`：跨应用产品集成模块（不进入 `@trada/ui`）：
  - `contractEntry/`（Pacta / Richer / Folio 共享合同录入）
  - `folioCatalog/`（跨应用 Folio 主档展示与原位编辑）
  - `logisticsDocumentPreview/` & `logisticsDraftWorkbench/`（FormDesk / Pacta 同源横版 A4 制单台与预览）
  - `feishuIdentity/`、`themePreference/`、`tableViewPreference/`、`passAuthSession.ts`

## Commands

```bash
npm run build:web:apps
npm run lint:web
npm run test:web
# 单应用验证示例：
npm --workspace ./frontend/apps/pacta run test:run
```
