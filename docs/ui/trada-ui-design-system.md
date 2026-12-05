# Trada UI 设计规范

本文是 Trada 全站 10 个运行中应用（PassAuth、FormDesk、Stoka、Seal、Expenses、Richer、Calculator、Folio、Label、Pacta）及未来新增应用的**唯一完整 UI 规范**。硬约束速查见 [DESIGN.md](../../DESIGN.md)；`@trada/ui` 声明导出、Props 与令牌以 `trada/design-system/package.json#exports`、源码 TypeScript 类型、`src/styles/*.css` 及 [llms.txt](../../trada/design-system/llms.txt) 为唯一机器来源，本文不重复抄写 API 字典或 CSS 变量清单。

## 设计原则

1. **工具优先、高密度运营工作台**：首屏直接进入业务工作区，异常、逾期与阻断前置；不做营销页、大 Hero、装饰插画或低密度卡片流（不把交互数据表改造成松散卡片列表）。
2. **零框套框与发丝级边界**：严禁在 `Panel` 或卡片内再套带四边实线边框的盒子。视觉层级优先用间距、排版权重、浅底色（`--color-surface-subtle` / `--color-surface-alt`）与极轻发丝界（`--color-border-hairline`）区分；仅保留可编辑输入框/下拉框细边（`--color-border-input`）、表格横向行底线（`--color-divider-row`）与 Modal/Drawer 底部操作栏细线。
3. **单一真相与防冗余**：不添加解释界面自身用途的副标题或问号气泡；业务适配登记在各软件 `docs/domain/<app>-rules.md` 的「UI 规范适配」，共享组件 seam 例外仅登记在本文「例外治理」。

## 壳层与导航

- **共享壳层（`AppShell`）**：桌面侧栏默认展开 `184px`、折叠 `72px`；`<= 1023px` 隐藏桌面侧栏转为顶部 sticky 移动导航，手机底部抽屉/弹层断点 `<= 767px`。侧栏按业务域分组（`SidebarNavGroup` / `SidebarFolioGroup`），底部分组统一命名「设置与管理」；左下角展示「所有应用」切换器（`AppSwitchMenu` 顶栏单列居中「应用选择」）、两档系统身份（`SidebarUserMenu`）、子版本号与「N 人在线」。
- **三级导航边界**：
  1. **L1 左侧托盘**：专责独立业务模块，顶层视图写入 URL 支持刷新定位与非法值回落。
  2. **L2a 页内多单据标签栏（`DocumentTabsBar` / `WorkspaceTabsPage variant="document"`）**：单页内并行开合多份单据/草稿，固定主台账、保留未保存草稿圆点、关闭 `×` 与新建 `+`，**严禁跨左侧 L1 菜单混跳**。
  3. **L2b 页内子视图标签栏（`WorkspaceTabsPage variant="default"`）**：采用融于页面底色（`--color-app-bg`）的「阶梯微压浮雕」横向标签栏（无通栏灰底槽、无顶部黑条、隐藏底部滑动细线；未激活微沉、激活微凸暖白面板），页面级右侧操作收归顶栏 `actions` / `actionsRef` 插槽并配左侧竖向分隔线，**禁止在标签栏上下再套 `<Page action>` 双层顶栏**（覆盖 `frontend/apps/*` 与 `frontend/integrations/*`）。
  4. **L3 列表筛选下沉**：状态/分类/日期筛选必须下沉至 `TableToolbar` 的 `ChoiceSelectControl` / `SegmentedControl` 或表头列漏斗筛选，**严禁占顶层 `WorkspaceTabsPage`**。
- **切页动效与骨架**：同软件切页与横向标签切换统一使用总时长 `1000ms` 的自上而下错峰滑入动效（桌面 `-5px -> 0`、窄屏 `-4px -> 0`，曲线 `cubic-bezier(0.25, 1, 0.5, 1)`，容器 `overflow-x: clip`，常态零残留 `transform`）；冷缓存或慢接口页面点击后 0ms 立即切入新页框架与轻量骨架（`LoadingState variant="page"`），骨架入场与数据加载并行不阻塞。所有动效服从 `prefers-reduced-motion: reduce` 静态清晰降级。

## 视觉基础与共享原语边界

- **主题、色值与字体**：消费 `@trada/ui/styles/tokens.css` 与四品牌预设（`turquoise` 默认 / `indigo` / `terracotta` / `graphite`），字体经共享 `/trada/fonts/` 加载，图标用 `lucide-react`（硬编码色值、本地 `--accent`、原生表单控件、`<Page showTitle>`、`indicator="dot"`、Toast 缺 `tone`、单区多 `primary`、横栏双层字段、直接嵌套 `<Panel>`、`navigator.clipboard.writeText` 与裸 `.toLocale*`/JSX `.toFixed` 均由 ESLint 与 `trada/design-system` 自动化守卫强制拦截）。
- **数字、金额与日期时间**：统一经 `@trada/ui/format` 渲染与 `sumSameCurrency` 同币种汇总；数值列右对齐启用 `tabular-nums`；缺失/未知统一显示 `—`（**严禁将 `null` 静默显示为 `0` 或 `0.00`**）；金额显式带 ISO 币种，**严禁默认回退 `CNY` 或跨币种相加**；仅明确业务风险负值着危险色并配语义文字。
- **提交、浮层与原件关联**：弹窗底部按钮位于表单外时通过 `form={formId}` 绑定 `FormGrid` 唯一 `onSubmit`；提交失败调用 `focusFirstInvalidField` 一次聚焦；表格多行菜单共享单一 `useOverlayHandle`（不每行挂载浮层，不引入悬停展开多级子菜单）；中高危批量/不可逆动作优先复用 `HoldConfirmButton` / `ConfirmDialog confirmMode="hold"`；`@trada/ui/evidence` 仅操作预览容器内部滚动与聚焦，严禁编造置信度或自动改写业务值。

## 表格与页面布局判断

- **窄屏表格与弹层**：`DataTable` 保持可读列宽 + 冻结首列横滑（`stickyFirstColumn`），不打碎为卡片列表；`TableToolbar` 多参数清除须在单一 reset 回调内原子更新，避免旧闭包覆盖。`Drawer` 窄屏默认底部抽屉，复杂 `Modal` 用 `mobilePresentation="sheet"`，列筛选用 `mobileSheet`。
- **页头、交付坞与摘要**：`Page` 默认标题 `sr-only`，不写自解释副标题或堆放问号气泡（仅不可自明的公式/口径每分组至多一个 `Panel.titleHint` / `HelpTip`）。高密度工作台可将低干扰状态（`SyncStatusBar`）与高频交付动作沉入底部粘性交付坞（浮层 `placement="top-end"`）；无跨记录经营指标的应用改用 `PendingCountBadge` 与行内微状态。
- **文案与错误脱敏**：唯一业务定名见 [CONTEXT.md](../../CONTEXT.md)；原始 HTTP 状态码、数据库异常、内部 UUID、`authUserId` 与权限 key 不暴露给普通业务用户。
- **状态与通知**：加载/空/错/无权限统一用 `LoadingState`、`EmptyState`、`ErrorState`、`PermissionGate`、`FullscreenState`；仅严重阻断态允许 `blocker` 衬极淡底色；全站圆点仅保留「N 人在线」与多单据「未保存草稿」两处。

## 信息可信、刷新与编辑契约

1. **信息可信度**：同一视图明确区分「已生效/已确认」与「建议/预测/AI 识别待确认」；缺失、未知或无权数据用 `—` 或明确状态表达，不补零、不伪造日期精度。
2. **后台刷新与缓存**：同一查询后台刷新保留当前内容、筛选与滚动位置；网络/5xx 失败可保留上次已确认结果但必须标明「数据待确认」与更新时间；4xx 权限/参数拒绝立即清除无权结果并说明原因；迟到响应不得覆盖新查询。
3. **编辑与 dirty 五态生命周期**：严格区分已保存基线、内存草稿、正在提交、提交成功、提交失败、冲突/未知结果：
   - 初始读取建立基线，用户输入仅改内存草稿（未经明确设计不写入 `localStorage`/`sessionStorage`）；
   - 仅服务端确认成功后更新基线并清 dirty；服务端提交结果未知时保留草稿与基线并显示「结果待确认」，禁止作为普通可重试失败；
   - 后台刷新严禁静默覆盖本地草稿；离开/关闭脏表单提供明确保留、保存或放弃路径（`onBeforeClose` 可调用 `event.cancel()` 拦截）；
   - 乐观并发、版本冲突解决归 App 持有，共享层不自动合并草稿；
   - **401 / 闲置 / 跨标签页撤销是硬门禁**：立即弹出不可关闭 `SessionExpiredDialog` 阻断交互，绝不被 dirty 确认弹窗拦截或延迟。

## 权限展示

全站仅展示两档系统身份（`系统管理员` / `普通用户`），取消全部子应用固定角色单选；自定义侧栏备注经 `@trada/ui/displayRemark` 去重且仅作辅助说明，不替代系统身份或暗示授权。权限归属与 PassAuth 转发边界见 [统一认证与权限边界](../architecture/auth-boundaries.md)。

## 例外治理

例外必须同时具备显式 API/prop、明确 owner、可验证理由与退出条件；只豁免表中声明的组件 seam，不豁免可访问性、后端鉴权、z-index、滚动条、状态反馈或响应式要求。各软件业务 UI 适配见对应 `docs/domain/<app>-rules.md`。

| 范围 | 当前例外 | Owner | 理由 | 退出条件 |
| --- | --- | --- | --- | --- |
| PassAuth 认证全屏页（登录、强制改密） | 使用 `authentication.css` 的 `.login-shell` / `.login-panel` 渲染可见 `h1` 与品牌眉题，不经 `Page` | Platform | 位于 `AppShell` 之外，无侧栏命名当前页面 | `@trada/ui/authScreens` 统一接管标题渲染后删除 |
| Seal PDF 用印画布 | 工作台页内专用并排画布 surface，不改造成通用 `Panel` / `Modal` | Seal | 需要 50–200% 缩放、拖放、旋转、40mm 参考框、骑缝章联动和缩略图条，见 [seal-rules.md](../domain/seal-rules.md#ui-规范适配) | 出现至少两个长期 PDF 图层画布消费者且共同不变量稳定后重评 |
| 物流单据固定纸张预览 | `frontend/integrations/logisticsDocumentPreview/` 固定 `1080px` 横版 A4 纸张几何、纸内快编与放大预览 surface | FormDesk / Pacta | 《提货委托书》与《送货单》保持 `297:210` 正式打印比例与按车分页语义，见 [formdesk-rules.md](../domain/formdesk-rules.md#ui-规范适配) 与 [pacta-rules.md](../domain/pacta-rules.md#ui-规范适配) | 共享 `Modal` 与输入原语覆盖固定比例纸面并完成双端宽窄屏与真实 PDF 回归后评估上移 `@trada/ui` |
| FormDesk 顶层页面 hash 路由 | 顶层视图写入 `#<view>`，页内 Tab 用 `?tab=` | FormDesk | 既有入口与历史视图键仍需兼容重定向 | 迁移至共享 `URLSearchParams` 导航并保留旧 hash 重定向后删除 |

## 新软件接入

1. 在 `trada/foundation/shared/src/app-manifest.json` 注册新 App（保持 `runtimeEnabled: false`、`grantable: false`），运行 `npm run generate:app-manifest` 与 `npm run check:architecture`。
2. `main.tsx` 先调用 `installMobileRefresh()`，按 `@trada/ui/motion.css` → `@trada/ui/styles.css` → `@trada/ui/toast.css` → 本应用样式顺序引入，挂载唯一 `ToastProvider` 并包裹 `ReadOnlyPreviewBoundary`；`index.html` 配分色深底 SVG favicon、PWA 图标与 `<title><label>｜<chineseName></title>`。
3. `App.tsx` 接入 `AppShell`、`SidebarNavGroup`、`AppSwitchMenu`、`SidebarUserMenu`、`AccountThemeProvider`、`FeishuSettingsProvider` 及 `@trada/ui/sessionGuard`（401/闲置/跨标签退出硬门禁），首屏直入业务工作台并在 `App.test.tsx` 补刷新定位回归。
4. 新建 `docs/domain/<key>-rules.md` 登记业务口径与「UI 规范适配」，同步更新 `CONTEXT.md` 与 `docs/README.md`，并跑绿 `npm --workspace ./trada/design-system test` 与 `npm run verify:affected -- --base <sha>`。
