# FormDesk 业务规则

本文规定 FormDesk（制单）的业务口径与 UI 规范适配；全站通用 UI 规则以 [Trada UI 设计规范](../ui/trada-ui-design-system.md) 为唯一来源。

## 业务口径与边界

### 核心定位与领域术语

FormDesk（制单 · 过渡工具）是独立制单台，与 Pacta 同源复用 `@trada/formdesk-domain`、`@trada/logistics-pdf-renderer` 及 Folio 主档/签章，承担新单录入、双 A4 预览与 PDF 导出。

- **发运草稿 / 发运单**：整单共用信息 + 1 至多辆承运车辆；一份发运单只生成 **1 份《提货委托书》**（按车辆与货物明细展开）和 **按车辆拆分的《送货单》**（每车一份，仅含该车全部明细）。
- **车辆 vs 货物明细 vs 批次**：一次实际承运（共用车号/车型/司机）为一辆车，不把每条货物明细称为一辆车；同一货物明细内的「批次」为可分行追溯文本（中英文分号与换行显示为同格多行，不拆分新明细或新车辆）。
- **主体选用**：制单仅选用法律主体（`FE-xxxxxx`），不将集团（`FG-xxxxxx`）作为新制单客户候选；历史集团绑定仅作只读追溯保留。

### 应显示

- 制单相关工作区、资料维护、个人「偏好设置」与管理员可见「FormDesk 设置」。
- 当前账号的系统身份（系统管理员 / 普通用户）、制单客户范围权限以及 Folio 共享「印章与签名」。
- 与当前账号可访问客户有关的资料和单据。
- 软件切换入口（「所有应用」）和「退出登录」入口。

### 不应显示

- 账号创建、平台账号状态、密码修改或重置入口。
- 其他账号的签名、客户权限或只读模拟入口。
- Stoka 库存、需求、船期、备份和操作日志，或已取消的子软件固定角色选择器。
- PassAuth 的共享账号管理细节。

## UI 规范适配

| 主规范来源 | 本软件做法 | 原因 |
|---|---|---|
| [壳层与导航](../ui/trada-ui-design-system.md#壳层与导航) | 顶层页面写入 `#<view>`。`parseViewHash` 只接受 `viewKeys` 中的值，非法值回到 `draft`；旧键 `upstreamCompanies` 重定向到 `customers`，`accounts` 重定向到 `preferences` 并带 `tab=account`，均用 `history.replaceState` 改写。普通切页通过 `location.hash` 写入历史；偏好页和设置页的页内 Tab 用 `?tab=` + `replaceState`，离开这两页时清除 `tab` 并保留其他 query。退出条件：迁移到共享 URL 导航模型并保留旧 hash 重定向后删除本条 | 既有入口和历史视图键以 hash 形式存在，保留兼容重定向的同时仍满足刷新定位、允许值校验、保留无关 query 三条硬规则 |
| [页面与布局模式](../ui/trada-ui-design-system.md#页面与布局模式) | 制单台（`DraftWorkbench`）将资料变更通知与制单检查、签章、导出统一沉入页面底部粘性交付坞（`.draft-delivery-dock`），关联浮层向上弹出；显示偏好仅留在资料页 | 释放首屏双纸张预览可视高度，避免顶部工具条挤压正式单据画布 |
| [例外治理](../ui/trada-ui-design-system.md#例外治理) | 固定纸张预览、纸内快速编辑与放大预览 surface 已抽提至共享 `frontend/integrations/logisticsDocumentPreview/` 与 `frontend/integrations/logisticsDraftWorkbench/`（由 FormDesk 与 Pacta 双端消费）：正式纸张保持 `1080px` 设计宽度（`FORMAL_SHEET_WIDTH_PX` / `FORMAL_SHEET_HEIGHT_PX`）与 `297:210` 横版 A4 比例（`.paper-sheet`、`.dual-sheet-stage`、`.document-frame__stage` / `__scale`，窄屏规则在 `App.mobile-folio.css`）；提货委托书一张、送货单按车辆分页 | 屏幕缩放不得改变正式单据内容与按车分页语义；只豁免组件形态，不豁免焦点、权限、错误与响应式 |
| [表格系统](../ui/trada-ui-design-system.md#表格系统) | 提货单、送货单纸内表格（实现位于 `frontend/integrations/logisticsDocumentPreview/`）的所有单元格水平、垂直居中，不换行（`.paper-table th/td`）；缺值显示 `/`（`slash()`）；日期显示为 `YYYY/MM/DD`（`displayDate()`，录入和存储仍为 `YYYY-MM-DD`）；吨数带「吨」后缀（如 `33.6吨`）；提货单件数与产品单位写在同一格（如 `194 件`），送货单单位单独成列；可编辑空格在屏幕上显示「点击填写」作为编辑提示 | 纸内表格即导出 PDF 的正式版式，呈现以正式单据为准，不套用交互表格的 `—`、左对齐、数值右对齐等约定 |
