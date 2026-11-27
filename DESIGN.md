# Trada UI 硬约束速查（DESIGN.md）

本文件面向人和 AI 工具，提炼 Trada 全站 11 个子应用（PassAuth、FormDesk、Stoka、Seal、Expenses、Richer、Calculator、Folio、Buttercheck、Label、Pacta）的 UI 硬约束与取舍边界。详细组件契约、交互细则、护栏测试与例外登记以 [docs/ui/trada-ui-design-system.md](docs/ui/trada-ui-design-system.md) 为唯一规则来源；本文件不复制长规范，改动规则时先更新该唯一来源。

## 定位与视觉锚点

- **工具优先、高密度运营工作台**：首屏直接进入业务工作区，不做营销页、大 Hero、装饰插画或低密度展示；交互数据表保持紧凑可读，不把表格行改造成卡片列表。
- **主题与色彩**：消费 `@trada/ui/styles/tokens.css` 语义令牌与四套受控品牌预设——`turquoise`（松石绿，默认）、`indigo`（靛蓝）、`terracotta`（赭石）、`graphite`（石墨）；`ThemeProvider scheme` 提供受控明暗角色（账号偏好仅保存四品牌预设）。保留既有语义状态色与覆盖率色板，禁止各 App 私建主题或手写硬编码色值。
- **字体与图标**：统一使用 `@trada/ui/styles/typography.css` 自托管字体栈（正文 Hanken Grotesk + Noto Sans SC、衬线标题 Newsreader + Noto Serif SC、等宽 Spline Sans Mono + Noto Sans SC、数字 Space Grotesk）；图标统一使用 `lucide-react`。
- **壳层与几何**：桌面侧栏展开 `184px`、折叠 `72px`，小屏断点 `1023px`（手机底部抽屉/弹层断点 `767px`）；正文 `13px` / `1.5`，辅助文字 ≥ `12px`；控件高度 `--trada-control-height`（桌面 `32px`，窄屏/粗指针 `42px`，移动 Tab/菜单 ≥ `44px`）；面板圆角 `8px`、控件圆角 `6px`；单行横栏控件按等高轨道对齐，禁止混排带上方标签的双层表单字段、挤压按钮或拆字换行。
- **滚动条、弹窗与下拉交互**：全站及内部浮层统一使用 `@trada/ui` `ScrollArea`「贴边零压盖 + 常态纤细（`4px`）悬停/拖拽变宽（`8px`）」定制滚动条，禁止各 App 裸露原生溢出滚动条；弹窗高度与内容自适应视口不裁切；下拉与筛选候选支持拼音首字母/全拼快查，少量选项直接展开无冗余滚动条。
- **窄屏表格与手机弹层**：全站手机/窄屏业务表格统一采用**可读列宽 + 冻结首列横滑**——由 `DataTableColumnGroup` 自动累加语义列最小宽度（`--trada-data-table-auto-min-width`），表头不截断，通过 `stickyFirstColumn` / `.trada-data-table--sticky-first-col` 固定首列并依托 `ScrollArea` 横滑态阴影平滑滚动；`Drawer` 窄屏默认转为底部抽屉（支持 `side="bottom"` / `mobilePlacement`），复杂表单 `Modal` 通过 `mobilePresentation="sheet"` 与列筛选 `FloatingPopover mobileSheet` 转为带安全区留白的底部弹层。
- **局部热更新与版本提示**：前端发布走静态分片热更新，不强行中断未刷新页面的操作；检测到新版本时通过右下角统一新版提示引导用户按需刷新。

## 全站默认防冗余硬约束

以下规则默认适用于全部 11 个运行中应用及未来新增应用：

1. **禁嵌套框与多余分割线**：禁止框套框（不得在 `Panel` 或描边卡片内再套带边框的卡片/盒子）。区块层级优先用间距、排版权重和浅底色（`--color-surface-subtle` / `--color-surface-alt`）区分，不靠层层描边和多余 `<hr>` / 分割线堆砌边界；仅在相邻同级区块确有混淆风险时（表格行分隔、Modal 底部操作栏、独立底部危险管理区）保留单条细线（`--color-divider`）。
2. **禁解释界面自身的副标题与问号说明气泡**：`Page` 默认标题 `sr-only`、无可见页头描述；主工作区页面、面板与表单不添加解释界面自身用途的副标题或说明段落（如“在这里管理…”、“点击下方按钮…”），也不默认在标签或标题旁堆放问号/信息说明气泡。仅当存在无法从标签本身读出的真实业务口径、计算公式或数据来源时，才使用共享 `Panel.titleHint` / `HelpTip`（每语义分组最多一个）；当前错误、阻断、权限限制与不可逆后果必须直接就地展示，不得藏进气泡。
3. **密集列表与树状视图行级次要按钮按意图显隐**：在密集数据表、紧凑列表和树状视图中，低频行级次要按钮（如行内快捷编辑、移除、更多菜单触发器）在细指针桌面端默认视觉静默隐藏，仅在鼠标移入该行（`:hover`）或键盘焦点进入该行（`:focus-within`）时显现，且通过透明度/交互控制保留占位，不引起行高或列宽抖动；在触屏 / 粗指针设备（`@media (hover: none), (pointer: coarse)`）或窄屏下保持常驻可见与可达点按。关键状态标识、主待办 CTA 与阻断提示始终常驻可见。

## 交互与共享原语边界

- 同类 UI 统一消费 `@trada/ui`（`AppShell`、`Page`、`Panel`/`Section`、`Modal`/`Drawer`、`Button`/`TextAction`/`IconButton`、`Field`/`SelectField`/`ChoiceSelectControl`/`Checkbox`/`Switch`/`FileInput`、`TableEmptyState`/`DataTableColumnGroup`/`TableToolbar`、`FloatingPopover`、`SyncStatusBar`、`ToastProvider`、`FullscreenState`）；业务侧禁止手写原生 `<select>`、`<input type="checkbox">`、`<input type="file">` 或复制壳层、弹窗、浮层 CSS。
- 下拉与菜单浮层统一由点击/键盘触发（`@trada/ui/floating`），不引入悬停展开的多级子菜单；列表筛选采用顶部搜索加表头列漏斗筛选。
- 危险操作（删除、移除、重置密码）从入口到确认均声明危险语义，并与常用新建/编辑分区；表格单元格禁止带「查看」文案的标签按钮。
- 视觉与交互调整不得改动业务权限、API 契约、持久化结构或业务计算口径。

## 明确不照搬的外部约定

- 不照搬外部西文字体（如 Geist）或外部图标库（如 Reicon），坚持 Trada 自托管中英文字体栈与 `lucide-react`。
- 不照搬写死的灰黑固定色值（如 `#181818` / `#6A6A6A`），统一通过 `@trada/ui/styles/tokens.css` 语义令牌与四套受控主题消费。
- 不照搬 1.5 倍大留白或 90:10 单色克制比例，保持 Trada 内部运营工具的高密度表格定位与清晰语义状态色板。

## 规范入口

| 内容 | 文档 |
|---|---|
| 唯一完整 UI 规范、组件契约与例外登记 | [docs/ui/trada-ui-design-system.md](docs/ui/trada-ui-design-system.md) |
| 信息可信度、刷新与编辑 dirty 契约 | [docs/ui/information-and-editing-contracts.md](docs/ui/information-and-editing-contracts.md) |
| 共享组件库 `@trada/ui` 公开接口与准入边界 | [trada/design-system/README.md](trada/design-system/README.md) |
| 全部 UI 文档索引 | [docs/ui/README.md](docs/ui/README.md) |
