# FormDesk 前端（`@trada/formdesk-web`）

FormDesk（制单 · 过渡工具）前端工作台，与 Pacta 同源复用 `frontend/integrations/logisticsDocumentPreview`、`logisticsDraftWorkbench` 及 `@trada/formdesk-domain`，承担发运单录入、1080px 横版 A4 纸张预览（《提货委托书》整单一张、《送货单》按车分页）与 PDF 导出。

制单仅选用法律主体（`FE-xxxxxx`），共同主档与签章来自 Folio。界面与业务口径见 [DESIGN.md](../../../DESIGN.md) 与 [FormDesk 业务规则](../../../docs/domain/formdesk-rules.md)。

```bash
npm run dev:formdesk
npm --workspace ./frontend/apps/formdesk run test:run
npm --workspace ./frontend/apps/formdesk run lint
npm --workspace ./frontend/apps/formdesk run build
```
