# Pacta 业务规则

本文规定 Pacta（合同履约）的业务口径与 UI 规范适配；全站通用 UI 规则以 [Trada UI 设计规范](../ui/trada-ui-design-system.md) 为唯一来源。

## 业务口径与边界

### 核心定位

Pacta（合同履约）是业务员 100% 日常履约闭环主工作台，串联以下主流程：

- **合同管理**：合同录入与维护（与 Richer 共用 `frontend/integrations/contractEntry` 编辑器）、合同归组（业务项目）、合同台账与余量监控。
- **订单与运输**：同源制单台（复用 `@trada/formdesk-domain`、`@trada/logistics-pdf-renderer` 与 Folio 共享「企业印章 / 个人签名」出具《提货委托书》与《送货单》）、订单管理、提货与运输调度、待归属单据认领。
- **费用与差额**：整车运费、业务杂费、货损与差额登记，作为下游对账与核算的原始履约输入。

### 数据同源与严格财务隔离

- **合同同源**：合同主档与 `folio.contracts`（`FC-xxxxxx`）严格 1:1 对应，同一合同不跨应用重复建档。
- **财务隔离红线**：Pacta 严禁读取 Richer 财务敏感表（`public.*`），不计算、不推导、不暴露经营毛利、毛利率、最大现金占用或对账锁定快照。Pacta 内的合同报价行与运费、杂费、差额仅作为履约与下游对账原始输入，受 Pacta 细分功能权限与 PassAuth 组织汇报树（`subordinateAccountIds`）服务端强制隔离。
- **与 Richer / FormDesk / Stoka / Folio 的分工**：日常合同录入与发运履约闭环归属 Pacta，业务员不再回 Richer 录合同或录运费；[Richer 业务规则](./richer-rules.md) 收口为管理层与财务的只读看数、经营毛利与最大现金占用分析、收付款提醒与结算核销。

### 不应显示

- Richer 经营毛利、毛利率、最大现金占用及对账锁定快照。
- 子软件内固定角色选择器（全站仅展示「系统管理员 / 普通用户」两档系统身份）。
- PassAuth 共享账号创建、改密或跨应用模块开通管理。

## UI 规范适配

| 主规范来源 | 本软件做法 | 原因 |
|---|---|---|
| [模块和导航规则](../ui/trada-ui-design-system.md#模块与导航) | 侧栏采用五分组导航：「合同管理」（合同录入、合同归组、合同台账）、「订单与运输」（制单台、订单管理、提货与运输、待归属单据配 `PendingCountBadge`）、「费用与差额」（整车运费、业务杂费、货损与差额）、「Folio」（往来集团、往来主体、我方主体、产品、仓库、印章与签名）、「设置与管理」（偏好设置、管理员可见 `Pacta 设置`）；顶层视图写入 `?view=`，`contract-entry` 与 `draft` 在切页时保持 DOM 常驻隐藏 | 防止切换菜单丢失未保存的合同录入或制单草稿 |
| [模块和导航规则](../ui/trada-ui-design-system.md#模块与导航) | 四处 L2a 页内 `DocumentTabsBar` 多单据标签栏：合同录入（多草稿并行与实时标签名）、合同归组（归组总览 + 业务项目详情/新建标签）、合同台账（台账列表 + 合同详情标签 + `+` 新录入合同标签）、制单台（多制单草稿标签），严格限制在各自左侧菜单页内开合 | 业务员需在同一模块内并行对照多份草稿或合同详情，绝不跨左侧 L1 菜单混跳 |
| [例外治理](../ui/trada-ui-design-system.md#例外治理) | 同源制单台双栏画布与固定纸张预览（`PactaDraftWorkbenchPage`）与 FormDesk 共用 `frontend/integrations/logisticsDocumentPreview`：1080px 横版 A4《提货委托书》一张、《送货单》按车分页、纸内快速编辑与放大预览弹窗；纸面沿用正式单据 `/` 缺值、`YYYY/MM/DD` 日期与居中排版 | 纸面即导出 PDF 的正式单据版式，不套用交互数据表对齐与 `—` 约定 |
| [圆角、间距、密度](../ui/trada-ui-design-system.md#圆角间距与密度) | 制单台底部挂载粘性交付坞（Delivery Dock），左侧展示批次编辑上下文与完成度，右侧依次为微符号缺项检查（`FloatingPopover placement="top-end"` 向上展开）、签章设置、保存/更新待排车订单与制单导出主按钮 | 将低干扰状态与高频交付动作收口在底栏，释放首屏纸张预览空间 |
| [常驻动态摘要](../ui/trada-ui-design-system.md#常驻动态摘要) | 不接入 `DynamicSummary`；待归属单据计数通过侧栏 `PendingCountBadge` 提示，各业务表直接在工具条与行内 `MicroStatus` 表达余量与对账状态 | 履约台账无全站跨业务经营摘要需求，不为凑数伪造 KPI 卡 |
| [全站数字、金额与日期时间展示规则](../ui/trada-ui-design-system.md#数字金额与日期时间展示) | 包装数量（箱/桶/袋/件，取自合同 `agreedUnit` 或产品 `packageUnit`）按整数千分位展示，重量按「吨」最多 3 位小数展示（并列写为 `1,200 箱 / 19.2 吨`，超发以危险色明确写出 `超发 N 箱`）；合同与费用金额显式传 ISO 币种（`CNY`/`USD`/`HKD`/`EUR`），禁默认 `CNY`；日期与时间统一采用 `Asia/Shanghai` | 防止不同币种静默混算、超发负号歧义及 UTC 时区差 8 小时问题 |
