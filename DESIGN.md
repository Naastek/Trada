# Trada UI 硬约束速查（DESIGN.md）

提炼 Trada 全部 10 款运行中应用的不可约简 UI 判断与视觉取舍边界；原生控件、色值令牌、零框套框、单区主按钮、零圆点状态、Toast `tone`、`<Page showTitle>`、剪贴板与格式化等确定性规范已由 ESLint 与 `trada/design-system` 守卫套件自动强制，不在本文重复罗列。完整规范与例外登记见 [docs/ui/trada-ui-design-system.md](docs/ui/trada-ui-design-system.md)。

## 定位与视觉锚点

- **工具优先、高密度运营工作台**：首屏直入业务工作区，异常、逾期与阻断前置；不做营销页、大 Hero、装饰插画，不把交互数据表改造成低密度卡片流。
- **主题与自托管字体**：消费 `@trada/ui/styles/tokens.css` 语义令牌与四套品牌预设（`turquoise` 默认 / `indigo` / `terracotta` / `graphite`，明暗由 `ThemeProvider scheme` 托管）；字体走共享 `/trada/fonts/`，图标统一 `lucide-react`。
- **窄屏表格与手机弹层**：窄屏保持可读列宽 + 冻结首列横滑（`stickyFirstColumn` + `ScrollArea`）；`Drawer` 默认转底部抽屉，复杂表单 `Modal` 配 `mobilePresentation="sheet"`，列筛选 `FloatingPopover` 配 `mobileSheet`。

## 不可约简设计判断边界

1. **视觉呼吸层级（零框套框）**：区块层级优先用间距、排版权重、浅底色（`--color-surface-subtle` / `--color-surface-alt`）与极轻发丝界（`--color-border-hairline`）区分；仅保留可编辑控件细边、表格横向行底线与 Modal/Drawer 底部操作栏细线。
2. **禁自解释副标题与冗余问号气泡**：页面、面板与表单不加解释界面自身用途的副标题（如“在这里管理…”）；仅当存在无法从标签自明的业务公式或口径时，每语义分组至多挂载一个共享 `Panel.titleHint` / `HelpTip`。错误、阻断、权限限制与不可逆后果必须原位直出，不得藏进气泡。
3. **五级按钮分区与长按防误触**：危险操作（删除、移除、重置密码）从入口到确认须声明危险语义并与常用新建/编辑空间分区；表格行次要动作细指针桌面端默认静默隐藏、行悬停/聚焦显现且保留占位（触屏常驻）；中高危批量或不可逆动作优先启用 `HoldConfirmButton` / `ConfirmDialog confirmMode="hold"`（保持等高控件几何）。
4. **三级导航边界与筛选下沉**：左侧托盘（L1）专责独立业务模块；单页多单据（`DocumentTabsBar` / `WorkspaceTabsPage variant="document"`，严禁跨 L1 混跳）与页内子视图（`WorkspaceTabsPage variant="default"`，阶梯微压浮雕横向标签，右侧操作收归顶栏 `actions` / `actionsRef`）分清归属；**列表状态/分类筛选必须下沉至 `TableToolbar`，严禁升格占用顶层 `WorkspaceTabsPage`**。
5. **同口径展示与状态可信度**：数字、金额、百分比与日期时间统一走 `@trada/ui/format`（缺失/未知一律显示 `—`，**严禁静默显示 `0`**，跨币种求和用 `sumSameCurrency` 严禁混币相加；仅明确业务风险负值着危险色并配语义文字）；同屏清晰区分「已确认事实」与「AI/OCR 预测待确认」；视觉与交互调整不得改动业务权限、API 契约、持久化或计算口径。

## 规范入口

| 内容 | 文档 |
|---|---|
| 唯一完整 UI 规范、信息可信/编辑契约与例外登记 | [docs/ui/trada-ui-design-system.md](docs/ui/trada-ui-design-system.md) |
| 共享组件库 `@trada/ui` 公开接口与准入边界 | [trada/design-system/README.md](trada/design-system/README.md)、[llms.txt](trada/design-system/llms.txt) |
| 全部 UI 文档索引 | [docs/ui/README.md](docs/ui/README.md) |
