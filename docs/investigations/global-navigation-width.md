# Trada 全局菜单背景宽度排查

当前状态：已按用户批准修正共用菜单宽度，并完成十个应用导航布局夹具的浏览器验证。完整实施结果见文末；前半部分保留首次排查依据。未部署生产。

最初排查结论日期：2026-11-13。源码基线：`22dc1dd5949c2d9025b4ba96c9cf768c8ae95d3f`。

本文件按本任务明确要求保留完整排查结果，作为“报告不入库”惯例的本次例外；不是新增规范或发布门禁。首次排查仅新增此文档；获准后的实施与验证结果见文末“修正与验证”。

## 结论

用户要求合理：同一导航区域中的菜单行应占满可用宽度，背景与点击区域应一致，不由文字与 SVG 的长度决定。“全宽”指侧栏扣除内边距、滚动区域后的菜单内容宽度；手机双列菜单则指各自网格单元宽度，不能简单改成每项占满整个屏幕。

Stoka 问题已通过真实 Chromium 与仓库 CSS 的最小 DOM 复现。根因是局部 DOM 包装与共享导航样式之间的缺口：网格拉伸的是外层 div，而按钮没有显式全宽，于是在普通块容器中按内容收缩。不是 SVG 自己计算了背景宽度，也不是选中逻辑把两个页面同时选中了。

其他九个 App 已逐一检查导航源码及局部 CSS，未发现相同的普通 div 包装导致的确定问题；不能据此声称所有登录页面已完成浏览器验收。

## 截图中的状态

共享 `trada/design-system/src/styles/shell.css` 的 `.nav-item--active` 等选中类显示选中背景、加粗和左侧短条。`:hover` 与 `:focus-visible` 共用另一组背景与文字色，并移除 outline。

截图“库存与在途”有左侧短条，可判为当前选中。“产品”没有短条但有背景，与悬停或键盘焦点相符；静态截图不能进一步确定是哪一种。两个状态都作用于按钮本身，因此都会暴露宽度缺陷。选中项与悬停项同时着色本身正常，长度随内容变化不正常。

焦点与悬停目前视觉相同；这是附带观察，不作为本次宽度问题的根因，也不扩大为可访问性改造。

## 源码链路

- `trada/design-system/src/shell.tsx`：`AppShell` 提供侧栏和导航插槽，导航内容由应用传入。
- `trada/design-system/src/styles/shell.css`：`.sidebar-navigation` 全宽，`.nav-list` 为网格；`.nav-item` 设置 flex、间距、背景和高度，但没有 `width: 100%`。状态规则不改变宽度。
- `frontend/apps/stoka/src/App.tsx`：`nav-list > nav-group > nav-group-items > div > button.nav-item`。每一项始终有 div，不仅是带预警的“全盘透视”。
- `frontend/apps/stoka/src/styles/shell.css`：分组与分组列表是网格，普通 div 内的按钮没有全宽规则。
- `frontend/apps/stoka/src/styles/trada-redesign-details.css`：仅 `.nav-item-with-badges > .nav-item` 设置全宽；只有全盘透视且预警可见时外层才有该类。这使局部条目可能已经全宽，而其他条目仍收缩。

## 全局逐项结果

以下为源码核对，不代表逐 App 登录态浏览器实测。

| 应用 | 桌面导航结构及宽度来源 | 判断 |
| --- | --- | --- |
| Stoka | 按钮处于普通 div 内；仅预警包装有全宽补丁 | 已复现内容收缩，优先修正 |
| PassAuth | `passauth-sidebar-nav` 网格，`.passauth-nav-item` 明确全宽 | 已有宽度保障 |
| FormDesk | 主导航与账号导航网格，按钮为直接子项 | 网格拉伸，未发现同因问题 |
| Seal | 导航网格直接包含按钮，徽标在按钮内部 | 网格拉伸，未发现同因问题 |
| Expenses | `nav-list` 内分组也是网格，按钮为分组直接子项 | 网格拉伸，未发现同因问题 |
| Richer | 导航分组为网格，含“我的草稿”的独立分组 | 网格拉伸，未发现同因问题 |
| Folio | `.folio-nav` 网格，`.folio-nav .nav-item` 明确全宽 | 已有宽度保障 |
| Calculator | 保存记录按钮直接处于 `nav-list calculator-records` 网格 | 网格拉伸，未发现同因问题 |
| Buttercheck | `nav-list butter-nav` 直接包含单一导航按钮 | 网格拉伸，未发现同因问题 |
| Label | 单一按钮直接传给导航插槽，插槽视口为纵向 flex | 默认横向拉伸，未发现同因问题 |

相关实现位于各 App 的 `frontend/apps/<app>/src/App.tsx` 与 `App.css` / `styles.css`；PassAuth 对应目录名为 `platform`。

## 窄屏、收起与其他菜单

共享断点为 1023px：桌面侧栏隐藏，启用独立的手机菜单。共享 `.mobile-menu__viewport` 是双列网格，直接子项默认填满所在单元；Expenses 分组也显式使用双列网格，Richer 有独立手机导航布局。Stoka 手机按钮直接生成，不沿用桌面的普通 div 包装，因此源码未显示同一收缩路径。手机上的“全宽”应按列验收，不能把合理的双列布局误判为缺陷。

Stoka 收起态显式给 `.nav-item` 设为 40px，作为统一图标槽；它不是随文字变化的宽度。其他应用使用共享收起类隐藏标签并居中图标。将来修改共享宽度时必须保留 Stoka 40px 规则，不能把收起态强行铺满展开侧栏宽度。

共享软件切换菜单、用户菜单操作分别有自己的布局规则；用户菜单操作已显式全宽，不应对所有 `button`、所有弹层或工具栏套用全宽样式。页内标签和业务按钮不属于此侧栏问题。

## 本轮浏览器证据与边界

使用本机已有 Playwright 与 Chromium headless shell，在内存页面加载仓库的 tokens、base、共享 shell 和 Stoka shell CSS，重建源码相同的 `nav-group-items > div > button` 结构；父容器固定为 158px，图标为 17px，文字使用截图中的两个名称。不连接 API、不使用账号或数据库。

| 操作 | 库存与在途宽度 | 产品宽度 | 父容器宽度 |
| --- | --- | --- | --- |
| 初始，库存与在途选中 | 115px | 76px | 158px |
| 产品悬停 | 115px | 76px | 158px |
| 产品键盘焦点 | 115px | 76px | 158px |
| 页面内临时加入全宽候选规则 | 158px | 158px | 158px |

悬停与焦点均触发共享背景，焦点通过 `:focus-visible` 实际匹配确认。上述数字受字体环境影响，不是截图像素的反推；证据证明的是相同父宽下内容收缩及单一宽度规则能消除差异。临时规则只存在测试页面，未写入产品 CSS。

这是针对原始 DOM 模式的最小复现，不是完整 AppShell、真实业务页面、全部主题、窄屏或收起态的运行验收。本轮未运行业务测试、全库构建或发布检查，因为产品代码未变；未宣称生产修复。复现浏览器已关闭，没有启动业务服务。

## 最小修正建议

建议在共享 `.nav-item` 基础规则中补 `width: 100%; min-width: 0`，让行宽契约不再依赖恰好是网格直接子项。共享层统一控制正常、选中、悬停和焦点的几何宽度；不分别给状态补长度，不硬编码中文字符数或 SVG 宽度。

Stoka 保留本地收起态 40px；验证共享规则后删除被取代的 `.nav-item-with-badges > .nav-item` 局部宽度补丁。无需改路由、权限、业务数据或为此重写导航组件。PassAuth、Folio 的局部全宽声明可在验证等价后酌情去重，不以去重扩大任务。

后续实施仅做相关检查：

1. 浏览器覆盖真实共享壳层和 Stoka 原包装：短字、长字、含预警与不含预警；断言按钮两侧与父容器对齐，选中、悬停、键盘焦点的宽度一致，空白处也能点击。
2. 覆盖展开桌面、收起图标槽、1023/1024px 断点、手机双列菜单和超长标签；核对不横向溢出，不改变布局列数。
3. 对其余九个消费应用做导航布局抽样运行，重点是 Label 直接插槽、FormDesk 双导航、Expenses/Richer 分组、Calculator 动态长记录及 Folio 徽标。
4. 修改共享 UI 后按仓库现有受影响验证入口选择实际消费者的检查，不跑无关后端业务或新增文档措辞测试。

以上为首次排查的历史证据。随后用户批准修正和相关验证，结果如下；生产部署仍未执行。


## 修正与验证

### 已实施的最小改动

重新检查 Stoka 的普通包装、共享 `.nav-item` 和预警专用宽度规则，前提成立。共享 `shell.css` 的 `.nav-item` 现在统一设置 `width: 100%; min-width: 0`。这既保证普通容器内按钮全宽，也允许长标签在可用宽度内省略，不把导航撑宽。删除 Stoka 被取代的 `.nav-item-with-badges > .nav-item` 全宽补丁；保留其分组布局和收起态 40px 规则。其他 App 没有改业务或路由代码。

### 浏览器实际运行

新增可重复运行的行为回归：

- `trada/design-system/test/browser/navigation-width.html`
- `trada/design-system/test/browser/navigation-width.tsx`
- `trada/design-system/test/browser/navigation-width.mjs`

测试采用真实共享 AppShell、ScrollArea、图标与各 App 的 CSS 入口；PassAuth 使用与源码对应的独立侧栏/滚动导航结构及 `styles.entry.css`，Richer 手机菜单使用独立滚动分组布局。菜单内容为合成数据，结构按消费方构造，不导入完整业务 App。FormDesk 覆盖双导航，Stoka 覆盖普通 div 与预警包装，Folio 覆盖按钮内徽标，Label 覆盖直接插槽，Calculator 等覆盖超长记录文字。

修正前运行回归，Stoka 第一个普通包装按钮的全宽断言失败（按钮 113px，父容器 867px；此例含极长名称，修正前还会撑大父容器）。修正后同时断言按钮宽度和整个导航无横向溢出，避免只对齐了已被撑宽的父容器而误判成功。

十个 App 的布局夹具均已在 Chromium 实测通过：每个分别覆盖 1366px 展开、1366px 收起、1024px 桌面断点、1023px 手机断点、390px 手机，共 50 个场景。逐项检查：

- 按钮填满父容器可用宽度；手机双列填满所在列，Richer 保留单列分组。
- Stoka 收起按钮仍为 40px；其他收起项保持各自槽位宽度。
- 选中与普通项、悬停、键盘焦点宽度一致；焦点实际匹配 `:focus-visible`。
- 点击按钮最右侧可以触发操作，背景覆盖区域与点击区域一致。
- 超长标签不造成按钮、导航或文档横向溢出，无浏览器脚本错误。

重跑入口（在仓库根目录）：

```bash
node trada/design-system/test/browser/navigation-width.mjs
```

依赖已有 Playwright 与 Chromium，可用 `TRADA_PLAYWRIGHT_MODULE` 指向已有模块，用 `TRADA_CHROMIUM_PATH` 指定已有浏览器可执行文件。本次实际使用本机 Playwright 与 Chromium headless shell，不安装新依赖；Vite 绑定回环随机端口，使用临时空环境目录，无 API 代理、账号、业务数据库或上传目录，结束后关闭浏览器和服务。不保留持续预览地址。

### 相关检查

通过 `node trada/tooling/scripts/verify.mjs --base HEAD --json` 确认范围为共享设计系统及十个前端，没有后端检查或未映射路径。随后执行 `npm run verify:affected -- --base HEAD`，正常退出（退出码 0）。十个前端的 lint、测试与构建全部通过；共享设计系统的 build、lint 与测试通过，入口所需共享依赖构建也通过。

| 前端 | 通过的测试文件 | 通过的用例 | lint / 构建 |
| --- | --- | --- | --- |
| Buttercheck | 4 | 33 | 通过 |
| Calculator | 1 | 15 | 通过 |
| Expenses | 23 | 291 | 通过 |
| Folio | 12 | 126 | 通过 |
| FormDesk | 51 | 465 | 通过 |
| Label | 4 | 47 | 通过 |
| PassAuth | 26 | 257 | 通过 |
| Richer | 29 | 236 | 通过 |
| Seal | 23 | 279 | 通过 |
| Stoka | 112 | 898 | 通过 |

共享设计系统另有 234 个测试通过，失败与跳过均为 0。新增的 50 场景浏览器回归单独运行通过，不混入上述单元测试计数。`git diff --check` 通过。检查过程中有既有 Vite 配置兼容提示与 jsdom 跨文档导航提示，未造成检查失败；没有为消除提示修改无关代码。

### 验证边界

“浏览器通过”指真实 CSS、壳层和对应导航结构的合成夹具，不能替代十个完整应用的登录态端到端验收。实际权限下的所有菜单组合、真实徽标数量、各主题和所有浏览器未穷尽。本次没有认证、权限、数据与业务逻辑改动，没有生产部署或生产数据操作。
