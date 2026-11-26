# Trada 手机网页端与 PWA 触控手势、输入预览及独立壳层排查对照清单

本文记录本次针对 `kuratlielia/arc-library`（MIT）及成熟移动端 Web / PWA 交互实践的横向排查结果、已定 5 项落地实现、新挖掘并入的高价值零风险项，以及基于 Trada `DESIGN.md` 与高密度工作台契约明确排除的做法。

## 架构与边界遵循

- **零外部重型 UI 运行时**：未引入 `framer-motion`、`@radix-ui/*`、`vaul`、`sonner` 等外部包，全部在 `@trada/ui` 内以原生 TypeScript + CSS 实现，并完整遵循 `prefers-reduced-motion: reduce` 降级与 `--trada-motion-ease-spring` 临界阻尼曲线。
- **共享层统一生效、不侵入业务页面**：改动聚焦 `trada/design-system/`、`frontend/apps/platform/static/` 与 10 个子应用入口壳 `frontend/apps/*/index.html`，未改动各子应用业务 `src/` 目录，与并行业务单（#287–#294）零冲突。
- **严守安全与契约边界**：`service-worker.js` 严格保持不缓存任何鉴权页面、API 响应或业务数据；维持桌面 `32px` / 窄屏粗指针 `42px`–`44px` 轨道契约、8px 圆角阶梯（底部弹层顶角统一为 `16px 16px 0 0`）与零冗余文案规范。

---

## 一、已锁定首批 5 项落地明细

| 编号 | 落地项目 | 涉及共享底座 / 壳层文件 | 关键实现细节 | 无障碍与降级保障 |
|---|---|---|---|---|
| ① | **底部弹层顶部拖拽条跟手下拉收起、遮罩随距离渐淡与阻尼回弹** | `trada/design-system/src/floating.tsx`、`surfaces.tsx`、`motion.tsx`、`styles/components/dialogs.css`、`styles/floating.css` | 统一抽象 `useBottomSheetDrag`，覆盖 `Drawer`（`side="bottom"` / `mobilePlacement="bottom"`）、`Modal`（`mobilePresentation="sheet"`）与 `FloatingPopover`（`mobileSheet`）。提供高触达 `.trada-sheet-handle-zone` 拖拽区与标题栏拖拽：下拉 1:1 跟手位移并按距离线性渐淡遮罩（`--trada-sheet-backdrop-opacity`），上拉采用双曲橡皮筋阻力，松手按距离或速度阈值收起，未达阈值以临界阻尼回弹。 | 严格尊重 `closeOnBackdrop` / `hideCloseButton`；按钮/链接区域不劫持点击；`prefers-reduced-motion: reduce` 关闭回弹过渡；保留 `Escape` 与焦点回退。 |
| ② | **下拉刷新橡皮筋阻尼 + 蓄力旋转指示器，以及顶部轻提示滑入与上滑轻扫关闭** | `trada/design-system/src/mobileRefresh.ts`、`styles/base.css`、`toast.tsx`、`toast.css`、`motion.css` | 下拉刷新升级为双曲橡皮筋阻尼曲线（渐近上限 `84px`），实时写入 `--trada-pull-progress`（`0..1`）与 `data-trada-pull-ready`，用纯 CSS `conic-gradient` 进度环随下拉角度旋转蓄力，达阈值变色放大，松手临界阻尼回位；保留 `trada:before-page-refresh` 未保存草稿拦截。Toast 升级临界阻尼入场，非 `loading` 轻提示支持向上轻扫跟手渐隐关闭与未达阈值弹簧回位。 | `.trada-pull-refresh` 文本内容保持纯净（兼容无障碍 `role="status"`）；`loading` 态 Toast 禁止误划关闭；`prefers-reduced-motion: reduce` 禁用旋转与弹回动画；`mobileRefresh.ts` 保持零外部依赖确保 `dist-selector/install.js` 独立可用。 |
| ③ | **全站各子应用 PWA 直装、长按桌面图标快捷入口与状态栏颜色实时同步** | `frontend/apps/platform/static/manifest.webmanifest`、`install.js`、`index.html`、`frontend/apps/*/index.html`、`trada/design-system/src/theme.tsx` | 全部 10 个运行中子应用入口 HTML 补齐 `manifest`、`apple-touch-icon`、`theme-color`、`mobile-web-app-capable` 及 `install.js` 模块挂载；`install.js` 增加缺失启动器节点守卫，在子应用中仅注册 `/trada/service-worker.js` 不误触发启动器逻辑。`manifest.webmanifest` 按 `app-manifest.json` 对齐补齐常用业务软件 `shortcuts`（制单、计划、费用报销、用印归档、资料中心、管理会计）。`ThemeProvider` 切换四套品牌色（松石绿/靛蓝/赭石/石墨）及深浅模式时实时同步 `<meta name="theme-color">`（8 组精确色值对齐 `tokens.css` 的 `--color-sidebar-bg`）。 | `apple-mobile-web-app-status-bar-style` 采用 `default` 配合动态深色 `theme-color`，避免浅色顶栏下强制白字不可读；不新增 Nginx 路由，与现有部署契约完全兼容。 |
| ④ | **手机端可横滑页签栏与分段切换器左右边缘自动渐隐遮罩提示** | `trada/design-system/src/styles/workspaceTabs.css`、`controls.tsx`、`styles/components/controls.css` | `WorkspaceTabsPage` 利用 `ScrollArea` 的 `data-scrolled-x` / `data-scrolled-x-end` 实现左右双侧 `mask-image` 透明渐隐遮罩；`SegmentedControl` 补充横向滚动边界状态跟踪（`data-can-scroll-x` / `data-scrolled-x` / `data-scrolled-x-end`）、触控惯性滚动、选中项自动滚入可视区及同款双侧 `mask-image` 渐隐。 | `mask-image` 仅引用语义令牌 `var(--color-text)`，在浅色、深色及任意表面底色下零色差；不阻挡指针点击与键盘方向键切换。 |
| ⑤ | **关键触点极轻微触感震动反馈与静默降级** | `trada/design-system/src/haptics.ts`、`checkbox.tsx`、`controls.tsx`、`form.tsx`、`mobileRefresh.ts`、`floating.tsx`、`toast.tsx` | 新增基础层 `triggerHaptic`（`selection` 8ms / `confirm` 12ms / `boundary` `[10,28,10]` / `refresh` 14ms），仅在 `Switch` 拨动、`CopyButton` 复制成功、`NumericControl` 步进器触碰上下限、下拉刷新蓄满瞬间（上升沿单次触发）以及底部弹层/Toast 手势收起确认时触发。 | 不支持 `navigator.vibrate` 的设备（如 iOS Safari、桌面端）或开启 `prefers-reduced-motion: reduce` 时静默空操作，零报错。 |

---

## 二、横向深挖并直接并入的高价值零风险项

| 编号 | 新挖掘并入项 | 来源参考 | 涉及文件 | 价值与 Trada 业务契合点 |
|---|---|---|---|---|
| ⑥ | **移动端输入法精确键位（`inputMode` / `enterKeyHint`）与全场景 iOS `<16px` 防自动放大** | 成熟移动端表单实践 / Arc 输入体验 | `searchField.tsx`、`form.tsx`、`controls.tsx`、`styles/components/responsive.css` | `SearchField` 补齐 `enterKeyHint="search"` + `inputMode="search"` + 禁用自动首字母大写/拼写纠错；`Field` 按 `type`（`email`/`tel`/`url`/`search`/`number`）自动推断 `inputMode` 并支持 `enterKeyHint`；`NumericControl`、`DateInput`、`MonthInput`、`InlineEdit` 默认 `enterKeyHint="done"`。CSS 将 `font-size: max(16px, 1em)` 覆盖面从 `<= 767px` 扩展到 `@media (max-width: 1023px), (pointer: coarse)` 且补全 `.trada-floating-surface` 内输入框与 `.trada-inline-edit__input`，消除 iPhone 与 iPad 触屏输入框聚焦自动放大问题，桌面细指针保持 `13px`。 |
| ⑦ | **单据/原件预览触控双指缩放、放大平移与双击切换（`useDocumentTouchZoom`）+ 工具栏触达放大** | 移动文档预览最佳实践 / Expenses & Buttercheck & Seal 场景 | `evidence.tsx`、`styles/components/surfaces.css` | 在 `@trada/ui/evidence` 新增容器级 `useDocumentTouchZoom` Hook：1x 时保留原生页面滚动，双指捏合围绕中心点平滑缩放，放大态（`> 1x`）单指拖拽平移容器，双击快速切换 `1x ↔ 1.75x`（含微震反馈）。同步在粗指针/窄屏下将 `DocumentViewportToolbar` 按钮触达尺寸由 `26px` 升级至 `36px`，现有单据工作台零改动即获益。 |
| ⑧ | **软键盘 `visualViewport` 全局避让补齐** | 移动端 PWA 表单输入实践 | `styles/shell.css`、`styles/components/dialogs.css`、`toast.css`、`styles/floating.css` | 补齐 `.trada-release-update`、`.permission-debug-floating`、`.logout-error-banner` 对 `--trada-viewport-bottom` 的避让，顶部 `.trada-toast-viewport` 纳入 `--trada-viewport-top` 避免 iOS 视口上推后遮挡；底部弹层底栏在软键盘弹起时自动抵消重复安全区留白（`max(0px, env(safe-area-inset-bottom) - var(--trada-viewport-bottom))`），并增加 `scroll-padding-block: 16px`。 |
| ⑨ | **自适应全出血 `maskable` 桌面图标重构** | W3C Web App Manifest / Maskable.app 规范 | `frontend/apps/platform/static/install-192.png`、`install-512.png`、`manifest.webmanifest` | 原图标含透明圆角，在 Android `maskable` 裁切与 iOS `apple-touch-icon` 渲染中会出现角部黑边或白边。重构为全出血 `#15241f` 不透明画布、`T` 标居中于 80% 安全圆内，并在 manifest 中分别声明 `purpose: "any"` 与 `purpose: "maskable"`，无需新增 Nginx 路由即同时修复双端图标表现。 |
| ⑩ | **PWA 独立窗口（`display-mode: standalone`）触控与离线回退打磨** | iOS / Android Standalone PWA 工程实践 | `styles/base.css`、`frontend/apps/platform/static/service-worker.js` | 独立窗口下增加 `overscroll-behavior-x: none` 防止误触边缘弹性回弹，全局交互按钮/页签/开关去除系统默认 `-webkit-tap-highlight-color` 灰块并在粗指针下防止拖拽把手误选中文本（正文、表格与输入框完整保留可选中复制）；离线回退页补齐 `viewport-fit=cover`、`theme-color` 与 `prefers-color-scheme: dark` 深色适配，且严格维持零业务缓存边界。 |
| ⑪ | **底座护栏修复（8px 圆角规范 & 浮层零外部依赖）** | 仓库既有门禁 `design-tokens.test.mjs` / `floating-governance.test.mjs` | `styles/components/dialogs.css`、`styles/floating.css`、`floating.tsx` | 将底部弹层顶角由 `14px` 规范为 8px 阶梯的 `16px 16px 0 0`；将 `floating.tsx` 关闭按钮改为轻量内联 SVG 去除 `lucide-react` 依赖，使共享底座两项既有治理门禁恢复全绿。 |

---

## 三、明确排除的做法及排除依据

| 序号 | 排查过的外部常见做法 | 排除依据（结合 Trada 规范与业务场景） |
|---|---|---|
| 1 | 引入 `framer-motion` / `vaul` / `sonner` / `@radix-ui/*` | 违反 `DESIGN.md` 与 `architecture-catalog.test.mjs` 外部依赖门禁；体积重且会与 `@trada/ui` 既有的焦点的捕获、嵌套 Portal 与 `prefers-reduced-motion` 契约产生双重实现冲突。 |
| 2 | 表格行左右滑动呼出删除/编辑按钮（Swipe-to-Reveal / Swipe-to-Delete） | 直接冲突于 `#279` 确立的全站窄屏表格契约（**可读列宽 + 冻结首列横滑**）：表格内水平滑动必须用于流畅浏览数据列，且财务/库存/用印删除操作必须经过明确危险确认门槛，不可由手势误触发。 |
| 3 | 将业务数据表在手机端改造成堆叠卡片列表 | 违反 `DESIGN.md` 硬约束（「交互数据表保持紧凑可读，不把表格行改造成卡片列表」），会破坏多列横向比对效率。 |
| 4 | 用底部固定 Tab 栏替代现有 `AppShell` 移动顶栏与分组菜单 | Trada 下辖 10 个业务应用，各应用导航数量与分层结构不同（如 Stoka 二级分组、PassAuth 管理分区），强制底部 Tab 会截断入口并压缩高密度运营表格的纵向可视面积。 |
| 5 | 在 `service-worker.js` 中缓存业务页面、API 响应或做离线写队列（Background Sync） | 违反 Trada 核心安全边界：所有业务资料与审批流须实时联网鉴权，禁止任何认证页面、接口响应或业务数据进入 Cache Storage，防止共享设备或会话撤销后的数据残留。 |
| 6 | 拦截 `beforeinstallprompt` 渲染常驻“安装 App”推广横幅 | 违反 `DESIGN.md` 零冗余提示与工具优先原则；10 个子应用入口全部声明标准 manifest 与 service worker 后，浏览器原生安装与“添加到主屏幕”已全站可达，无需再占工作区高度。 |
| 7 | 通过 `<meta name="viewport" content="..., maximum-scale=1, user-scalable=no">` 禁用缩放来防 iOS 输入框放大 | 违反 WCAG 无障碍要求，影响视力不便用户放大查看密集数据表与单据；已改用标准的粗指针/窄屏输入框 ≥ `16px` 方案根治。 |
| 8 | 过冲弹性（Overshoot Bounce）动效、视差缩放或点击音效 | 与 Trada 沉稳高效的运营工具定位及 `--trada-motion-ease-spring` 临界阻尼（零过冲）规范不符，办公室环境下音频反馈也属于干扰噪音。 |
