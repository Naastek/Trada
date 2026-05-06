# Trada UI 设计规范与新软件接入规范

本文档约束 Trada 平台下已有 UI 软件和未来新增软件。当前适用范围包括 PassAuth、FormDesk、Stoka，以及未来平行于 `apps/formdesk/` 和 `apps/stoka/` 的新应用。

> Stoka 模块 UX 重构方案（覆盖率色板、抽屉、矩阵、出库登记等组件）见 [stoka-ux-redesign-plan.md](stoka-ux-redesign-plan.md)。当前 Stoka 已落地覆盖看板、周度矩阵、计划快照对比和出库登记，相关 token 与组件规范以本文为准。

## 设计目标

- UI 统一：同一平台内的壳层、导航、控件、状态反馈和权限展示使用同一套视觉语言。
- 边界清晰：共享平台只展示和转发模块权限，不持久化 FormDesk 或 Stoka 的业务权限。
- 工具优先：这是内部运营软件，不做营销页、大 Hero、装饰性插画或低密度展示。
- 新软件可接入：新应用按本文档创建页面后，应能和 FormDesk、Stoka、PassAuth 保持一致的 UX、视觉和模块边界。

## 当前软件定义

### PassAuth

PassAuth 是统一账号和权限入口。

应显示：

- 账号用户名、显示名、账号状态、账户类型。
- 新增账号入口；初始密码只用于创建请求，不在 UI 中回显。
- FormDesk、Stoka 的模块访问授权。
- 通过模块内部 API 查询到的业务权限摘要。
- FormDesk 客户权限选择。
- Stoka 角色、Stoka 本地状态，以及角色对应权限明细。

不应显示或保存：

- FormDesk 电话、签章、主体资料、客户资料字段。
- Stoka 业务表、备份文件、操作日志明细、原始权限 JSON。
- `role-only` 等内部结构字段。
- 任何模块业务权限在 platform/auth 中的持久化副本。

### FormDesk

FormDesk 是制单台，承担新单录入、资料维护、预览和 PDF 导出。

应显示：

- 制单相关工作区、资料维护、账号/个人设置。
- 当前账号的 FormDesk 角色、客户权限和签名。
- 与当前账号可访问客户有关的资料和单据。
- 软件切换入口和账号退出入口。

不应显示：

- 账号创建、平台账号状态、密码修改或重置入口。
- 其他账号的签名、客户权限或模拟账号入口。
- Stoka 角色、库存、需求、船期、备份和操作日志。
- PassAuth 的共享账号管理细节。

### Stoka

Stoka 是进销存/调度应用，承担库存、需求、供应、参数、主数据、日志和备份。

应显示：

- 总览、数据录入、建议与预警、基础配置、系统管理。
- 当前角色允许访问的导航项和操作。
- 系统设置中的主题、侧栏折叠和备份管理。

不应显示：

- FormDesk 电话、签章、制单客户权限。
- PassAuth 共享账号字段，除非是模块内部账号映射需要。
- 本地账号管理、创建账号、修改密码、删除账号、角色编辑入口。

## 模块和导航规则

- 每个软件首屏是实际工作界面，不是营销落地页。
- 主导航按业务域分组，避免重复入口。设置类页面归入系统设置，业务参数归入参数管理。
- 同一动作只保留一个主要入口。重复的页脚主题切换、重复备份入口、重复权限文本都应删除。
- 顶部或侧栏的软件切换入口只显示软件名称和短动作，例如 `FormDesk / 制单`、`Stoka / 计划`、`PassAuth / 账号`。
- 删除、停用、恢复、重置密码等危险操作必须有明确文案和确认门槛。

## Shell 与侧边栏

所有桌面端软件使用同一套壳层尺寸：

```css
:root {
  --sidebar-width: 210px;
  --sidebar-collapsed-width: 72px;
}
```

- 默认侧栏宽度：`210px`。
- 折叠侧栏宽度：`72px`。
- 桌面端侧栏必须支持折叠，但默认不支持拖拽调节宽度。
- 折叠控件必须放在侧栏品牌区同一行，使用 `PanelLeftClose` / `PanelLeftOpen` 或同语义图标，并提供 `aria-label` 或 `title`。
- 折叠时只保留图标和必要的图标按钮；文字、软件切换详情和用户详情隐藏。
- 桌面端侧栏固定在左侧，内容区使用 `grid-template-columns: var(--sidebar-width) minmax(0, 1fr)`。
- 小屏断点统一使用 `1023px`。小屏隐藏桌面侧栏，使用顶部移动菜单。
- 移动菜单为顶部 sticky header，不把完整侧栏改成页面顶部全宽列表。
- 移动菜单必须提供软件切换入口；桌面侧栏隐藏后，FormDesk、Stoka、PassAuth 仍必须可从小屏界面互相跳转。

## 视觉规范

### 主题

统一保留三套主题：

- `sage`：默认松石绿。
- `blue`：海港蓝。
- `clay`：暖陶土。

主题必须按账号保存。新软件如果支持主题切换，应使用账号级存储 key，不应用一个全局 key 覆盖所有账号。

### 色彩 Token

新软件至少提供以下 token，并保持语义一致：

```css
:root {
  --color-brand: #1f6f68;
  --color-brand-strong: #10362c;
  --color-brand-contrast: #fffdf8;
  --color-app-bg: #f6f3ed;
  --color-surface: #fffdf8;
  --color-surface-alt: #fbfaf6;
  --color-sidebar-bg: #102f27;
  --color-sidebar-text: #f7f4ec;
  --color-sidebar-muted: rgba(247, 244, 236, 0.68);
  --color-sidebar-hover: rgba(247, 244, 236, 0.12);
  --color-text: #17231f;
  --color-heading: #253631;
  --color-text-secondary: #40514b;
  --color-text-muted: #6c7a75;
  --color-border-panel: rgba(16, 54, 44, 0.09);
  --color-border-medium: rgba(16, 54, 44, 0.18);
}
```

### 圆角、间距、密度

- 卡片、面板、弹窗、软件切换菜单：`8px` 圆角。
- 输入框、按钮、表格内控件：`6px` 圆角。
- 图标容器：`6px` 或 `7px` 圆角。
- 默认控件高度：`34px` 到 `36px`；移动端可提升到 `42px`。
- 页面保持紧凑表格优先，不使用大面积装饰背景。

### 图标

- 按钮优先使用 `lucide-react` 图标。
- 侧栏折叠、退出、搜索、保存、删除、设置、菜单等通用动作必须用图标表达。
- 图标按钮必须有 `aria-label` 或 `title`。

### 运营状态组件

Stoka 的覆盖率状态组件作为平台运营工具的参考组件：

- 覆盖率色板使用 `--coverage-covered-*`、`--coverage-warning-*`、`--coverage-risk-*`、`--coverage-critical-*`、`--coverage-missing-*` token。
- 覆盖率阈值：`>=100%` 为已覆盖，`80-99.9%` 为需关注，`50-79.9%` 为有风险，`0-49.9%` 为高风险，`0%` 为无覆盖。
- 覆盖型页面优先使用 `CoverageBadge`、`StatusCell`、`LensSwitch`、`DrillDrawer`、`MiniTimeline` 这类可复用组件；主屏只显示摘要，明细走抽屉。
- 内部会议/全屏展示不新增独立营销式投屏页；浏览器全屏下，覆盖看板和周度矩阵自身要保持 16px 以上正文、28px 以上关键数字和可读对比度。
- 数据加载、空数据、错误和危险确认必须有明确状态组件，不用静默空表代替失败。

## 权限展示规则

PassAuth 只作为统一入口展示和转发业务权限：

- FormDesk 客户权限由 FormDesk 返回和保存。
- Stoka 角色和权限明细由 Stoka 返回和保存。
- Platform/auth 不保存模块业务权限，只保存共享账号、显示名、共享状态、平台管理员标记、模块访问授权和 session。

Stoka 权限展示结构应包含：

```ts
type StokaRolePermissionSet = {
  role: StokaRole
  label: string
  permissions: Array<{ label: string; access: string }>
}
```

PassAuth 中 Stoka 角色选择器下方必须显示“角色权限明细”。该区域显示当前所选角色的权限条目，例如“需求、分配、缺口处理 / 读写”“总览、缺口、预警 / 只读”。不得展示原始 JSON 或内部 mode 字段。

## 新软件接入规则

新建平行软件时，按以下顺序落地：

1. 在 `apps/<app-name>/` 创建应用，保持自己的服务、数据、日志、备份和业务权限边界。
2. 共享身份只接收 `authUserId`，不要把业务权限写入 platform/auth。
3. 路由接入平台软件切换入口，新增 `<AppName> / <短动作>`。
4. 使用本文档的主题 token、侧栏宽度、移动端顶部菜单、圆角和控件密度。
5. 首屏直接进入业务工作台，不做 landing page。
6. 导航按业务域分组，避免重复入口；设置统一进入系统设置。
7. 账号生命周期统一接入 PassAuth：创建账号、共享状态、密码修改或重置不在新软件内实现。
8. 新软件只保留本应用 profile 绑定和自助资料；业务权限如需统一管理，提供内部管理 API，由 PassAuth 调用并显示摘要，权限仍由本应用保存。
9. 提供加载、空状态、错误、无权限、保存成功和危险确认状态。
10. 写测试锁定 shell token、移动菜单、权限边界和关键业务操作。
11. 接入前跑该应用测试；跨 platform/auth 或共享切换时跑相关根目录验证。

## 验收清单

- 桌面默认侧栏是 `210px`，折叠是 `72px`，且有可访问的折叠/展开按钮。
- 小屏 `1023px` 以下隐藏桌面侧栏，并显示顶部移动菜单。
- 小屏移动菜单中仍可切换 `FormDesk / 制单`、`Stoka / 计划`、`PassAuth / 账号`。
- 页面没有重复入口、重复主题切换或无必要页脚控件。
- 主题只有 `sage`、`blue`、`clay`，且按账号保存。
- 圆角符合 `8px` 面板、`6px` 控件的规则。
- PassAuth 不显示模块内部原始 JSON。
- PassAuth 中 Stoka 角色展示权限明细。
- 共享 auth 不持久化 FormDesk/Stoka 或新软件业务权限。
- 新软件的业务数据和权限校验留在本应用。
