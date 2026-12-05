# FormDesk 业务规则

定义 FormDesk（制单 · 计划退役过渡工具）的同源制单口径与纸面例外；通用 UI 规范见 [DESIGN.md](../../DESIGN.md)。

- **定位与同源复用**：Pacta 前身过渡制单小工具，复用 `@trada/formdesk-domain`、`@trada/logistics-pdf-renderer` 与 Folio 签章资产出具《提货委托书》与《送货单》；新制单仅选用法律主体 `FE-xxxxxx` 与客户地点，禁止混用集团 `FG-xxxxxx` 或库存仓。
- **UI 适配**：双栏制单与 `1080px` 固定 A4 纸面预览复用 `frontend/integrations/logisticsDocumentPreview`（纸面沿用 `/` 缺值、`YYYY/MM/DD` 与居中排版）；顶层视图暂保留 `#<view>` hash 路由例外（见 `trada-ui-design-system.md` 例外治理表）。
