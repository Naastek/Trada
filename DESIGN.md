# Trada UI 硬约束速查（DESIGN.md）

本文件面向人和 AI 工具，提炼 Trada 全站 11 个子应用（PassAuth、FormDesk、Stoka、Seal、Expenses、Richer、Calculator、Folio、Buttercheck、Label、Pacta）的 UI 硬约束与取舍边界。详细组件契约、交互细则、护栏测试与例外登记以 [docs/ui/trada-ui-design-system.md](docs/ui/trada-ui-design-system.md) 为唯一规则来源；本文件不复制长规范，改动规则时先更新该唯一来源。

## 定位与视觉锚点

- **工具优先、高密度运营工作台**：首屏直接进入业务工作区，不做营销页、大 Hero、装饰插画或低密度展示；交互数据表保持紧凑可读，不把表格行改造成卡片列表。
- **主题与色彩**：消费 `@trada/ui/styles/tokens.css` 语义令牌与四套受控品牌预设——`turquoise`（松石绿，默认）、`indigo`（靛蓝）、`terracotta`（赭石）、`graphite`（石墨）；`ThemeProvider scheme` 提供受控明暗角色（账号偏好仅保存四品牌预设）。保留既有语义状态色与覆盖率色板，禁止各 App 私建主题或手写硬编码色值。
- **字体与图标**：统一使用 `@trada/ui/styles/typography.css` 自托管字体栈（正文 Hanken Grotesk + Noto Sans SC、衬线标题 Newsreader + Noto Serif SC、等宽 Spline Sans Mono + Noto Sans SC、数字 Space Grotesk）；图标统一使用 `lucide-react`。
- **壳层与几何**：桌面侧栏展开 `184px`、折叠 `72px`，小屏断点 `1023px`（手机底部抽屉/弹层断点 `767px`）；正文 `13px` / `1.5`，辅助文字 ≥ `12px`；控件高度 `--trada-control-height`（桌面 `32px`，窄屏/粗指针 `42px`，移动 Tab/菜单 ≥ `44px`）；面板圆角 `8px`、控件圆角 `6px`；单行横栏控件居中对齐于共享 `--trada-rail-height` 轨道，横栏内禁放带上方可见标签的双层表单字段，禁止挤压按钮或拆字换行。
- **滚动条、弹窗与下拉交互**：全站及内部浮层统一使用 `@trada/ui` `ScrollArea`「贴边零压盖 + 常态纤细（`4px`）悬停/拖拽变宽（`8px`）」定制滚动条，禁止各 App 裸露原生溢出滚动条；弹窗高度与内容自适应视口不裁切；下拉与筛选候选支持拼音首字母/全拼快查，少量选项直接展开无冗余滚动条。
- **窄屏表格与手机弹层**：全站手机/窄屏业务表格统一采用**可读列宽 + 冻结首列横滑**——由 `DataTableColumnGroup` 自动累加语义列最小宽度（`--trada-data-table-auto-min-width`），表头不截断，通过 `stickyFirstColumn` / `.trada-data-table--sticky-first-col` 固定首列并依托 `ScrollArea` 横滑态阴影平滑滚动；`Drawer` 窄屏默认转为底部抽屉（支持 `side="bottom"` / `mobilePlacement`），复杂表单 `Modal` 通过 `mobilePresentation="sheet"` 与列筛选 `FloatingPopover mobileSheet` 转为带安全区留白的底部弹层。
- **局部热更新与版本提示**：前端发布走静态分片热更新，不强行中断未刷新页面的操作；检测到新版本时通过右下角统一新版提示引导用户按需刷新。

## 全站默认防冗余硬约束

以下规则默认适用于全部 11 个运行中应用及未来新增应用：

1. **零框套框与发丝级边界**：全面禁止框套框（不得在 `Panel` 或卡片内再套带边框的盒子）。区块层级优先用间距、排版权重、浅底色（`--color-surface-subtle` / `--color-surface-alt`）与极轻发丝界（`--color-border-hairline`）区分；**仅保留**可编辑输入框/下拉框极细浅灰边（`--color-border-input`）、高密度表格横向极细行底线（`--color-divider-row`）以及 Modal/Drawer 底部操作栏细线。
2. **禁解释界面自身的副标题与问号说明气泡**：`Page` 默认标题 `sr-only`、无可见页头描述；主工作区页面、面板与表单不添加解释界面自身用途的副标题或说明段落（如“在这里管理…”、“点击下方按钮…”），也不默认在标签或标题旁堆放问号/信息说明气泡。仅当存在无法从标签本身读出的真实业务口径、计算公式或数据来源时，才使用共享 `Panel.titleHint` / `HelpTip`（每语义分组最多一个）；当前错误、阻断、权限限制与不可逆后果必须直接就地展示，不得藏进气泡。
3. **五级按钮分工与行级次要动作按意图显隐**：全站按钮严格分五级——① 实心主按钮（`Button variant="primary"`，每区块最多 1 个）；② 等高极细浅边次按钮（`Button variant="secondary"`）；③ 危险按钮分常态无框浅红字（`Button variant="danger-subtle"`，与新建/编辑分区）与确认框内实心红（`Button variant="danger"`）；④ 行内无框纯文字动作（`TextAction`，在密集数据表与树状视图中细指针桌面端默认静默隐藏、行 `:hover` / `:focus-within` 时显现并保留占位，触屏/粗指针常驻可见）；⑤ 无框纯图标钮（`IconButton`）与无外框分段切换条（`SegmentedControl`）。
4. **无外框零圆点纤细微符号状态**：全站业务状态统一使用无外框零圆点的纤细线性微符号 + 语义纯文字（`StatusBadge` / `MicroStatus`，默认 `indicator="icon"`；仅严重阻断态允许通过 `blocker` 衬无边极淡底色），淘汰带点小方框；全站仅保留侧栏底栏「N 人在线」总入口与多单据标签「未保存草稿」两处圆点。
5. **三级导航边界、阶梯微压浮雕横向标签栏与 1 秒自上而下依次滑入动效**：左侧托盘专责独立业务模块；单页内多单据开合（`DocumentTabsBar` / `WorkspaceTabsPage variant="document"`）与页内子视图（`WorkspaceTabsPage variant="default"`）统一采用融于页面底色（`--color-app-bg`）的「阶梯微压浮雕」横向标签栏（无通栏灰底槽、无顶部黑条、隐藏底部滑动细线；未激活标签轻微沉降于 `--color-tab-inactive-bg` 并带极轻内凹阴影 `--input-inset-shadow`，激活标签微凸为 `--color-surface` 暖白微压面板并配发丝细边 `--color-border-hairline`、顶缘微亮边 `--surface-rim-light` 与柔和外微影 `--shadow-tab-active`；多单据标签栏左右按 `--page-padding-x` 与正文齐平，保留固定主台账、未保存草稿圆点、关闭 `×` 与新建 `+`，严禁跨左侧菜单混跳；左侧标签区弹性占满剩余宽度并在多标签时横向滚动且不遮挡右侧，页面级右侧操作统一收归顶栏 `actions` / `actionsRef` 插槽并配左侧竖向分隔线固定于右侧，禁止在标签栏上下再套 `<Page action>` 双层顶栏（覆盖全部子应用 `frontend/apps/*`、跨应用公共模块 `frontend/integrations/*` 及标签页内嵌视图））；列表筛选下沉至 `TableToolbar` 的 `ChoiceSelectControl` / `SegmentedControl`，不占顶层 `WorkspaceTabsPage`；全站同软件切页与横向标签切换统一采用**总时长 `1000ms`（1s）的自上而下依次滑入动效**（页面内可见组件块按视觉顺序错峰轻滑 `-14px -> 0`、窄屏 `-10px -> 0`，曲线 `cubic-bezier(0.16, 1, 0.3, 1)`，过渡容器 `overflow-x: clip` 兼顾零横向滚动条闪烁与吸顶，常态零残留 `transform`）；冷缓存或慢接口页面点击后**立刻切入新页框架并呈现 0ms 即时轻量骨架占位**（`LoadingState variant="page"`），骨架入场与实际内容加载并行互不阻塞，真实内容到达后无缝接力落位；登录与「所有应用」门户背景复用 `CharWaveCanvas` 及 `@2x` 下 `0.5px` 发丝级零内部光球邻近边缘光追（`useRimTrace` + `.trada-specular-card`）。

## 交互与共享原语边界

- 同类 UI 统一消费 `@trada/ui`（`AppShell`、`Page`、`Panel`/`Section`、`Modal`/`Drawer`、`Button`/`TextAction`/`IconButton`、`Field`/`SelectField`/`ChoiceSelectControl`/`Checkbox`/`Switch`/`FileInput`、`TableEmptyState`/`DataTableColumnGroup`/`TableToolbar`、`FloatingPopover`、`SyncStatusBar`、`ToastProvider`、`FullscreenState`）；业务侧禁止手写原生 `<select>`、`<input type="checkbox">`、`<input type="file">` 或复制壳层、弹窗、浮层 CSS。
- 下拉与菜单浮层统一由点击/键盘触发（`@trada/ui/floating`），不引入悬停展开的多级子菜单；清单筛选采用 `TableToolbar` 单行工具条（`SearchField` + 无标签 `ChoiceSelectControl` / `SegmentedControl`）或表头列漏斗筛选，状态、URL 与查询由 App 持有。
- 数字、金额、数量、百分比与日期时间统一使用 `@trada/ui/format`（精度、单位、ISO 币种、时区由 App 契约传入，缺失值统一显示 `—`，数值列右对齐，严禁跨币种直接相加）。
- 危险操作（删除、移除、重置密码）从入口到确认均声明危险语义，并与常用新建/编辑分区；表格单元格禁止带「查看」文案的标签按钮；中高危批量/不可逆动作优先复用共享长按防误触原语 `HoldConfirmButton` 或 `ConfirmDialog confirmMode="hold"`（保持等高控件几何，绝不收缩变形）。
- 共享高频微交互与语义加载统一消费 `@trada/ui` 原语：`CopyButton`（原位滚轮翻字与动态 `getValue` 取值）、`LoadingState` / `FullscreenState`（`motif="ring" | "document" | "sync" | "stack"` 四类纯 CSS 语义加载）、`Button`（内嵌 `progress` 进度环与 `done` 完成勾态）、`Switch`（滑块圆心品牌色墨滴铺展）、`NumericControl showStepper`（按住连续加速步进）及 `Field type="password"`（`revealable` 眨眼显隐与新密码场景 `showStrength` 四段语义强度条）；全部动效严格遵守四套受控主题令牌与 `prefers-reduced-motion: reduce` 静态清晰降级。
- 视觉与交互调整不得改动业务权限、API 契约、持久化结构或业务计算口径。

## 规范入口

| 内容 | 文档 |
|---|---|
| 唯一完整 UI 规范、组件契约与例外登记 | [docs/ui/trada-ui-design-system.md](docs/ui/trada-ui-design-system.md) |
| 信息可信度、刷新与编辑 dirty 契约 | [docs/ui/information-and-editing-contracts.md](docs/ui/information-and-editing-contracts.md) |
| 共享组件库 `@trada/ui` 公开接口与准入边界 | [trada/design-system/README.md](trada/design-system/README.md) |
| 全部 UI 文档索引 | [docs/ui/README.md](docs/ui/README.md) |
