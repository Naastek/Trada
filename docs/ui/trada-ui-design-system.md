# Trada UI 设计规范与新软件接入规范

本文档约束 Trada 平台下已有 UI 软件和未来新增软件。当前适用范围包括 PassAuth、FormDesk、Stoka、Seal、Expenses、Richer、Calculator、Folio、为了黄油！（Buttercheck）、Label，以及未来平行于 `frontend/apps/*` 和 `backend/apps/*` 的新应用。

> **规范状态：Current / Normative。** 本文是 Trada UI 的唯一规则来源。根目录 [DESIGN.md](../../DESIGN.md) 为面向人与 AI 工具的精炼硬约束速查入口，指向本文且不复制长规范；`trada/design-system/README.md` 说明共享包公开接口；历史决策与证据从 git 历史追溯，不再保留副本。规则变更须同步更新本文与实现/护栏。

> 当前 Stoka 工作台默认进入全盘透视主驾驶舱；总览和仓库产品池是全盘透视内的二级视角；SKU 时间线保留库存走势图表能力，作为矩阵、补货队列和仓库产品池的下钻视角；补货队列是每日待办和处置清单，相关 token 与组件规范以本文为准。

## 设计目标

- UI 统一：同一平台内的壳层、导航、控件、状态反馈和权限展示使用同一套视觉语言。
- 边界清晰：共享平台只展示和转发模块权限，不持久化 FormDesk、Stoka、Seal、Expenses 或 Richer 的业务数据与业务权限。
- 工具优先：这是内部运营软件，不做营销页、大 Hero、装饰性插画或低密度展示。
- 新软件可接入：新应用按本文档创建页面后，应能和 FormDesk、Stoka、Seal、Expenses、Richer、Calculator、Folio、PassAuth 保持一致的 UX、视觉和模块边界。

## 当前软件定义

### PassAuth

PassAuth 是统一账号、权限和飞书集成入口。左侧「飞书集成」按个人飞书账号、用印归档、费用报销和供应链分项；业务连接的存储、权限和审计仍归各 App，中心仅承载各 App 自有的同源配置页。Seal、Expenses 与 Stoka 不再重复提供独立配置导航。Folio 飞书凭据与字段配置仍由服务环境和私有配置文件管理。

登录先验证用户名与密码，再显示软件选择与当前账号。登录表单提供默认关闭的「信任此设备」，「我的账号」可查看并移除信任设备。未开通的业务软件保留为灰色禁选卡片并标记“未开通”；平台管理员全部可选，PassAuth 账号入口不要求业务软件授权。点击打开前重新核验会话、当前身份和软件授权，强制改密优先；选择页同样接入会话过期门禁。PWA 启动页和应用内切换按效率工具、流程办理、业务管理、基础服务分组。入口以中文业务用途为主，英文产品名为次，移动端整张卡片可点按。

应显示：

- 账号用户名、显示名、账号状态、账户类型。
- 新增账号入口；初始密码由 PassAuth 服务端随机生成，只在创建成功结果中一次性展示，并提供一键复制；不得接受管理员自填初始密码，也不得在后续列表、日志或审计记录中回显。
- 全部九个业务 App 的模块访问授权，开通状态与账号停用、待改密、模块可进入状态分别展示。
- 通过模块内部 API 查询到的业务权限摘要。
- FormDesk 客户权限选择。
- Stoka 角色、Stoka 本地状态，以及角色对应权限明细。
- Seal 本地 profile、启用/停用、角色、页面权限和入口状态；Seal 业务权限由 PassAuth 转发给 Seal 保存与审计。
- Richer 角色、本地状态和功能权限；同时展示随角色固定的业务范围、负责人分配和系统治理边界。
- 左侧「角色与组织」视图（仅平台管理员可见）：提供可拖拽组织架构树（支持拖拽成员卡片调整直属上级并防止循环汇报、点击节点分配岗位模板与跳转单人权限微调）及跨软件岗位模板管理（配置默认开通软件与各软件内业务角色，分配给普通账号时自动同步，平台管理员保持全局管理员权限）。

不应显示或保存：

- FormDesk 电话、签章、主体资料、客户资料字段。
- Stoka 业务表、备份文件、操作日志明细、原始权限 JSON。
- Seal 印章库、签名库、合同文件、用印记录、归档 PDF、搜索索引、OCR/摘要结果和审计日志明细。
- `role-only` 等内部结构字段。
- 任何模块业务权限在 platform/auth 中的持久化副本。

### 为了黄油！（Buttercheck）

英文品牌固定为 `Buttercheck`，中文品牌固定为「为了黄油！」。切换器、首页入口、侧栏品牌与浏览器标题展示这组名称；manifest 的中文模块标签仍用于授权与中文状态提示。

即时送货资料核对工具。上传原件或粘贴文字后，异常优先展示各方原值和真实证据；原件与结果仅存在当前会话内存中，退出、离开或过期清除，不提供留档。使用共享授权、会话门禁、表单和通知；普通账号需明确开通，管理员也不能读取其他会话资料。

### Folio

Folio 是共同资料维护入口，负责客户集团、主体、产品、规格、地点与联系人。主体通过“所属集团”维护当前归属。日常字段只显示名称、简称、业务关联、税号、资质及当前状态；自动编号位于首列。来源映射、接口字段和后端注释不进入维护表单。

普通编辑直接保存，无修改申请或审批。引用影响、未保存修改、同步冲突与来源缺失在当前操作处明确反馈；技术过程留在开发文档。业务应用的共同字段通过稳定来源链接进入 Folio，应用自己的业务配置仍留在原应用。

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

- 全盘透视默认工作台、数据录入、补货队列、基础配置、系统管理。
- 总览和仓库产品池作为全盘透视内的二级视角；仓库产品池从港口大仓视角展示 SKU 当前库存、窗口内入仓、客户供应和备选覆盖范围、远期缺口。
- 客户管理页维护客户、供应产品和备选产品顺序；已退役的分摊模板不再提供入口或计数。
- 当前角色允许访问的导航项和操作。
- 系统设置中的业务参数、个人客户偏好和备份管理；侧栏折叠由侧栏品牌区按钮控制。

不应显示：

- FormDesk 电话、签章、制单客户权限。
- PassAuth 共享账号字段，除非是模块内部账号映射需要。
- 本地账号管理、创建账号、修改密码、删除账号、角色编辑入口。

### Seal

Seal 是用印归档系统，承担合同上传、PDF 预览内用印编辑、归档和搜索。

应显示：

- 工作台：OA 审批截图上传、合同上传、用印事由、PDF 预览内盖章/签名/日期/骑缝章操作和正式归档。
- 归档：正式用印记录、操作人、用印事由、印章/签名资产版本、时间、全文搜索和 PDF 下载。
- 印章库：管理员维护公共印章，用户维护自己的签名；公共印章和签名都应使用资产版本留档。
- PDF 工作区：拖动、缩放、旋转、删除、40mm 参考框和骑缝章组联动均在 PDF 预览内完成。

不应显示：

- FormDesk 客户权限、电话、制单签章或制单资料。
- Stoka 角色、库存、需求、船期、备份和操作日志。
- PassAuth 共享账号创建、密码重置或模块授权管理入口。

### Expenses

Expenses 是独立的发票规则与报销工具，使用自己的技术标识、授权、SQLite、上传目录和公开路由。后续发票和飞书费用报销流程只在 Expenses 内演进。

应显示：

- 发票定义、规则覆盖和规则变更审计。
- 报销工作台：发票批量上传、分类审核、异常处理、导出 Excel/合并 PDF；出租车票行程单使用独立的附件上传区，不进入发票分类、金额合计或逐票复核，但会作为原始独立附件随批次提交飞书。误从发票区上传并识别出的行程单也必须转存为附件并明确反馈，不得自动删除。
- 飞书报销设置统一在「账号中心 > 飞书集成 > 费用报销」：用户可在已绑定且启用的飞书连接中设置默认报销目标；提交前必须显示本次报销使用的飞书，并允许只对本次临时改选，不得把临时选择静默写回默认设置。
- 软件切换入口和账号退出入口。

不应显示：

- module grant、业务角色、账号中心管理或其他应用的业务数据。
- PassAuth 共享账号创建、密码重置或模块授权管理入口。

### Richer

Richer 是管理会计工作台，把采销业务事实、执行与成本、对账结算和利润证据串成可追溯闭环。

应显示：

- 老板视角的经营决策驾驶舱：预估经营毛利、经营毛利率、最大现金占用、峰值日期、需关注业务和现金口径覆盖状态。
- 业务助理视角的闭环待办：合同配对、合同主件、草稿启用、现金日期和对账缺口，每项都有明确下一步入口。
- 业务经理视角的本人业务健康：经营毛利、单位毛利、低毛利/亏损状态、现金占用预警和只读结算进度。
- 采销业务及其采购、销售合同与修订，执行必须冻结双方合同版本；商业事实不得重新放回业务头。
- 执行、运费、对账结算、经营分析、利润证据、往来主体、资料与审计入口；趋势图必须同时提供精确数据表格，不能只靠颜色表达状态。
- 当前账号在 Richer 内的角色、数据范围、软件切换和退出入口。

不应显示：

- 其他应用的业务数据、权限明细或业务配置。
- 把预计净应收头寸改名成最大现金占用，把覆盖不完整的现金时间线表达成完整结论，或把未确认结算表达成已锁定事实。
- 在前端自行猜测缺失的运费、直接费用、赔付收付日期，或跨币种相加金额、毛利率和现金占用。
- 绕过版本和审计链直接覆盖历史条款、成本、结算或利润证据。

## 模块和导航规则

**R1 产品呈现契约**：切换菜单、权限矩阵产品列、PassAuth 账号表头与 App 开通网格只用 manifest 的英文品牌名：PassAuth、FormDesk、Stoka、Seal、Expenses、Richer、Calculator、Folio、Buttercheck、Label。中文业务名只作副标题、短动作或说明；切换菜单的分类标题只显示中文，不渲染 `englishLabel`。静态软件选择页须与共享分类、品牌名和顺序同源核对，保持已有 CSP 脚本字节。manifest 与呈现入口已按此契约迁移，完整运行验收见 R1 收据。R1 交接与分批证据

- **三级导航边界与横向标签层次**：
  - **L1 左侧托盘导航**（`AppShell` + `SidebarNavGroup` / `SidebarFolioGroup`）：专责切换独立业务功能模块与一级工作区（同步 URL `?view=`），禁止把独立业务模块藏进另一个页面的横向 Tab。
  - **L2a 页内多单据标签栏**（`DocumentTabsBar` / `WorkspaceTabsPage variant="document"`）：仅在同一个左侧菜单页内常驻主列表并动态开合多份同构单据详情或编辑草稿，**严禁点击标签或 `+` 改变左侧托盘当前激活菜单**，也不跨多个左侧菜单共享同一条顶栏。顶栏与页面底色（`--color-app-bg`）融为一体、左右内边距对齐 `var(--page-padding-x)`（在 `WorkspaceTabsPage` 内通过负外边距铺满全宽），采用「阶梯微压浮雕」材质分层——无通栏灰底槽、无顶部黑条、隐藏底部滑动细线，未激活标签轻微沉降于 `--color-tab-inactive-bg` 并带内凹微影 `--input-inset-shadow`，激活标签微凸为 `--color-surface` 暖白微压面板并配发丝细边 `--color-border-hairline`、顶缘微亮边 `--surface-rim-light` 与柔和外微影 `--shadow-tab-active`，保留固定钉、未保存草稿圆点、关闭 `×` 与新建 `+`。
  - **L2b 页内子视图标签栏**（`WorkspaceTabsPage variant="default"`）：在同一个左侧菜单页内切换同级子板块（如系统设置分区、同一驾驶舱的分析视角），与页面底色一体衔接，与 L2a 共用同一套「阶梯微压浮雕」样式（沉降未激活态 vs 凸起 `--color-surface` 微压激活态，隐藏底部滑动细线）；Tab 与记录选择写入可校验的 URL，切换时保留未保存提醒；窄屏允许 Tab 横向滚动。
  - **L3 面板/工具栏筛选与分段器**（`SegmentedControl` / `ChoiceSelectControl`）：位于 `Panel` 标题栏或 `TableToolbar` 内，负责列表数据过滤（如地点集团、产品系列、状态范围），严禁把单纯的数据筛选做成顶层 `WorkspaceTabsPage` 导致相邻切页时顶栏忽隐忽现，也严禁各应用私写本地 Tab 样式。文档预览、对照编辑等确需并排工作的业务专用工作区按现有例外处理。
- 每个软件首屏是实际工作界面，不是营销落地页。
- 主导航按业务域分组，避免重复入口。设置类页面归入系统设置；Stoka 业务参数作为系统设置中的“业务参数”分区，不单独占用侧栏入口。
- **刷新定位是硬规则**：当前顶层页面、业务 Tab、侧栏记录和会改变主工作区语义的下钻必须写入 URL；浏览器刷新后应恢复到同一位置，不得回到 App 默认首页、首个 Tab 或首条记录。筛选、草稿和瞬时弹窗是否持久化由业务边界决定，但不得用 `localStorage` / `sessionStorage` 保存会话令牌或越权业务数据。
- URL 状态必须校验允许值，并在会话/权限加载后对不可访问或已失效的位置回退到当前角色默认页或首个可访问位置。规范化 URL 时使用 `URLSearchParams` + `history.replaceState`（FormDesk 已登记的 hash 路由除外），保留无关 query 参数和 hash；不得因数据刷新、保存后 reload 或整页 loading 重新初始化导航状态。
- 新 App 必须使用共享 URL 导航模型并提供刷新回归测试。新增页面、Tab、侧栏记录或下钻时应扩展同一模型并补真实 DOM 断言；不得另起只存在于 React 内存的平行导航状态。运行中 App 的实现与测试覆盖由 manifest 驱动的 `trada/design-system/test/app-entrypoints.test.mjs` 护栏检查。
- 同一动作只保留一个主要入口。重复备份入口、重复权限文本都应删除。
- 顶部或侧栏的软件切换入口只显示软件名称和短动作，例如 `FormDesk / 制单`、`Stoka / 计划`、`Seal / 用印`、`Expenses / 报销`、`Richer / 管理会计`、`PassAuth / 账号`。
- 桌面侧栏的软件切换浮层宽 `208px`，细指针桌面菜单项最小高度 `28px`、项间距 `2px`；窄屏或粗指针仍保持共享菜单的 `44px` 触达高度。
- 删除、停用、恢复、重置密码等危险操作必须有明确文案和确认门槛。

## Shell 与侧边栏

所有桌面端软件使用同一套壳层尺寸：

```css
:root {
  --sidebar-width: 184px;
  --sidebar-collapsed-width: 72px;
}
```

- 默认侧栏宽度：`184px`。
- 折叠侧栏宽度：`72px`。
- 桌面端侧栏必须支持折叠，但默认不支持拖拽调节宽度。
- 折叠控件必须放在侧栏品牌区同一行，使用 `PanelLeftClose` / `PanelLeftOpen` 或同语义图标，并提供 `aria-label` 或 `title`。
- 折叠时只保留图标和必要的图标按钮；软件切换图标保持可用，浮层在侧栏右侧打开。导航文字、用户详情和子版本号隐藏。
- 桌面端侧栏固定在左侧，内容区使用 `grid-template-columns: var(--sidebar-width) minmax(0, 1fr)`。
- 侧栏导航 active 状态必须使用共享 `.nav-item--active`（或兼容的 `.nav-item.active` / `.nav-item.is-active`）视觉；左侧高亮条、active 背景和文字色由 `@trada/ui/styles/shell.css` 统一控制，各应用不要本地重写。
- `AppShell` 通过共享 `.sidebar-navigation` 容器统一占满剩余高度并承接导航滚动，版本号、软件切换和用户退出区域始终位于侧栏底部；此保证不依赖应用的导航 class，支持自定义导航及多个导航根节点，新 App 无须补写撑高或底部定位 CSS。应用可使用 `nav-list` 与业务分组 class，不得用父级高特异性选择器重写 `.nav-item` 的背景、文字色或 active 状态。
- 折叠态的展开控件、导航图标、软件切换与账户触发控件沿侧栏中轴对齐。全部运行应用（含 PassAuth）统一使用共享 `AppShell` 与 `AppSwitchMenu` 并传递折叠状态。保留可访问名称与键盘焦点，支持打开菜单、选择授权软件以及按 Escape 关闭并回到触发控件。核对加载应用样式后的实际位置与交互。
- 同一侧栏内的业务分组必须使用一致的标题、间距和分隔语法；不得只为某个分组增加缩进、左侧竖线或标题强调，把静态分组伪装成可展开的树形父级。确需树形导航时必须先在 `@trada/ui` 定义共享组件、展开/收起交互和无障碍契约，再迁移所有适用调用方。
- `AppShell` 侧栏底部托盘（软件切换 + 用户菜单）与导航区之间仅保留一条顶部分隔线，底栏 `.sidebar-footer` 不再叠加第二条分隔线或双层底部内边距；`.sidebar` 与 `.app-shell` 统一使用 `100dvh` 对齐底边。各应用不得在本地 CSS 中重写 `.sidebar-footer` 或侧栏底栏间距。
- 侧栏在「切换软件」分隔线上方显示当前软件版本号，使用共享 `SidebarReleaseVersion`，折叠时隐藏。版本号为静态文字，悬停显示完整提交号和提交时间；运行中的 App 使用 `getAppReleaseVersion('<app-key>')`。登录页与切换器显示平台版本。构建自动生成版本身份，未提交修改标记“开发”；版本号不代表已部署。生成与归档方式见[版本追溯](../development.md#版本追溯)。
- `AppSwitchMenu` 的 summary、浮层菜单、菜单选项、当前项样式由 `@trada/ui/styles/shell.css` 统一控制；各应用只允许用本地样式调整它在侧栏里的布局位置，例如 `margin-top: auto`，不要复制 `.sidebar-app-switch__menu` 等内部视觉规则。
- 小屏断点统一使用 `1023px`。小屏隐藏桌面侧栏，使用顶部移动菜单。
- 移动菜单为顶部 sticky header，不把完整侧栏改成页面顶部全宽列表。
- 移动菜单必须提供软件切换入口；桌面侧栏隐藏后，manifest 中全部运行应用仍必须可从小屏界面互相跳转。

- 侧栏用户区使用共享 `SidebarUserMenu`：显示名和有效角色保留在单一触发按钮，退出、个人操作和只读模拟入口收入菜单。折叠时保留可访问入口；模拟身份、到期、只读限制及退出模拟仍在共享常驻横幅，不能收入菜单。
- 全部运行应用的用户菜单与移动导航提供同一“飞书账号”入口，直接进入账号中心的个人飞书栏目；其他业务 App 在新标签打开以保留当前工作区。个人栏目直接显示组织身份和可使用业务，已绑定组织的重新连接与解除操作收在「更多」中，原有独立连接默认折叠，不重复提供业务配置导航。业务流程内需要授权时保留共享弹窗与独立 OAuth 窗口，成功后回读服务端状态。共享身份按本人有效账号和 App 开通状态展示；模块凭据、审批和权限仍归业务 App，不进入组件库。

**R1 身份与菜单契约**：用户菜单触发按钮只显示一次身份，包含显示名和本 App 的中文有效角色；可选用户名与明确标作“备注”的文字，与显示名相同的用户名（忽略大小写和首尾空格）以及重复角色的备注均自动隐藏，次要元数据紧凑同行折行而不逐项强制独占一行。身份区不承载运行模式、数据范围、权限明细、会话生命周期或只读模拟说明；后者继续在原有状态/横幅呈现。弹层只放主题、产品和通用动作，不重复姓名或角色。共享 `SidebarUserMenu` 提供结构化 `userIdentity`，保留旧 `identity` 调用兼容并同时去掉弹层重复身份；十个运行 App 均使用 `userIdentity`，业务入口旧 `identity` 调用为 0；兼容 prop 留给未迁移的外部调用，不用于新代码。已认证的桌面/移动菜单使用同一四套主题选择器，需验证菜单焦点、方向键、选中态、只读模拟和会话门禁。PassAuth 工作区已并入共享 `AppShell`，不再保留独立侧栏壳层例外。

## 视觉规范

### 主题

**当前实现契约**：四套受控品牌预设为松石绿 `turquoise`（默认）、靛蓝 `indigo`、赭石 `terracotta`、石墨 `graphite`。只改变品牌及侧栏派生角色；表面、正文、成功/警告/错误语义、密度与圆角保持原有含义。禁止 App 自建主题分支、重复定义品牌/侧栏 token 或自由选色。独立应用切换器消费共享 `foundation.css`，默认主题不依赖账号缓存。

`@trada/ui/theme` 只负责受控 UI、ARIA 和 token 应用，不发网络请求。`frontend/integrations/themePreference` 负责本人 API、按可信 PassAuth `authUserId` 隔离的缓存、串行请求、失败反馈与会话撤销。PassAuth 仅保存本人四值主题偏好；GET/PUT 的 `X-Trada-Expected-Account` 必须匹配实际会话，避免旧工作区跟随新 cookie 写错账号。登录、未知身份、只读模拟使用默认主题；模拟含 FormDesk 本地用户预览，均不访问偏好 API/cache。账号读取完成后才显示认证工作区；没有 PassAuth ID 的已认证本地兼容模式只读使用默认值。有效请求沿用会话续活，不新增后台轮询。

明确拒绝的保存可回退和重试；未知结果先停止后续写入并核对服务端，不宣称回滚或假成功。成功读取/保存携带服务端版本，PUT 通过 `X-Trada-Theme-Revision` 条件更新；409 停止排队并回读，防止迟到请求覆盖新选择。401/换账号清理内存并进入已有单一会话硬门禁；身份错配只锁住旧账号工作区，不撤销另一个标签的有效新账号。十 App 使用同一内容哈希外部经典启动脚本，manifest 路径下的 `assets/` 提供，样式与应用之前仅设置默认主题。本地资源/界面验收与线上发布证据分别记录；R1 本地验收已完成，结果以最终收据为准。完整契约和验收矩阵

### 色彩 Token

**R1 受控预设**：以下品牌角色由共享 `tokens.css` 中的四套预设覆盖，App 只消费语义 token，不用 `--accent` 等本地别名绕过主题。具体色值、实际色对和对比度验收以 R1 交接 3.6 为准。普通文本目标至少 4.5:1；适用的大字、控件边界与焦点指示至少 3:1，需测默认、悬停、选中、聚焦、禁用及只读的真实计算色对。下方代码块是默认松石绿解析值；其他预设只覆盖品牌角色，真实计算色对的证据由浏览器验收提供。

新软件直接消费 `@trada/ui/styles/tokens.css` 中的角色，不在 App 重新声明。以下为当前解析后的关键值；原始色值只由共享 Token 文件维护：

```css
:root {
  --color-brand: #1c4a3f;
  --color-brand-strong: #15241f;
  --color-brand-soft: #e6efe9;
  --color-brand-contrast: #f7f7ef;
  --color-app-bg: #e8e4db;
  --color-surface: #fbf9f4;
  --color-surface-subtle: #f5f0e7;
  --color-surface-alt: #f3eee3;
  --color-surface-muted: #ece8df;
  --color-sidebar-bg: #15241f;
  --color-sidebar-text: #f1f5ec;
  --color-sidebar-muted: rgba(225, 235, 222, 0.58);
  --color-sidebar-hover: rgba(205, 231, 196, 0.16);
  --color-sidebar-active-bar: #cde7c4;
  --color-sidebar-active-text: #dcefce;
  --color-text: #1c2a25;
  --color-heading: #1c2a25;
  --color-text-secondary: #565f59;
  --color-text-muted: #7a8079;
  --color-text-faint: #a89f92;
  --color-border-panel: rgba(28, 42, 37, 0.1);
  --color-border-medium: rgba(28, 42, 37, 0.16);
  --color-divider: rgba(28, 42, 37, 0.1);
}
```

### 字体与跨系统一致性

- manifest 中全部运行 App 和独立应用切换器统一使用 `@trada/ui/styles/typography.css`，字体角色和回退顺序只在此处定义，业务样式消费 `--font-body`、`--font-display`、`--font-mono` 和 `--font-numeric`，不得重复定义字体栈。
- 正文：Hanken Grotesk + Noto Sans SC；少量衬线标题：Newsreader + Noto Serif SC；等宽内容：Spline Sans Mono + Noto Sans SC；数字：Space Grotesk。中文网页不依赖用户是否安装苹方、微软雅黑或宋体。
- 六款字体的 WOFF2 可变字体和原始 SIL OFL 授权随代码保存，通过 `unicode-range` 按页面实际字符加载分片；字体版本、来源和校验值见共享 UI 的 `src/styles/fonts/sources.json`。不使用外部字体服务或 `local()` 抢先加载本机版本。
- Vite 将字体打包到各 App 自己的静态资源中；独立切换器也携带同一份字体源。字体更新必须覆盖 manifest 中全部 `runtimeEnabled` 应用及切换器，不允许只更新部分入口。正常加载完成后保持字形和字宽一致；首次加载、加载失败及字库未覆盖字符仍会使用回退字体，系统抗锯齿和缩放也可能保留细微差异。
- 修改字体后运行 `trada/design-system/test/typography.test.mjs`、切换器构建/路由回归和 manifest 中全部运行前端验证，并检查中文、英文、数字、按钮及窄屏。此规则仅针对网页 UI，不改业务 PDF 原件或后端文档字体。

### 圆角、间距、密度

- 卡片、面板、弹窗、软件切换菜单：`8px` 圆角。
- 输入框、按钮、表格内控件：`6px` 圆角。
- 图标容器：`6px` 或 `7px` 圆角。
- 全平台统一紧凑桌面密度，不提供设备专用模式或整体 CSS 缩放。正文默认 `13px` / `1.5` 行高，面板标题 `14px`，显式页面标题 `24px`；屏幕 UI 辅助文字至少 `12px`，不通过缩小文字解决拥挤；文档/PDF 原件、打印标签及图表坐标按自身比例验收，不修改根字号。
- 标准控件统一由 `--trada-control-height` 定义：桌面 `32px`，`1023px` 以下或粗指针设备 `42px`；移动工作区 Tab 与菜单仍至少 `44px`。窄屏文本输入保留 `16px` 字号。
- 桌面页面左右留白 `16–20px`、上下 `16px`，面板内边距 `14px`、区块间距 `12px`；`600px` 以下页面留白 `14px`。各应用默认继承共享值，避免另设同义高度或旧间距覆盖；紧凑表格保持可读字号，主要收紧单元格上下留白。
- 文字按钮使用完整短句，默认不得断字或在 flex 工具栏中被压缩。搜索、筛选与动作按钮并排时，空间不足应让整个控件换行或纵向堆叠；禁止把中文动作压成逐字多行。确需多行的说明型大按钮必须由业务 class 显式声明，不得改变共享按钮默认值。
- 页面保持表格优先和工具效率，但不能把区块、说明、表单和保存动作全部压在一起；页面内边距、面板内边距和面板间距只从 foundation token 读取：`--page-padding-x`、`--page-padding-y`、`--panel-gap`、`--panel-padding`、`--radius`。
- 主内容区 spacing 单一来源：`AppShell` 的 `<main>` / `.main-content` / `.main-area` **只负责滚动，不加 padding**；页面内容间距由共享 `Page` 的 `.workspace` 消费上述 token。应用如需密度差异，只能在应用 `:root` 覆盖 token，不得重写 `.workspace`、`.workspace-content`、`.workspace-header`、`.trada-workspace-tabs__panel`、`.panel`、`.panel-heading`、`.stack`、`.main-content`、`.main-area` 等共享布局选择器。
- 同一层页面外沿与相邻区块间距各由一个容器负责。共享 `Page` 负责外沿与直属内容流，`WorkspaceTabsPage` 负责页签与页签内容区的间距。嵌套布局负责自身内部的分组。检查页头、提示、工具条与首个面板在实际渲染中是否对齐，并核对错误提示等条件区块出现时的间距。
- 权限抽屉、下钻抽屉和复杂配置表单应使用“摘要 -> 模块/分组 -> 明细 -> 保存动作”的垂直节奏；分组卡片、勾选列表、角色明细和确认保存行之间要保留可扫描的空白，不用说明文字堆密度。
- 表格单元格仍保持中高密度，主要通过表格外的控制条、摘要卡、面板标题和抽屉分段增加呼吸感。
- 信息密度优先服务于决策：紧凑不等于挤满。业务 KPI 卡只保留一个可解释的主数字及短标签；同一数值不得在卡内以大字和近义小字重复。计划、库存、仓库、客户等判断所必需的数量、名称和口径不得用省略号截断，空间不足时允许自然换行、横向滚动或进入可访问明细。
- 页面顶部的通知、状态和业务动作应优先合并到同一条紧凑工具栏；不得因分别使用工具栏组件而连续占用多行，将首个业务面板推离页面顶部。窄屏只在实际宽度不足时换行。FormDesk 制单台将资料变更通知与制单检查、签章、导出放在同一栏，显示偏好仅留在资料页。
- 默认不要用大面积空白、Hero 卡或重复状态按钮替代信息。页面级大摘要只在确有跨面板决策价值时保留；表格、矩阵和紧凑行优先直接呈现关键来源、范围、数量和动作。应用确需更高密度时，只能在本应用根级覆盖 spacing token，并在窄屏验收可读性，不能重写共享布局选择器。
- **工作区 chrome 密度（硬规则）**：资料清单工作区（Folio 资料中心的往来集团 / 主体 / 产品 / 产品规格 / 仓库资料，以及任何共用同一 AppShell 清单壳的 Folio 列表）必须把数据/飞书时效与主操作放在同一条紧凑工具条上：左侧共享 `SyncStatusBar`（图标 + 短时间），右侧删除通知、同步、新建等主按钮；`flex-wrap: nowrap`，共享 control height，禁止中间再留一整行空白。`Page` 默认仍为 `sr-only` 标题、不展示描述；不得再叠一层摘要 Metric 卡或全宽同步 banner。工作区可以紧凑，但不得把本条密度套用到 Modal 表单。
- 不使用大面积装饰背景。

### 操作按钮的语义、位置与分组（硬规则）

- **五级按钮形态与分工**：
  1. **实心主按钮**（`Button variant="primary"`）：实心品牌色填充，每语义区块最多 1 个，用于当前主提交/主新建动作。
  2. **极细浅边次按钮**（`Button variant="secondary"`）：与主按钮等高（`--trada-control-height`），仅保留极细浅灰边（`--color-border-input`），无厚重投影，用于并列常规动作。
  3. **危险按钮**（`Button variant="danger-subtle"` / `variant="danger"`）：常态入口使用无框浅红字（`variant="danger-subtle"`），与常用新建/编辑分区放置；二次确认框（`ConfirmDialog` 等）内的最终破坏性确认按钮使用实心红（`variant="danger"`）。
  4. **行内无框纯文字动作**（`TextAction` / `TextActionLink`，支持 `muted` 与 `danger`）：彻底去框，用于表格行与紧凑列表；在密集数据表（`.trada-data-table`）与树状行级次要操作中，细指针桌面端默认静默隐藏、行 `:hover` / `:focus-within` 时显现并保留占位，触屏/粗指针常驻可见。
  5. **无框纯图标钮与分段切换条**（`IconButton` 支持 `danger`、`SegmentedControl`）：去外框，仅悬停/选中态呈现浅底色层次。
- 删除、永久移除等破坏性动作，从入口到最终确认都必须声明危险语义：常态标准入口用 `Button variant="danger-subtle"`，确认弹窗内用 `Button variant="danger"`，表格内紧凑动作用 `TextAction danger`；菜单项使用现有危险项样式。沿用共享红色 token，不能只在确认弹窗变红，也不能用业务 CSS 手写红色。保留“删除 + 对象”文案和删除图标，颜色不能是唯一提示。取消、关闭和退出登录不自动归为删除。

### 无外框微符号状态与全站圆点收口（硬规则）

- 全站业务状态统一使用无外框零圆点的纤细线性微符号 + 语义纯文字（`@trada/ui/states` 的 `StatusBadge` / `MicroStatus`，默认 `indicator="icon"`），淘汰带点胶囊/小方框；仅严重阻断态允许通过 `blocker` 属性衬无边极淡底色。
- 全站仅保留两处圆点指示：① 侧栏底栏「N 人在线」总入口（展开列表内部不再逐行加圆点）；② 单软件多单据标签栏内的「未保存草稿」提示点（`.trada-workspace-tabs__dirty`）。其余摘要卡、横幅、同步条、权限矩阵与个人菜单均不放置装饰圆点。

### 多单据开合标签栏与门户微动效原语

- 同一软件内需要常驻主台账并动态打开/关闭多份单据或草稿时，使用 `@trada/ui/workspaceTabs` 导出的 `DocumentTabsBar` 或 `WorkspaceTabsPage variant="document"`（支持 `pinned`、`closable`、`dirty` 未保存提示点、`onCloseTab` 与 `onAddTab`）。
- 登录页与「所有应用」门户背景复用 `@trada/ui/motion` 导出的 `CharWaveCanvas` / `createCharWave`（浅银灰若有若无动态字符微浪，严格隔离前景交互区）与 `useRimTrace` / `createRimTraceController`（搭配 `.trada-specular-card` 实现 `@2x` 屏 `0.5px` 发丝级零内部光球邻近边缘光追）。
- **高频微交互与四类语义加载原语（`@trada/ui` 原生底座）**：
  - **原位复制翻字与动态取值**：`@trada/ui/controls` `CopyButton` 支持静态 `value` 或动态 `getValue`（同时导出 `copyTextToClipboard` 共享剪贴板回退），复制成功触发双层垂直滚轮翻字、描边对勾、`triggerHaptic('confirm')` 与 `aria-live="polite"`；禁止各 App 手写 `navigator.clipboard.writeText` 叠加全局 Toast。
  - **长按防误触确认**：`@trada/ui/controls` `HoldConfirmButton` 与 `@trada/ui/surfaces` `ConfirmDialog`（可选 `confirmMode="hold"`，默认 `'click'` 向后兼容）提供 `900ms` 线性蓄力确认，严格保持 `--trada-control-height` 等高按钮几何不收缩变形，支持鼠标左键、触屏与键盘按住 `Space`/`Enter`，轻点不足 `240ms` 原位提示「按住以确认」并通过 `aria-live` 播报。
  - **四类语义加载与按钮进度环**：`@trada/ui/states` `LoadingState` 与 `FullscreenState` 支持可选 `motif?: 'ring' | 'document' | 'sync' | 'stack'`（默认 `'ring'` 潮环，`'document'` 用于票据/PDF/AI 识别，`'sync'` 用于飞书与跨系统同步，`'stack'` 用于批量打包/矩阵重算），纯 CSS 驱动、颜色继承受控品牌令牌，并在 `prefers-reduced-motion: reduce` 下展示清晰静止几何图形；`@trada/ui/controls` `Button` 支持可选 `progress`（`0–100` 内嵌 `14px` 进度环）与 `done` / `doneLabel`（完成对勾态），全程保持按钮宽度不跳动。
  - **墨滴开关与长按加速步进**：`@trada/ui/checkbox` `Switch` 采用滑块圆心品牌色 `clip-path: circle()` 双向铺展（无轨道外飞溅墨点）；`@trada/ui/form` `NumericControl` 在 `showStepper` 下支持按住 `420ms` 后指数加速连发步进并在触界时自动停步轻抖。
  - **密码眨眼显隐、新密码强度与克制微反馈**：`@trada/ui/form` `Field type="password"` 支持可选 `revealable`（斜线收放眨眼显隐）与 `showStrength`（仅用于设置新密码的四段 `3px` 语义强度条，登录框与密钥框不开启）；`focusFirstInvalidField` 定位首错字段时触发单次 `±4px` 阻尼轻抖；`DeletionNoticeCenter` 在未读数新增时触发单次钟摆轻晃（绝不无限循环）；`RadioGroup` 保持平滑选中落点且不叠加额外圆点角标。全部微交互在 `prefers-reduced-motion: reduce` 下静默降级。
- 详情头部放当前对象的常用新建、编辑动作；低频的集团/业务组/整条记录删除放详情底部的独立管理操作区，或现有“更多操作”菜单的危险分组。不得把删除插在新建与编辑之间，也不得把整个父对象的删除混进子记录工具条。
- 同一标准操作区统一使用 `Button`，由共享 `--trada-control-height` 控制高度；不得混用紧凑 `TextAction` 制造一大一小的相邻按钮，不得单独覆盖字号、padding 或高度。表格行内才使用紧凑 `TextAction` / `TableActions`。
- **表格单元格禁止带「查看」文案的标签按钮**：进入详情/编辑应优先整行点击、`TextAction`/`TextActionLink` 或行尾 `IconButton`（必填 `label`）；操作列只用「编辑 / 删除」等不会折行的紧凑文字动作，同一格不得堆叠多个会换行的标签按钮。历史规范只区分工具条 `Button` 与行内 `TextAction`，没有禁止把「查看」做成独立 CTA，Folio 才出现过窄列里折行的「查看」。Folio 资料中心及同类运营清单必须按本条收紧。修订内容展开等非表格单元格文案（如「查看内容」）不在此禁。
- **密集列表与树状视图行级次要按钮按意图显隐**：在密集数据表、紧凑列表和树状视图中，低频行级次要操作（行内快捷编辑、移除、更多菜单触发器等）在细指针桌面端默认静默隐藏，仅在鼠标移入该行（`:hover`）或键盘焦点进入该行（`:focus-within`）时显现，且须保留占位（通过透明度与指针事件控制）避免行高或列宽抖动；在触屏或粗指针设备（`@media (hover: none), (pointer: coarse)`）及窄屏下保持常驻可见且可达点按，确保悬停绝不是唯一入口。关键状态标识、主待办 CTA 与阻断提示保持常驻可见。
- 页头、详情和面板的按钮组使用现有 `PageActions`（当前组内间距 `10px`，末端对齐、整项换行）；表格行使用 `TableActions`，确认弹窗使用 `ModalActions`。禁止用只有名字却没有布局定义的业务 class 代替操作组。独立底部管理操作区与内容至少隔开 `16px`，可用分隔线区分；窄屏整组换行，不压缩按钮或拆字。
- 危险入口仍须遵守权限、关联阻断和确认规则；本规范只规定呈现，不能通过红色样式替代后端鉴权或删除前确认。清除筛选、重置裁剪等可恢复视图操作保持中性；重置账号密码会失效旧凭据，使用危险语义。
- 护栏 `trada/design-system/test/button-policy.test.mjs` 按 manifest 扫描全部运行应用的共享按钮：检查可静态识别的删除/移除/解除文案、`Trash2` 图标及共享操作组混用标准/紧凑按钮；支持导入别名。动态文案、自定义菜单、位置与实际 CSS 尺寸仍须应用回归和浏览器检查，不能把静态通过等同于整个 UI 无违规。
- 验收必须同时检查危险语义、操作位置、同组高度、间距和窄屏换行。仅验证“能点击、请求成功”不构成视觉验收；涉及这些规则时覆盖系统现行松石绿主题、桌面和窄屏；不得为验收新增主题分支。

### 顶部工作区 Tab

- 同一页面内切换完整工作区内容，统一使用 `@trada/ui/workspaceTabs` 的 `WorkspaceTabsPage`；它组合共享 `Page`，不再额外嵌套页面壳层。Stoka 当前适用入口为“系统设置”的五类设置和“全盘透视”的三种视角。新增同类入口必须复用。
- Tab 单行排列，内容区占满可用宽度；不足时仅 Tab 列表横向滚动，不挤压文字、不换成多行、不隐藏共享滚动条。选中项在切换或窗口变窄时自动进入可见范围，不改变页面纵向滚动位置。
- Tab 栏相对 AppShell 的实际主 viewport 吸顶。窄屏页头占独立布局行，主 viewport 已位于页头下方，Tab 不再重复加页头高度；背景不透明，层级低于移动页头及所有弹窗。页面使用共享组件自带的 `overflow: clip` 几何，不能用 `overflow: hidden/auto` 制造阻断吸顶的中间滚动容器。
- 主操作随可用宽度整项换行，并在正常滚动位置保持可达。若吸顶页签会遮挡需要操作的工具条，可将工具条放在页签之前。用实际权限、长状态与待处理数据，在桌面断点两侧及受影响的最窄布局检查，滚动前后均用鼠标和键盘验证操作可达。业务表格仍使用自身的可滚动区域。
- 选中态使用共享主按钮样式，未选中态使用次按钮；保留可见焦点，窄屏触达高度至少 44px。列表必须提供可读名称及 `tablist/tab/tabpanel` 关联；Tab 键进入当前项，左右方向键循环切换，Home/End 跳到首尾，继续 Tab 进入内容或栏内操作。多个实例的 ID 不得冲突。
- 业务页面只向组件传入权限过滤后的非空选项、有效选中值、切换回调和内容。URL 解析、权限回退、刷新定位及保留无关 query/hash 由页面负责；组件不读写 URL，不持有业务数据或权限。系统设置使用 `section`，全盘透视使用 `subview`。表单是否保留挂载由页面决定，关闭不再活跃的确认弹窗，避免隐藏分类继续显示弹窗。
- 同步状态等辅助内容放在 `actions` 插槽，窄屏允许整块换行；客户、时间、计划口径、状态等只改变当前数据范围的筛选继续使用对应筛选控件，不赋予工作区 Tab 语义。
- 全局但只影响当前应用的数据口径（例如 Stoka 的共享计划放大）使用紧凑、可见的应用级工具条，而不是为每个工作区复制一份入口。状态简报默认收起为横条；异常以可读名称和图标标记，展开后才展示诊断、次级刷新或配置动作。相同副作用（如同步）只能有一个主要入口。

共享准入：系统设置与全盘透视是两个长期保留的 adapter，共享的是导航语义、键盘/焦点、选中项可见及吸顶布局；设置保存、备份恢复、库存计算、请求与权限均排除。删除任一业务页面不影响组件编译或另一个调用方；共享组件测试用独立示例选项验证此边界。规范 owner 为 `@trada/ui`，业务生命周期与 URL 由各调用方维护。

### 图标

- 按钮优先使用 `lucide-react` 图标。
- 主侧栏中每个可跳转的页面或资料类别都配一个与内容语义对应的 SVG 图标，优先使用 `lucide-react`；图标与可见短标签并列，不能只有文字、用字符/emoji 代替或让不同类别共用无意义的装饰图形。图标作为标签的视觉辅助，设置 `aria-hidden="true"`，导航项的可访问名称仍由文字提供；折叠后只隐藏视觉文字、保留图标与可访问名称，并能通过悬停提示辨认。移动菜单保留同一图标，使用共享移动导航的文字、背景和选中态。新增动态类别也须有图标兜底，再为正式类别指定语义图标。
- 侧栏折叠、退出、搜索、保存、删除、设置、菜单等通用动作必须用图标表达。
- 图标按钮必须有 `aria-label` 或 `title`。

### 浏览器标签与应用标识（硬规则）

- 浏览器标签是 App 壳层的一部分，不是各应用可省略的装饰。所有 `runtimeEnabled` 前端和 `/trada/` 静态应用切换器必须在 HTML `<head>` 中显式声明一个 SVG favicon 和一个非空 `<title>`；不得依赖浏览器隐式请求 `/favicon.ico`。
- manifest 中全部运行 App 的入口统一使用 `<link rel="icon" type="image/svg+xml" href="./assets/favicon.svg" />`、`<link rel="manifest" href="./assets/manifest.json" vite-ignore />` 与 `<link rel="apple-touch-icon" href="./assets/install-192.png" vite-ignore />`，资源位于各自 `public/assets/`（含 `favicon.svg`、`manifest.json`、`install-192.png`、`install-512.png`）。`/trada/` 总入口使用 `<link rel="icon" type="image/svg+xml" href="./assets/trada-favicon.svg" />` 与 `/trada/manifest.webmanifest`（`install-192.png` / `install-512.png`，桌面长按 `shortcuts` 分别指向各子应用专属 `/trada/<app>/assets/install-192.png`）。浏览器身份与 PWA 资源必须落在部署配置显式提供的 `/assets/` 或 `/trada/` 静态资源路由内，禁止放在会被 SPA fallback 接管的入口根路径；不使用内联 data URI，确保标识可检查、可缓存且构建/部署遗漏能被测试发现。
- favicon 视觉语法采用「分色深底色标体系」：统一 `32 × 32` SVG、`7px` 圆角、暖纸白 `#f7f7ef` 主图形与提亮焦点色，Trada 总标保持 `#15241f` 深森绿锚点，各运行中子 App 配对可区分的深色矿物底块与无字体路径业务图形，不得用 `<text>` 依赖本机字体，且全部 12 枚标识（含 Trada 总标）互不撞标。PWA 图标采用 `512 × 512` 全出血不透明画布，核心图形严格落在中央 80% 安全圆内，同时声明 `any` 与 `maskable`。
- App 标签标题与软件切换器共用身份来源，格式为 `<软件名称>｜<短动作>`，例如 `Richer｜管理会计`。名称取自 App manifest，短动作取自共享 App switch presentation；不得在 HTML 中另造不同的软件名或业务口径。根应用切换器固定为 `Trada｜应用切换器`。
- 新 App 脚手架先生成符合画布和配色的 Trada 占位图标；申请 `runtimeEnabled=true` 前必须替换为可区分的 App 图形、补齐共享 App switch presentation，并通过浏览器身份护栏。
- 防回归清单必须从 `trada/foundation/shared/src/app-manifest.json` 的 `runtimeEnabled` 项派生，禁止手写固定数量的应用数组。护栏位于 `trada/design-system/test/app-entrypoints.test.mjs`；静态切换器另由 `frontend/apps/platform/static/index.test.mjs` 覆盖；入口引用与 Nginx 静态资源路由的契约由 `docs/ops/nginx-trada-dual-app.test.mjs` 覆盖。

### 文件上传与文案（硬规则）

- 所有应用的文件、图片和附件上传统一使用 `@trada/ui/form` 的 `FileInput`。业务应用不得直接渲染原生 `<input type="file">`，原生控件只允许封装在共享组件内部并保持视觉隐藏。
- 可见上传框整块可点击，点击后打开系统文件选择器；上传框获得焦点后必须支持直接粘贴剪贴板文件，同时支持拖拽。Enter / Space 必须能打开文件选择器，禁用状态不得响应点击、拖拽或粘贴。
- 单文件和多文件使用同一交互。业务调用方只负责 `accept`、单/多选、业务校验、上传状态和错误反馈，不得复制上传框 JSX 或本地上传控件 CSS。
- 操作文案使用一条短句并完整显示，推荐 `选择、拖拽或粘贴文件`、`选择、拖拽或粘贴图片`。不要把操作说明拆成多行，不要写重复解释，不要用 `...` / `…` 或 CSS `text-overflow: ellipsis` 省略上传操作文案。
- 选中文件后显示完整文件名或明确数量（如 `已选择 3 个文件`）。长文件名可以自然换行，但不能用省略号隐藏；格式不支持、剪贴板无文件等失败必须给出用户可理解的反馈。
- 必需格式、大小限制保持简短可见；补充教学放在上传框外的按需说明入口，校验失败就地显示。不要把长说明塞进上传框造成拥挤和换行。

### 用户可见文案：业务语言与内部话术边界（硬规则）

主工作区（业务页面、面板、弹窗、Toast、表格）只使用业务语言。实现细节（Excel Sheet/列/行结构、数据库字段名、原始异常文本、内部权限 key、内部 ID）只允许出现在专门的操作指南/帮助页面或开发者文档里，不得复制进主工作区的 `Panel` `hint`、字段说明、Toast 或空态文案。

不得在主工作区展示：

- **导入/导出模板的实现结构**：Sheet 名、列字母（“B 列”“D 列起第 2 行”）、内部起始行号等 Excel 实现细节。业务口径要用业务语言表达，例如把“D 列起第 2 行为 ISO 周度到港量”改写为“上传文件里每个产品每周的到港量”；模板结构说明放进模板下载文件本身或专门的操作指南页，不进入主工作区的筛选栏、表头或提示文案。
- **内部字段名、表名和权限 key**：`snake_case`/`camelCase` 技术字段、`inventory.view` 一类权限 key、内部枚举原始值。业务用户看到的必须是人类可读的 `label`；需要给管理员保留可核对的技术标识时，只能作为次要的小字信息，不能是唯一的识别方式，也不能出现在业务用户可达的页面。
- **原始异常文本**：`error.message`、HTTP 状态码、SQL/驱动异常原文不能直接透传给用户。`catch` 分支必须把异常转换成业务语言提示；技术原文最多记录到日志或审计，不进入用户可见文案。
- **内部 ID 兜底**：`authUserId`、其它内部 UUID 不得作为显示名缺失时的兜底文本。缺失显示名时使用业务占位符（例如“未知负责人”“待关联”），而不是把原始 ID 渲染给用户；显示名长期缺失应视为数据缺口去修，不是靠前端兜底掩盖。

例外：专门的操作指南/帮助页面（当前只有 Stoka 的 `StokaOperationGuide`）允许说明 Excel 模板的 Sheet/列/行结构，因为用户需要照此准备上传文件。这类页面必须在导航中明确标注为“指南/帮助”性质，不能是用户默认停留、承担筛选和操作职责的主工作区页面。

### 文案准入与交付门槛（硬规则）

新增功能、新增字段和纯文案修改均适用。默认不添加解释段落；先回答「这句话帮助用户完成哪个当前操作或避免哪种具体误填」，没有明确作用就删除。实现说明、模型生成结果和开发者自测结论不能直接成为产品文案。

写入 JSX 前，每条新增或修改的说明必须按下一节的信息分类表确定位置：重复内容删除；当前事实、必需输入约束和操作后果直接显示；填写示例、术语解释、默认值来源等补充说明放在对应字段或分组旁的共享帮助入口；完整教学进入帮助页。不得先把说明堆进正文，再等用户要求收起。

- **先核事实，再压缩表达**：日期截止口径、默认时区、数量/金额单位、是否覆盖旧数据、权限及成功条件必须来自当前业务契约与实现；未知信息保持待确认。模型辅助改写后仍由实施者核对，不能为句子流畅新增承诺或业务规则。
- **就近且可发现**：字段说明紧邻字段标签；分组说明用 `titleHint`。独立短标签本身需要解释时，可用共享 `HelpTip` 的 `triggerText` 让文字直接触发说明，以共享虚线下划线提示可交互，不再另放信息图标。标签已经承担选择、排序、跳转等操作或用于关联输入框时，保留标签旁的信息图标。帮助入口与标签对齐，不能把孤立图标放在弹窗顶部让用户猜它解释哪个字段。两种形式均使用共享视觉和交互，hover、focus、点击/触屏均可查看。
- **简短且不重复**：标签只命名对象，按钮只描述动作，说明只补充标签没有表达的信息。默认一至三句，必要时用一个具体例子；不添加“在这里可以…”、“系统支持…”之类复述界面的文字，不把技术术语搬进 tooltip 当作合规处理。
- **分隔与眉题**：界面自有文案不使用中点 `·` 拼接字段；优先用独立文本、间距和换行组织信息，纯文本场景按语义使用中文标点。不得修改用户录入内容、业务原文或专名中的中点。区块不添加仅重复主标题的眉题、英文大写 Overline 或装饰性小标签；额外分类、所在对象、认证品牌等必要上下文可以保留，标签与内容应就近呈现。
- **交付必须审查新增文案**：在实现说明或评审记录中列出受影响说明的「用途 → 呈现位置 → 为什么需要」，相同用途可以合并记录。检查默认视图、帮助打开状态以及相关错误/阻断状态；纯改文案也不能跳过。评审者应退回未分类的新增常驻说明，现有页面写法不是新增例外依据。

例：「库存有效日期」是可见字段标签；「例如 9 月 2 日晚盘点请填 9 月 2 日」进入标签旁 `HelpTip`；「已有更新日期的数据，不能用较早报表覆盖」是当前阻断，直接显示；按钮旁再写「点击确认按钮完成同步」应删除。

### 信息分层与按需说明（硬规则）

适用于manifest 中全部运行应用及以后新增应用。主工作区默认展示完成当前任务所需的信息；背景说明、操作教学和规则解释按需展开，不常驻堆叠。

| 信息类型 | 默认呈现 | 示例 |
| --- | --- | --- |
| 当前任务的事实与控件 | 直接显示，使用短标签 | 客户、金额、单位、当前筛选、选中数量、保存动作 |
| 补充口径、字段来历、操作方式 | 标题旁共享说明入口 | 默认客户如何排序、库存计算公式、从哪里取得配置值 |
| 多步骤教学、长篇规则、模板结构 | 明确的使用帮助、手册或折叠说明区 | 完整接入步骤、导入模板准备、业务规则手册 |
| 错误、阻断和操作后果 | 在发生位置直接显示 | 校验失败、权限限制、数据待确认、未保存、同步失败、覆盖/删除/锁账后果 |

执行要求：

- **禁解释界面自身的副标题与问号说明气泡（全站默认）**：主工作区页面、面板与表单一律不添加解释界面自身用途的副标题或说明段落（如“在这里管理…”、“勾选多个后…”、“点击下方按钮…”），也不默认在标签或标题旁堆放问号/信息说明气泡。能从标签与上下文直接看懂的字段不挂 `HelpTip` / `titleHint`；只有无法从标签本身读出的真实业务口径、计算公式或数据来源才按需挂接共享帮助入口。
- 删除标题和按钮已能表达的重复文字；不要在 Tab 下、Panel 标题旁和字段下重复讲同一个功能。复选框已表达选择情况时，不另加“已选择 0 个”；没有修改时，不常驻“当前修改已保存”来填空。
- 有用的补充说明优先使用 `Panel` / `CollapsiblePanel` 的 `titleHint`；非面板标题使用 `@trada/ui/surfaces` 的 `HelpTip`，传入简短可访问名称和 `content`。独立文字入口传入 `triggerText`，可访问名称 `label` 必须包含完整可见文字（如“9月进度”对应“9月进度说明”）；文字由共享组件渲染为原生按钮，不能把交互元素嵌入其中。省略 `triggerText` 时保留信息图标入口；禁止在业务侧另造悬停组件或用 CSS 隐藏图标。`hint` 保留给当前状态、计数、时效和需要立即处理的信息，不能用来放静态教学段落。
- 每个语义分组最多一个说明入口，优先合并相邻字段的共同说明；能删掉的重复文字直接删除，不机械地把每一句改成一个信息图标。提示内容保持一至三句；需要列表、链接或多步操作时进入明确的帮助区，不塞进不可交互的 tooltip。
- 说明默认不占正文高度；鼠标悬停、键盘聚焦、点击/触屏均可查看，Escape 可关闭且不误关父弹窗。提示可被鼠标进入阅读，不能被滚动容器裁切或超出窄屏；关闭后保持焦点合理。只使用浏览器原生 `title`、只支持 hover、把帮助按钮放进另一个按钮或字段标签内，均不满足要求。
- 当前阻断原因、输入必需单位/范围、财务证据缺口、权限限制、未保存内容、上传/同步进度、提交目标和不可逆后果不藏进 Hover。可压缩文案，但用户作决定时必须看得到。成功反馈仍按瞬时通知与持久状态规范处理，不能用隐藏提示替代真实结果。
- 实际业务内容（合同原文、备注、凭证、操作记录）以及用户主动打开的帮助页不属于“冗余说明”，不得按文字长短删减。减少文字不能改变字段含义、业务口径、权限或确认门槛。
- 同类问题按manifest 中全部运行应用的实际调用点排查；共享说明组件统一交互与可达性，应用自己判断内容属于说明还是状态。禁止用全局 CSS 隐藏所有 `small`、`p`、`hint`、`description`，也禁止共享组件按字符串长度自动决定隐藏。

评审应记录哪些说明移入帮助、哪些状态保留，并验证默认页面、Hover/焦点/触屏、窄屏及失败状态；现有长段落不是新增冗余说明的豁免理由。

### 工具条与筛选行对齐（硬规则）

工具条/筛选行内混合搜索框、下拉、按钮时，所有控件的可交互区域（输入框、下拉触发器、按钮）必须落在同一条基线上，不得因为某个控件带了可见字段标签而把整行撑成参差的两层。

- `SearchField`、`Button`、`ChoiceSelectControl` 是单行锚点控件，只占一行高度；`Field`/`SelectField`（`.field` 结构）是标签在上、控件在下的双行锚点，天然更高。二者混排在同一 flex 行时，容器必须使用底部对齐（`align-items: flex-end`），不能用居中对齐——居中会让双行控件的实际输入区域比单行控件更靠下，形成截图里那种参差。`@trada/ui/layout` 的 `PageActions`（`.page-actions`）已改为默认 `flex-end`；业务本地筛选行（例如各应用自建的 `*-filters`/`*-toolbar` class）也必须使用同一对齐方式，不得局部改回 `center`。
- 工具条/筛选行里的下拉筛选，如果不需要向用户展示可见标签文本（多数纯筛选场景属于这类），必须使用 `@trada/ui/choiceSelect` 的 `ChoiceSelectControl`（只保留 `aria-label`），不要用带可见 `label` 的 `SelectField`——这是“表格单元格、工具条和无可见字段标签的紧凑场景走 `ChoiceSelectControl`”既有规则在对齐场景下的直接应用，不是新规则。只有工具条确实需要给用户展示“产品筛选”“仓库筛选”这类标签文字时才使用 `SelectField`，且此时同一工具条内的其它控件也要接受“底部对齐、顶部不齐”的视觉结果，不能既要可见标签又要求四个控件顶部对齐。
- 护栏：`ui-unification-guards.test.mjs` 已覆盖原生 `select`/`checkbox` 等硬约束；工具条对齐目前以人工审查 + 共享 `.page-actions` 默认值为准，后续如需要自动化护栏（例如断言工具条内控件顶部/底部差值），补在 `trada/design-system/test/form-primitives.test.mjs`。

### 数据时效与同步状态（硬规则）

Stoka 手机端的全局工具区采用轻量状态行与操作行：通过同一 `SyncStatusReadout` 显示「后端读取」「飞书拉取」短来源名和各自时间，保留异常/无权限/模拟状态及按需详情；状态行不加独立卡片背景，同步图标置于右侧。计划放大、口径与「更多」通知入口位于下一行。通知中心可用 `mobileTrigger` 配置同一入口的移动标签与图标，未读标记和原通知流程保留；其它应用未配置时仍用铃铛。此项是经确认的 Stoka 手机端呈现，桌面沿用图标与时间。

后端读取、飞书拉取、资料加载等「数据时效」展示统一走 `@trada/ui/syncStatus`（`SyncStatusBar` / `SyncStatusReadout` / `FeishuMark`）。Stoka 与 Folio 是两个长期 adapter，必须消费同一套触发器与悬停披露，不得再实现第三套 sync pill、自定义 `FolioSyncStatus`、`folio-sync-*` 样式或本地 time formatter 副本。

- **默认收起**：主工作区只显示图标 + 短值（今日仅 `HH:mm`，跨日 `YYYY-MM-DD HH:mm`，时区 `Asia/Shanghai`）。完整诊断、同步计数、失败原因与重试仅在悬停/聚焦的 popover 中。
- **不得与左上角品牌抢位**：禁止全宽同步 banner、带边框的自定义 sync chip，或把 ISO 时间戳原样铺在主工作区 chrome。打开 `Modal` 时必须传入 `detailsSuspended`，收起时效 popover。
- 护栏：`sync-status-governance.test.mjs` 锁定 Folio 与 Stoka 都从 `@trada/ui/syncStatus` 导入；`ui-unification-guards.test.mjs` 禁止 Folio 另起 sync 组件，并禁止表格单元格标签化「查看」。

### 表格系统

**R1 页面原型与同构契约**：`catalog.json` 使用 schema v2，给既有 70 条页面/入口逐条声明 `archetype`（`list/detail/form/workspace/canvas`）、`surface`（`table/cards/form/canvas`）、`columns`、`listGroup`，并给每个 App 声明真实清单适用性。真实表格要按实际列逐一登记 `columnBindings`（列 key、含义、语义与源码证据），不得漏列或虚构 URL；页面没有实际表格时列绑定为空。`surface` 描述主要任务表面，工作区或卡片页确实渲染的内嵌表格也登记列绑定，但不得借用其他页面的表格或将整页改称清单。清单默认用表格，卡片等例外须写页面 ID、现状、原因、owner、退出条件和证据。只在相同业务任务的 `listGroup` 内审查身份、状态、日期、动作列的含义与呈现，不制造业务不存在的列；数量与金额、业务日期与更新时间分别标注。新增的 `ratio/duration/count/contact/file/reference` 分别承载比率、时长、记录个数、联系方式、文件和关联引用，不能借扩展枚举抹平业务差异。P3 完成声明核对和 Folio/Stoka/Richer/PassAuth 四个 UI 样板，其余真实清单的差异要登记为待迁移，不以元数据完成冒充全 App 表格已收敛。Stoka `DataTable`、Folio 表格系统与 PassAuth 账号表仍保留各自业务边界。P1/P2/P4/P5 改动目录所引用的源码或入口时，也须同批更新证据哈希、URL proof 与成员映射。字段、白名单和门禁细则

所有 App 的普通数据表共用以下窄屏自适应与空数据规则：

- **窄屏与手机端统一采用「可读列宽 + 冻结首列横滑」（硬规则）**：交互数据表不改造成松散卡片列表，也不允许把多列锁死在手机屏宽内等比压缩成大面积省略号。使用 `@trada/ui/table` `DataTableColumnGroup` 时，共享层自动按各列语义最小宽度（`DATA_TABLE_COLUMN_WIDTHS_REM` 及可选列级 `minWidth`）通过 `computeDataTableMinWidth` 写入父表 `--trada-data-table-auto-min-width`（调用方显式设置的 `--trada-data-table-min-width` 仍优先）；表头文字与列排序/筛选触发器保持单行完整可读、不截断为省略号。超出容器宽度的业务表通过 `DataTableColumnGroup stickyFirstColumn`（或表格类名 `.trada-data-table--sticky-first-col` / 单元格 `.trada-data-table__cell--frozen` + `data-frozen-edge="true"`）在横滑时固定首列（编号或主名称）并随 `ScrollArea` 的 `data-scrolled-x="true"` / `data-scrolled-x-end="true"` 展现边界阴影；窄容器下（`@container (max-width: 560px)`）首列若为 `wide-content` 自动收束至 `min(11rem, 48cqi)`，确保右侧留足可滚动阅读区。`TruncatedCell` 在触屏端支持点按展开完整内容。
- **保留表头时使用表内空状态**：列名仍能帮助用户理解当前范围时，表格继续渲染 `thead`，并在 `tbody` 内使用 `@trada/ui/table` 的 `TableEmptyState`。调用方只传与实际列数一致的 `colSpan`、业务标题、说明和可选动作；共享模块统一跨列、在当前可见表格视口内水平/垂直居中、最小高度、浅底色、文字层级和 hover 行为。
- **禁止表头与空状态脱节**：不得保留空 `tbody` 后在表格或滚动容器外紧接通用 `EmptyState`，不得手写只有一行文字的 `td colSpan`，也不得在各 App 复制空表布局或底色 CSS。筛选为空时应明确写“没有匹配结果”并提示调整筛选；初始数据为空时说明如何建立第一条记录。
- **不保留表头时使用普通空状态**：如果当前场景没有必要展示列结构，可以不渲染整张表，并在原位置使用 `@trada/ui/states` 的 `EmptyState`。单个单元格缺值继续使用 `—` 或明确的业务缺失文案，不使用 `TableEmptyState`；固定打印单据、PDF 文档排版表和非数据矩阵不迁移为空表状态。

Stoka 标准业务表格统一使用 `frontend/apps/stoka/src/components/TableSystem.tsx` 暴露的表格系统，并通过 `components/Primitives` 调用：

- 标准列表使用 `DataTable`，不要在页面内手写 `data-table`、排序按钮、筛选按钮和筛选浮层。
- 同类数字可通过列的 `groupTitle` 生成两行分组表头；单位放在列标题，单元格保持数值优先。`controlsPosition="bottom"` 可将批量控制区放在表格下方，未指定时保留顶部布局。
- 已保存计划按客户、月份、产品展示身份，每个大仓一行；产品、月份、客户及仓库筛选统一进入对应列头，表底显示可清除的条件与排序摘要，不再重复保留三个独立筛选下拉。组合身份列可在同一筛选浮层内分组展示客户、产品和月份；筛选及排序后每个连续计划组的首行必须重新显示身份，不能让拆分行失去归属。计划行使用 `onRowContextMenu` 呼出操作菜单并移除右侧操作列，同时支持普通点击、Enter/Space 和 Shift+F10；菜单内容继续按页面权限提供，关闭时恢复焦点。
- 列筛选使用 `TableFilterSelect`、`TableFilterNumber`、`TableFilterDateRange`、`TableControlSummary` 和 `TableFilterChip`；有筛选值时筛选按钮必须显示已筛选状态。枚举列支持单选等于和多选；数字列支持比较、范围和空值；日期列支持起止范围和空值。
- 可加总列可在 `DataTable` 提供合计行：合计跟随当前已筛选行，固定在表格视口底部；不可加总列显示 —。不要把合计理解成未筛选的全库汇总值。
- 表头筛选菜单必须渲染为顶层浮层，不被面板、表格容器或横向滚动区域裁切。
- 批量选择、已选数量和批量删除等表格级动作使用 `DataTable` 的批量控制区，放在表格控制条内；页面不要再自建 `bulk-select`、`bulk-actions` 或单独的表格批量 toolbar。
- 每个可排序数据列都应提供 `sortField`，排序状态由页面业务逻辑持有，表格系统只负责统一呈现和交互；多条件排序使用同一排序栈，并在表格控制摘要中用可拖动排序芯片调整优先级。
- “计划与订单”的已保存计划、历史计划和客户订单记录均接入列头筛选、多条件排序及筛选结果合计；有效条件写入 URL，刷新后保留，清除时保留其它页面参数与 hash。批量选择以筛选后可见的业务记录 ID 为准，计划多个大仓行仍只算一份计划。计划达成率放在“状态”分组中的独立列，按大仓展示叫货量/完整原始计划；百分比不相加，表底按去重订单总量/可见原始计划总量计算。订单覆盖缺少计算证据时显示待确认，不能因缺口为空而标记正常。
- Stoka 的运营列表必须逐列声明 `width`，使用共享的纯几何语义：`identity`、`status`、`compact-control`、`date`、`quantity`、`actions`、`wide-actions`、`content`、`wide-content`。这是列空间契约，不承载排序、筛选、状态色、权限或业务渲染；这些行为继续留在 Stoka `TableSystem` 和页面中。不要按列顺序写 `nth-child` 宽度，也不要把 `MatrixTable`、文档预览或二维业务矩阵塞进该契约。
- 身份列（集团名、主体名、往来单位名、产品名等）在固定语义列宽下必须单行截断并保留 `title`/悬停完整文案，禁止为自适应列宽把名称折成多行。列几何优先走 `@trada/ui/table` 的语义宽度（如 `wide-content`、`identity`），不得在单元格内用换行代替截断。
- **Folio 清单表能力**：Folio 全部资料表（往来集团、主体、产品、产品规格、仓库资料）必须同时具备搜索、排序与状态筛选，并共享同一套 Folio 表格控制，不得各页各写一套筛选条或遗漏排序入口。搜索走 `@trada/ui/form` `SearchField`，无可见标签的状态筛选走 `@trada/ui/choiceSelect` `ChoiceSelectControl`，列宽走 `@trada/ui/table` `DataTableColumnGroup`。Stoka `TableSystem` 仍只服务 Stoka 运营表；不得为 Folio 单方需求把筛选/排序上移成新的共享表格运行时。
- PassAuth 的账号/授权/密码矩阵是经登记的例外：它复用 `@trada/ui/table` 的 `DataTableColumnGroup` 仅获得列宽几何，不迁移到 Stoka `DataTable`，更不能把账号授权或密码行为抽进共享表格。新增账号矩阵字段时仍须逐列选择上述语义宽度。
- 全盘透视矩阵、覆盖率周期矩阵这类非标准二维业务矩阵使用 `MatrixTable` 承载专用 `thead`/`tbody`，不要在页面内手写原生表格外壳；控件密度、圆角、横向滚动和状态色继续遵循本文规范。

### 常驻动态摘要

有跨记录待办、风险或经营判断需求的页面级信息总结统一使用 `@trada/ui/dynamicSummary` 的 `DynamicSummary`，作为共享 `Page` 内容中的常驻紧凑摘要卡，不使用独立大 KPI 卡阵列或默认隐藏的摘要小按钮代替。页面实际没有可解释的摘要数据时不为凑数量伪造指标；登录与整页权限门禁不增加业务摘要。当前接入 Stoka、Richer、Expenses 与账号中心；FormDesk、Calculator、Seal 不新增此摘要。PDF、制单、测算、业务地图和表格继续保留各自工作结构。

- 默认显示最多 5 项，用户可选 4 / 5 / 6 项；不足时显示实际项目，不填空卡。按摘要容器的可用宽度换行，窄工作区不能只按浏览器宽度硬排多列。只有收起状态确有隐藏项时显示“全部展开”，展开后显示当前有权查看的所有摘要，包括正常、零值及只在展开中显示的项目。卡片值只显示一个主数值与单位，日期、对象或当前阻断可作短补充；统计教学与排序解释放在共享 `HelpTip`。
- 自动排序先使用应用提供的严重程度：紧急、近期预警、证据待确认/过期/失败、需关注事项、普通事件、常规数据；同级告警或事件按明确的发生/处理时间排序，再按个人置顶、个人顺序、应用默认顺序稳定排列。无告警、无事项的已知零值默认后置。不得用零库存、单独的历史断货日期或显示颜色自行制造“当前断货”；库存预测状态仍由 Stoka 的既有同仓同 SKU 计算决定。
- “摘要设置”允许开启/关闭紧急事项自动靠前、无事项后置，拖动或用上下移动按钮调整常规顺序，为每项选择自动展示、优先展示或仅展开显示。开启自动排序时，紧急/预警及证据待确认项目可超过常规置顶，并覆盖其“仅展开”选择；超出默认数量的需关注项目另有明确展开入口，不会静默消失。
- `state` 区分已知、未知、过期、读取失败、读取中和不适用。非已知状态不显示旧数值及单位，也不能显示绿色安全结论；应用可传“待核对”等业务状态名称。部分组合未知时保留其它组合的已知风险，但不得把已知子集说成全量安全。金额、单位、日期与范围沿用应用真实契约，不新增猜测合计。
- 摘要展开和跳转明细使用同一数据范围与证据。Stoka 本周/下周/本月/下月可能重复命中同一缺口，不能直接相加；预计到港与预计可入仓分开。没有可靠船舶/航次身份的数据不得称“几艘船”，仅展示来源确实支持的入仓数量或组合数。
- 刷新时更新数值与排序；鼠标或键盘正在操作摘要、设置弹窗打开时固定现有项目位置，退出交互后再重排。冻结的仅是项目标识，已撤销权限的项目立即移除，数值和证据仍更新；新增的需关注事项保留明确展开入口。
- 偏好通过 `SummaryPreferencesProvider` 按**当前登录者 + 应用 + 页面**在本机保存，不使用正在管理的账号或正在查看的客户作为登录者。只保存摘要标识、展示数量、顺序与开关，不保存业务值、标签、身份凭据或权限。不承诺跨设备同步；未取得稳定登录者身份时只在当前页面内存应用设置，保存失败必须如实提示。

共享准入：Stoka 预测摘要、Expenses 批次摘要和 Richer 证据摘要均为长期 adapter。共同不变量是展示排序、披露和非敏感偏好，不是库存、用印、财务或账号规则；移除任一 adapter 不需要修改其它调用方或共享排序逻辑。

新增文案分类：摘要名称/数值/当前日期/失败状态直接显示，帮助判断当前事项；“全部展开、摘要设置、保存设置、上移/下移”是直接操作；优先级规则进入设置内帮助；常驻重复零态解释、实现细节和无关教学删除。

### 共享组件库 `@trada/ui`

平台 UI 基元统一收口到 `@trada/ui`，**PassAuth、FormDesk、Stoka、Seal、Expenses、Richer、Calculator、Folio、Buttercheck、Label 十个应用都必须共用同一份实现**，未来新软件也从这里取用，不在各应用内重复造同名组件或同名 CSS。当前采用情况和允许例外以本节及下方「例外治理」为准；历史分叉见 [UI 文档索引](../../docs/ui/README.md)，不得据此恢复旧实现。

边界：

- **上移到 `@trada/ui`（业务无关）**：
  - `@trada/ui/controls`：`Button`（`variant: primary | secondary | danger | black`，默认 `type="button"`，图标走 `icon` 属性；可选 `loading` / `loadingLabel` 保留焦点、预留宽度并阻止重复激活）、`IconButton`（必填 `label`，自动补 `aria-label`/`title`）、`TextAction`（表格内文字按钮动作，`danger` 表示删除类）、`TextActionLink`（表格内文字链接动作）、`ButtonLink`（按钮外观的导航链接）。
  - `@trada/ui/form`：`Field` / `DisplayField` / `SelectField` / `DateInput` / `MonthInput`、`FormGrid`（`variant: default | compact | filters`）、`FilterGrid`、`FormSummary`（`tone: plain | stats | errors`）、`FormActions`（`inline`）。单选业务选项必须使用 Trada `SelectField`；表格单元格、工具条和无可见字段标签的紧凑场景使用 `@trada/ui/choiceSelect` `ChoiceSelectControl`。业务应用禁止直接渲染原生 `<select>`，共享库不提供 native select 兼容组件，也不得通过导入别名绕过。业务顺序不能重排时设置 `sortOptions={false}`，审批摘要等长选项设置 `wrapOptionLabels`，完整内容不得用省略号隐藏。
  - `@trada/ui/checkbox`：所有 checkbox 式布尔、权限、行选择和批量选择统一使用 `Checkbox` 或 `CheckboxField`；switch 式开关统一使用 `Switch` 或 `SwitchField`。业务 App 与共享 UI 都不得渲染 `<input type="checkbox">`、以 `createElement` / `document.createElement` 构造 checkbox，或用 `input[type="checkbox"]` 编写视觉样式。应用本地 CSS 只可安排共享控件在业务布局中的位置，不能重建 checkbox/switch 的视觉、状态或焦点样式。
    - **派生与预选引用**：由已选项目自动带出、或由当前页面上下文预选且不可在此处改写的值，必须使用 `DisplayField` 展示标签和值；它不是禁用输入框，不能使用 `Field` + 空 `onChange` + `disabled` 伪装。值尚可由用户选择或重选时，继续使用 `SelectField`；`DisplayField` 不承载业务对象、权限或计算规则，只接收调用方提供的展示值。
    - **下拉内新增**：凡选项来自当前 App 可由用户维护的业务资料（例如客户、供应商、物流商、品名、品类、报销分类），下拉弹层底部必须通过共享 `createAction` 显示完整短句 `＋ 新增…`，并打开真实、可保存且有权限校验的新增流程。禁止把新增编码成伪选项值，禁止在字段外侧并排放置“＋”，保存成功后应刷新选项并自动选中新记录。
    - **不提供新增的边界**：固定枚举（状态、方向、币种、含税/不含税、系统角色）、筛选器、只读历史引用、权限目录、外部系统同步选项，以及当前用户无创建权限的数据源，不显示装饰性或不可用的“＋”。如果新增动作属于另一个 App，使用明确的导航动作，不在当前表单伪造本地新增。
  - `@trada/ui/workspaceTabs`：`WorkspaceTabsPage`（顶部吸顶工作区 Tab、横向溢出和键盘导航；URL 与业务生命周期由调用方负责）。
- `@trada/ui/syncStatus`：`SyncStatusBar` / `SyncStatusReadout`（紧凑共享状态条、图标 + 调用方提供的状态/时间，悬停、聚焦或点击按需展示详情）及共享的真实彩色 `FeishuMark`。Stoka 的后端/飞书读取与 Folio 的飞书资料/应用投影是两个长期 adapter；共享的只是容器、呈现、焦点和披露行为，状态判断、时间来源、错误翻译、API 与权限仍由各应用持有。删除任一 adapter 不改动另一个调用方或共享组件。打开 `Modal` 时必须传入 `detailsSuspended`，收起时效 popover，避免详情浮层与弹窗抢位。
- `@trada/ui/deletionNotices`：`DeletionNoticeCenter` 是顶部非阻断资料变更入口。它只管理列表呈现、当前用户切换后的清空、焦点刷新和 30–60 秒轮询；调用方提供读取、已知晓和恢复回调，并自行保持 API、会话、权限和业务数据边界。打开通知不会自动标记已读，普通用户的“已知晓”不影响其他用户，恢复操作仅在调用方授权后显示并需二次确认。
  - `@trada/ui/layout`：`Stack`（`compact`）、`PageActions`、`RowActions`、`TableActions`、`ChipList` / `Chip`。
  - `@trada/ui/table`：`TableEmptyState`（保留表头时唯一的空数据表体表达）、`DataTableColumnGroup`（自动计算可读最小宽度 `--trada-data-table-auto-min-width`，可选 `stickyFirstColumn` 与列级 `minWidth`）、`DATA_TABLE_COLUMN_WIDTHS_REM`、`computeDataTableMinWidth`、`TableToolbar`（窄屏自动双行等宽与触控芯片）、`TableColumnFilter`（窄屏默认 `mobileSheet` 底部筛选弹层）、`TableSortHeader`、`TruncatedCell`（支持悬停/聚焦/触屏点击披露）；不承载业务行、查询、筛选、排序或权限。Folio 清单的搜索/筛选/排序由 Folio 表格控制组合这些几何与 `SearchField` / `ChoiceSelectControl`，不把 Stoka `DataTable` 上移。
  - `@trada/ui/controls`：`Button`（`loading` 态保留焦点且拦截重复点击/回车）、`ButtonLink`、`IconButton`、`TextAction`、`TextActionLink`、`SegmentedControl`（32px 单轨切换器，内置方向键漫游焦点）、`CopyButton`（等宽防抖动原位复制，1.5s 对勾反馈并静默 `aria-live` 播报）。
  - `@trada/ui/form`：`Field`、`SelectField`、`TextAreaField` / `TextAreaControl`、`DisplayField`、`DateInput`、`MonthInput`、`NumericField` / `NumericControl`（受控草稿态数值输入，防 `"NaN"`、禁聚焦滚轮误改、粘贴清洗货币符号与逗号、支持 `prefix`/`suffix` 单位槽）、`FileInput`（支持 `variant="compact"` 32px 行内触发）、`SearchField`、`CheckboxField`、`FormGrid` / `FilterGrid`（`<= 640px` 单列全宽自适应）、`FormActions`、`FormSummary`、`focusFirstInvalidField`。
  - `@trada/ui/surfaces`：`Page`（**所有应用页头和页面纵向节奏的唯一来源**，见下「页头单一来源与显示规则」）、`Section`（>=2 个相关面板的外部分组标题唯一模式）、`Panel` / `CollapsiblePanel`、`Modal` / `ModalActions` / `ConfirmDialog` / `useConfirmDialog` / `Drawer`（通用确认/编辑弹窗一律走共享 Modal，头尾固定三段式、中间 `ScrollArea` 带滚动边界线，复杂表单/详情弹窗通过 `mobilePresentation="sheet"` 在 `<= 767px` 自动转为带安全区留白的底部抽屉；通用侧滑详情走共享 Portal `Drawer`，支持 `side: 'right' | 'left' | 'bottom'`、可选 `maxHeight` 与 `mobilePlacement: 'bottom' | 'side'`（默认 `<= 767px` 自动转底部抽屉），默认聚焦抽屉标题；禁止手写 dialog 或调用 `window.confirm`；只有浏览器同步离页/`beforeunload` 契约允许保留原生确认）。共享 Modal/Drawer 负责可见性过滤后的初始聚焦、Tab 焦点约束、允许时 Escape 或点击遮罩关闭，以及关闭后恢复触发点；隐藏关闭按钮的不可关闭状态默认同时禁用 Escape 与遮罩关闭。业务专用抽屉如 Seal PDF 工作区除外。
  - `@trada/ui/shell`：`AppShell`（侧栏折叠态悬停/聚焦即时右侧 Tooltip）、`AppSwitchMenu`（软件切换菜单）、`SidebarCollapseButton`（统一侧栏折叠按钮）、`PermissionDebugFloatingNotice`（模拟账号提示条）。
  - `@trada/ui/states`：`LoadingState` / `EmptyState` / `ErrorState` / `SuccessState`（加载/空/错误/成功统一状态表达）、`StatusBadge`（支持 `indicator: 'dot' | 'icon' | 'none'` 非色彩语义图形）、`InlineStatus`（固定高度原位 `idle | saving | saved | error` 状态槽）、`PermissionGate`（`allowed` + `fallback`，统一权限显隐；前端隐藏不替代后端鉴权）。
  - `@trada/ui/floating`：`FloatingPopover`（自动计算可用高度 `--trada-floating-available-height` 避免视口裁切，支持 `mobileSheet` 在 `<= 767px` 转为带标题与关闭按钮的底部弹层）、`FloatingToolbar`、`FloatingAction`、`FloatingInteractionScope`、`useFloatingLayerPosition`、`useFloatingPresence`、`useMenuKeyboardNavigation`（统一 `role="menu"` 上下/Home/End 键盘漫游）。
  - `@trada/ui/toast`：`ToastProvider` / `createToastDispatcher`（manifest 中全部 `runtimeEnabled` 应用唯一的瞬时通知队列、视口、层级、动效和生命周期实现；调用边界见下「瞬时通知与持久状态」）。
  - `@trada/ui/authScreens`：`PassAuthRedirectScreen` / `AccessDeniedScreen`。
  - `@trada/ui/choiceSelect`、`@trada/ui/motion`、`@trada/ui/appSwitch`：既有共享实现。
  - 基础 CSS：`@trada/ui/styles.css`（聚合 `styles/foundation.css` 兼容聚合入口：typography → tokens → base → authentication → inputs、`styles/components.css` 面板/表单/弹窗/文字动作、`styles/shell.css` 侧栏/导航/软件切换/移动菜单/模拟提示）。各应用入口先引入 `@trada/ui/motion.css`，再 `@import '@trada/ui/styles.css'`，最后叠加本应用样式。
- **保留各应用本地（业务相关）**：Stoka 的 `TableSystem`/`DataTable`、覆盖率组件、`ImportFlow`、状态色与表格/工作台 CSS、业务页面；FormDesk 的 `DraftWorkbench`、`DocumentPreview`、签章系统、制单/设置业务 CSS。各应用的侧栏折叠修饰类与导航分组结构因导航模型不同而各自保留（Stoka 按业务域 `nav-group`，FormDesk 主导航+账号导航 `nav-separator`），但软件切换菜单、品牌折叠、底部用户区、移动菜单、模拟提示这些一致的壳层 chrome 走共享组件。

页面层不在自己代码里手写 `primary-button`、`form-grid`、`row-actions` 等控件 class，统一用上述共享组件。全库 `ui-unification-guards.test.mjs` 按 manifest 动态扫描全部运行应用及共享 UI，并锁定不使用原生 `select`、native select 兼容组件或 native checkbox；Stoka 的 `ControlSystemUsage`、`ChoiceSelectUsage` 继续覆盖应用内采用。Stoka 通过 `frontend/apps/stoka/src/components/Primitives.ts` 统一 re-export 共享基元；其余应用直接从 `@trada/ui/*` 取用。

### 共享模块与产品动作边界

- 公开入口、导出成员、内部模块层级和真实消费者登记于 [`catalog.json`](../../trada/design-system/catalog.json)。新增/调整模块时同步目录；AST 门禁校验实际依赖，目录文字不代替运行证据。
- 飞书身份设置由 `frontend/integrations/feishuIdentity` 在 App 根部装配，通过 `SidebarUserMenu.productActions` 和 `AppShell.mobile.productActions` 注入。共享 UI 不调用业务 API，不持有连接能力、绑定状态机或业务权限；预览屏蔽和异步请求生命周期由产品集成负责。
- 清单搜索需要显式清除操作时启用 `SearchField clearable`。清除只发出空查询并将焦点归还输入，筛选语义、分区状态与 URL 由 App 持有；不能用该操作提交表单或清除其他分区的查询。

- 异步写入使用共享 `Button loading` 表达进度，提交函数仍检查保存状态；失败保留草稿，未知结果不得当作成功。弹窗底部保存按钮在表单外时，通过 `form` 和唯一表单 `id` 关联，使用 `type="submit"` 与单一 `onSubmit` 路径，保证多输入表单 Enter 可用。
- 字段错误与说明使用 `Field` / `TextAreaField` / `SelectField` 的 `error` / `description`，上传错误使用 `FileInput error`。共享层负责真实焦点目标的 ARIA 关联；校验规则、时机、首错定位和业务请求归 App。
- 普通清单工具条可使用 `@trada/ui/table` 的 `TableToolbar`，由 App 传入已授权结果数量及一次性 reset 回调；支持单轨 `activeFilters` 已选筛选胶囊（超宽自动收拢为 `+N` 浮层，严禁换行或新增第二排筛选栏）与 `batchSelection` 同轨覆盖式批量操作栏（`Esc` 取消选择，零高度跳动）；列头筛选与排序分别使用 `TableColumnFilter` / `TableFilterHeader`、`TableFilterOptions`、`TableFilterDateRange`、`TableFilterNumber`、`TableFilterText`、`TableSortHeader`（`asc -> desc -> none` 三态排序），单行省略按需提示使用 `TruncatedCell`，矩阵键盘协议使用 `resolveGridKeyAction` 与 `.trada-cell-wash`；不能让共享组件接管 URL、查询、排序、分页或业务范围。
- 原件上的可激活关联使用 `@trada/ui/evidence` 的 `EvidenceMarker`（支持 `tone: 'neutral' | 'match' | 'warning' | 'conflict'` 语义分级与非色彩角标图标）、`FieldProvenance`（真实来源标签与原文片段/定位/恢复原值浮层，严禁编造百分比置信度）、`DocumentViewportToolbar`（32px 单轨页码、缩放、适应宽度与异常项快跳）与 `useEvidenceSync`（仅滚动预览内部容器，禁用整页 `scrollIntoView`）。坐标、页码、可信度、唯一匹配和保存语义归 App。跳转只改变定位或焦点，不得暗中写入业务值。
- 以上组件的示例、边界与动效规则见[使用说明](../../docs/ui/component-feedback-and-evidence.md)。`ThemeProvider scheme` 是受控明暗接口；本人偏好仍只保存四个品牌预设，开放正式暗色入口前须完成业务页验收，不能由基础 token 已存在推导出产品暗色认证。
- 历史选择器重绘的未迁移范围由 `test/fixtures/shared-choice-legacy-overrides.json` 精确冻结到文件、选择器、媒体条件、属性和值，并注明 owner 和退出条件。它是待消除债务，不构成新的样式许可；新增、扩大或失效登记均由所有权门禁拒绝。

### 日期与月份选择

- 日期使用 `Field type="date"` / `DateInput`；按月范围使用 `Field type="month"` / `MonthInput`。共享字段负责将两种类型转为项目日历，不得透传系统原生日期或月份选择器。月份始终保存 `YYYY-MM`，不得为了复用按日日历添加虚构的日期。
- `MonthInput` 的两个长期消费者是 Richer 的经营贡献/核实利润与 Stoka 的计划分析。共享不变量仅为年月选择、键盘跨年移动、禁用/只读、浮层与焦点恢复；财务周期、计划区间、权限及 API 均由应用维护。删除任一应用不影响另一方或共享控件；独立 DOM 回归覆盖这一边界。Owner 为 `@trada/ui`。
- 文案分类：月份值与年标题是当前事实；上一年、下一年与月份选项是直接操作；不增加常驻教学。

### 例外治理

例外必须同时满足：显式 API/prop、明确 owner、可验证的理由和退出条件。禁止用本地同名组件、复制 CSS 或宽泛 allowlist 制造隐性分叉。新增例外只登记在本表；历史策略文档不再作为例外来源。

| 范围 | 当前例外 | Owner | 理由 | 退出条件 |
|---|---|---|---|---|
| PassAuth forced-password 全屏状态页 | `Page showTitle` + `eyebrow` | Platform | 页面脱离侧栏，必须明确当前强制改密状态 | 该状态进入带可识别导航标题的统一壳层 |
| PassAuth unavailable 全屏状态页 | `Page showTitle` | Platform | 页面脱离侧栏，必须明确加载失败状态 | 该状态进入带可识别导航标题的统一壳层 |
| Seal PDF 工作区 | 保留业务专用预览 surface，不迁移为通用 `Modal` | Seal | 需要专用画布、缩放与拖拽，不是通用确认/编辑弹窗 | 出现至少两个长期消费者且共同画布不变量稳定后重新评估 |
| FormDesk 横版 A4 与双纸张缩放 | `frontend/apps/formdesk/src/components/documentPreviewModel.ts` 的 `FORMAL_SHEET_WIDTH_PX` / `FORMAL_SHEET_HEIGHT_PX`；`src/App.workspace-paper.css` 的 `.paper-sheet`、`.dual-sheet-stage`、`.document-frame__stage` / `__scale`，窄屏规则在 `src/App.mobile-folio.css` | FormDesk | 正式纸张保持1080px设计宽度与297:210横版比例；提货委托书一张、送货单按车辆分页，屏幕缩放不能改变文档内容与分页语义 | 至少两个长期文档消费者证明相同几何不变量，并通过宽窄屏、分页及真实导出回归后，再评估独立的纸张能力；此条不允许改动业务分页/导出实现 |
| FormDesk 纸内快速编辑 | `frontend/apps/formdesk/src/components/DocumentPreview.tsx` 的 `EditablePreviewValue`；`src/App.pickup-preview.css` 的 `.paper-field-input`、`.paper-field-input--multiline`、`.paper-field-select` / `.paper-field-select-control`，窄屏尺寸在 `src/App.mobile-folio.css` | FormDesk | 编辑器必须落在固定纸张单元格中；选择与日期继续复用共享控件，文本/多行覆盖层保留纸内尺寸。只读状态不得呈现可写假象，业务字段和提交仍归App | 共享控件的显式尺寸能力能在至少两个长期纸张消费者保持同样版式、输入格式、键盘与只读行为后移除专用尺寸；不豁免权限、错误或焦点恢复 |
| FormDesk 放大预览 surface | `frontend/apps/formdesk/src/components/DocumentPreview.tsx` 的 `ExpandedSheetDialog` 与 `frontend/apps/formdesk/src/components/DocumentPreviewDialog.tsx`；`src/App.pickup-preview.css` 的 `.document-preview-modal__dialog`、`__body`、`__sheet-shell`，宽屏/全屏规则在 `src/App.workspace-paper.css`，窄屏规则在 `src/App.mobile-folio.css` | FormDesk | 现有放大审阅需要容纳自然纸张宽度、内部滚动及窄屏表面；只豁免通用Modal组件形态，仍使用共享焦点生命周期、按钮、动效与状态 | 共享Modal的已有显式扩展能覆盖固定纸张表面且至少两个长期消费者完成宽窄屏/焦点/滚动回归后迁移；禁止扩大到其他FormDesk弹窗或修改共享API绕过本批边界 |

例外只豁免表中写明的 seam，不豁免可访问性、权限后端校验、z-index、滚动条、状态反馈或响应式要求。

### 瞬时通知与持久状态（硬规则）

瞬时通知只有一个 source of truth：`@trada/ui/toast`。PassAuth、FormDesk、Stoka、Seal、Expenses、Richer、Calculator 的 React 入口各挂载一个 `ToastProvider`，应用内只保留一个由 `createToastDispatcher` 创建的事件 adapter；队列、固定顶部居中的浮动视口、z-index、动效、可访问性、自动关闭和 loading 生命周期都由共享 module 负责。通知保留阴影与进入动效，适配窄屏和顶部安全区域，不拦截下方控件的指针操作。应用不得自建 toast state/timer/viewport/CSS，不得使用 `alert()`、`window.alert()` 或浏览器/操作系统 `Notification` 代替站内反馈。

调用判断：

- 用户触发的短操作已结束，需要跨当前控件确认结果：使用 Toast，并显式传 `info` / `success` / `error`。
- 短操作正在后台执行且需要跨弹窗或页面持续可见：先发 `loading` Toast；它默认不自动关闭，必须用同一 id `update` 成 `success` / `error`，或明确 `dismiss`。
- 页面首次加载、路由懒加载、表格/面板持续加载：使用 `LoadingState` 或控件 busy 状态，不发 Toast。
- 空数据、权限拒绝、需要用户重试或会阻止后续操作的错误：使用 `EmptyState` / `PermissionGate` / `ErrorState`，保留在发生位置。
- 字段校验、审批条件缺失、上传预检：显示在字段、表单或业务流程内，不发会自动消失的 Toast。
- 带下载、确认、修复等下一步动作的成功/失败结果：使用 `Modal` 或带 action 的状态组件；不能把 CTA 塞进 Toast。
- 飞书审批进展、收件箱消息等可回看的业务事实属于持久业务记录；可以额外提示一次 Toast，但 Toast 不能代替记录本身。

入口与调用示例：

```tsx
const EXPENSES_TOAST_EVENT = 'expenses:toast'
const notify = createToastDispatcher(EXPENSES_TOAST_EVENT)

<ToastProvider eventName={EXPENSES_TOAST_EVENT}>
  <App />
</ToastProvider>

const toastId = notify('正在提交飞书审批…', 'loading', { durationMs: null })
try {
  await submit()
  if (toastId) notify.update(toastId, '飞书审批已提交。', 'success')
} catch (error) {
  if (toastId) notify.update(toastId, errorMessage(error), 'error')
}
```

事件名、业务文案、错误翻译和何时触发由应用 adapter / 调用方负责；共享 module 不读取业务数据，也不根据业务对象决定文案。新增调用必须显式选择 tone，不得新增各应用自己的“按文案猜类型”规则。`loading` 分支必须在成功、失败、取消和提前返回路径上终结，防止永久悬挂。

### 整页启动与阻断状态（硬规则）

应用首次启动时的会话检查、模块授权核验、bootstrap 请求，以及这些请求失败或拒绝访问后的状态，会在 AppShell 建立前独占视口。共享 `LoadingState` / `ErrorState` 只提供状态内容和可访问性语义，不负责整页几何；调用方不得把它们作为根级裸节点直接返回。

- **整页状态必须占满并居中**：根级启动、授权、失败和重试状态必须使用 `@trada/ui/states` 的 `FullscreenState`；共享认证页面使用同一 `.trada-fullscreen-state` 契约。壳层至少占满当前动态视口，在可用区域内同时水平、垂直居中；状态内容按“指示器 / 标题 / 说明 / 动作”纵向成组，并设置窄屏安全边距和可读最大宽度。禁止依赖浏览器默认块布局贴在左上角，也禁止只给文字或按钮单独居中。
- **根级状态禁止裸返回**：manifest 中全部 `runtimeEnabled` 应用的根组件不得直接 `return <LoadingState ... />`、`return <ErrorState ... />`、返回裸文本，或用无布局的 fragment 承载启动/授权状态。`PassAuthRedirectScreen`、`AccessDeniedScreen` 等认证状态同样必须满足整页壳层的居中与视口约束。
- **启动反馈必须可感知地运动**：首次加载不能只显示一行静态文字；必须使用共享 loading 视觉提示及其轻量循环动效。整页状态首次进入、`loading -> error/access denied` 和 `loading -> AppShell` 的可见内容替换必须使用共享 motion token，在 160–240ms 内完成淡入或小幅上浮过渡，不能无过渡地瞬间出现。失败与无权限状态本身不做循环动画。
- **局部刷新不得伪装成整页启动**：AppShell 已建立后的页面、表格或面板刷新保留现有壳层和空间，在发生位置使用 `LoadingState` / `ErrorState`、骨架或 busy 状态；不得再次使用 `100vh` 整页壳层遮掉导航，也不得因请求切换让内容先跳到左上角。
- **减少动态偏好仍保持几何正确**：`prefers-reduced-motion: reduce` 可以关闭位移、循环和长过渡，但不得取消居中、状态层级、进度文案、错误动作或焦点可达性。减少动态模式下允许静态指示器，不视为“无反馈”。
- **验收必须覆盖状态链**：每个应用至少验证一次冷启动 loading、成功进入、非 401/403 加载失败与重试；有模块授权的应用还要验证 redirect/access denied。桌面与 375px 窄屏都要确认整组内容在可用视口水平/垂直居中、状态切换无左上角闪现，自动化测试应锁定根级壳层和共享 motion 接入。

### 会话过期、退出与跨标签页同步（硬规则）

- PassAuth、FormDesk、Stoka、Seal、Expenses、Richer、Calculator、Folio、Buttercheck、Label 十个 `runtimeEnabled` App 必须同时接入 `@trada/ui/sessionGuard` 的 `useIdleSessionGuard`（允许应用薄封装）和 `@trada/ui/authScreens` 的 `SessionExpiredDialog`。不可用或已过期的会话必须进入最高层、不可关闭的硬门禁；旧页面不得继续接受点击、键盘或 portal 浮层交互。
- 每个 App 的认证 API adapter 都必须把任一已认证业务请求的 401（包括文件下载）转换为本 App 的 session-expired 事件。共享 guard 收到事件后调用统一的 `notifySessionRevoked()`，在当前标签页立即锁定，并通过只含时间戳/随机 nonce 的 `trada:session-revoked-at` 信号通知同源其它标签页；该信号不得包含账号、token、权限或业务数据。
- 用户主动退出必须先等待 `POST /trada/passauth/api/auth/logout` 成功。存在模块本地会话的 App 还要按各自既有顺序完成本地撤销；任一步失败都保留当前工作区、显示真实错误并提供重试。全部必要撤销成功后才能调用 `notifySessionRevoked()` 并跳转登录页；禁止用 `window.location.assign(TRADA_LOGIN_PATH)` 代替退出请求。
- 客户端连续 1 小时没有真实用户操作时进入本标签页硬门禁。keepalive 只允许在页面可见且自上次刷新后发生过真实用户操作时执行；禁止无条件轮询 `/auth/me`，否则会把无人操作的服务端 idle session 永久续期。401 和成功退出需要跨标签页同步，单个标签页的纯客户端 idle 判定不广播为服务端已撤销。
- `/trada/` 静态应用切换器必须在初次加载、页面重新可见和窗口重新聚焦时复核 `/trada/passauth/api/auth/me`，监听同一跨标签页撤销信号，并在每次 launcher 点击前再次复核。复核失败或网络状态不明时隐藏 launcher、给出登录入口或直接进入登录页，绝不能让陈旧卡片继续导航到业务 App。
- 防回归覆盖必须来自 `trada/foundation/shared/src/app-manifest.json` 的 `runtimeEnabled` 清单：`trada/design-system/test/app-entrypoints.test.mjs` 检查每个 App 的硬门禁、guard、真实退出和共享通知接入；`frontend/apps/platform/static/index.test.mjs` 锁定根切换器的点击前复核、focus/visibility 复核、idle 与跨标签页行为。新增 App 未满足这些契约不得启用运行时。

### 页头单一来源与显示规则（硬规则）

页头标题/描述（左上角标题 + 描述）**只有一个 source of truth：`@trada/ui/surfaces` 的 `Page`**。manifest 中全部运行应用一律消费它，禁止在应用内手写 `className="workspace-header"` + `<h1>` 的页头，也禁止用本地组件覆盖（shadow）共享 `Page`。

- 默认显示规则：内部运营工具紧凑优先，**页面没有可见 H1**；`Page` 的 `title` 渲染为 `sr-only`（保留可访问性），不展示描述。左侧侧栏已经标识当前页面，可见页头标题会重复。
- 业务例外必须显式声明：只有侧栏没有命名的下钻页/详情页，才允许用 `showTitle` 展示可见标题；该例外必须在 本文「例外治理」表登记，不得各写各的 JSX。
- `description` 只能跟随 `showTitle` 使用；不允许传入无可见标题的描述。默认紧凑页不展示描述，也不保留隐藏描述。
- 为什么有这条规则：历史上「Stoka 移除页头标题/描述」的改动落在 Stoka 私有的 `Page` 覆盖里，而 FormDesk/Seal/PassAuth 各自硬编码页头，结构上无法同步，导致只有 Stoka 生效（根因见 STOKA_HEADER_DESCRIPTION_RCA.md）。
- 防回归：跨应用页头一致性测试 + 护栏测试（禁止 `frontend/apps/*/src` 新增内联页头 class）。涉及页头/AppShell/侧栏/Modal/状态/权限的统一 UI 改动，必须检查 manifest 中全部运行应用。

### 内容 spacing、卡片标题与分组标题（硬规则）

- **禁嵌套框与多余分割线（全站默认）**：全部 10 个运行中应用默认禁止「框套框」（不得在 `Panel` 或描边卡片内再套带边框的卡片/盒子）。面板内部的子分区优先用间距、排版权重与浅底色（`--color-surface-subtle` / `--color-surface-alt`）建立层级，不靠层层描边和多余 `<hr>` / 水平分割线堆砌边界；仅在相邻同级区块确有视觉混淆风险时（如表格行分隔、Modal 底部操作栏、独立底部危险管理区）保留单条细线（`--color-divider`）。
- 供应产品等多选列表使用内容自适应的紧凑行或选项，不给每个简单选项设置大面积卡片、固定大高度或多余描述；保留清晰选中态、焦点和可点击区域。
- 面板内的保存/取消操作区与最后一组字段或选项至少间隔 `16px`，操作按钮之间至少 `8px`；同类表单保持一致，不能以压缩操作间距换取页面密度。业务内容自身维护分组容器间距，不覆盖共享 `Panel` / `Page` 样式。
- **通用 Modal 表单间距（硬规则）**：编辑/确认 `Modal` 的字段区垂直节奏使用 `.modal-panel` 上的 `--modal-body-gap`（`16px`）。`Modal` 内所有 `Stack`（含嵌套、`stack--compact` 与 `onSubmit` 包装层下的子 stack）必须使用 `--modal-body-gap`，不得继续继承页面级 `--panel-gap`（12px）或 compact 8px；资料维护表单禁止再传 `Stack compact`。`Modal` 内 `FormGrid` 必须 `align-items: start`，行列间距均为 `--modal-body-gap`；禁止为对齐输入框底边而把只读 `DisplayField`、字段 hint 或说明行压进相邻列。只读元数据（如产品编号 + hint）必须独占一行或独立 stack 项，不得与可编辑字段同列底对齐。`ModalActions` 与最后一组字段/说明之间至少 `--modal-body-gap`，并可用顶部分隔线与字段区区分；按钮组内至少 `8px`。工作区可以紧凑（如 Folio 工具条、表格），但不得把页面/表格密度规则套用到 Modal 表单；Folio 新建/编辑弹窗与同类 WorkflowModal 遵循本节。护栏检查 `.modal-panel .stack`、`.modal-panel .form-grid`、`.modal-panel > .modal-actions`。
- 页面纵向节奏是强制布局契约，不再依赖调用方记得添加 `Stack`：`Page` 强制包裹内容流为 `.workspace-content`，并使用 `--page-content-gap`（默认继承 `--panel-gap`）统一所有直属状态、面板、分栏和分组之间的间距。应用不得用直属兄弟 margin 模拟页面段落间距，也不得移除这一内容流；`Stack` 只用于页面内部需要继续成组的嵌套内容。
- 内容区 padding/rhythm 只从 foundation token 到共享组件：`.workspace` 使用 `--page-padding-*`，`.workspace-content` 使用 `--page-content-gap`，`.panel` 使用 `--panel-padding` / `--radius`，嵌套 `.stack` 使用 `--panel-gap`。应用不得 shadow `.workspace`、`.workspace-content`、`.workspace-header`、`.panel`、`.panel-heading`、`.stack`、`.main-content`、`.main-area`。
- 单个数据卡片/面板的标题必须在卡片内部，通过共享 `Panel` 的 `title` 渲染到 `.panel-heading`。一个独立数据面板应该有内部标题；不得同时出现卡片外标题和卡片内标题。
- `Section` 是唯一允许的“卡片外标题”模式，只用于给 >=2 个相关 `Panel` 组成的组命名。侧栏标识页面；`Section` 标识页面内部的子分组，两者语义不同。`Section` 标题为可见 `h2`，页面级 `h1` 仍由 `Page` 保持 `sr-only`。
- 被兄弟列或等高面板撑高的 grid/flex 容器，多余高度只能分给可编辑主体（textarea、预览、表格 viewport）。标题、标签、计数不得落在 `align-content: stretch` 的 auto 行里被垂直居中，从而在卡片顶部留下空洞。应使用 `align-content: start`，或把可增长轨道写成 `auto minmax(0, 1fr)`，并给收缩链补 `min-height: 0`；多卡片列表超出时在列表上滚动，不要把空白插进卡片内部。

### 数据表格窄屏与溢出（硬规则）

- 交互数据表格必须放入共享 `.table-viewport` 容器。页面宽度或高度缩小时，第一响应是保持列宽、表头、行高和操作区的可读版式，让超出部分进入横向/纵向滚动区；禁止优先压缩列宽、强制断词，或在窄屏把同一张表改造成结构不同的卡片列表。
- `.table-viewport` 的滚动、最大高度、滚动条占位和表格固有宽度由 `@trada/ui/styles/components.css` 统一维护。业务表可以通过 `--trada-table-viewport-max-height` 调整纵向上限，也可以给具体列设置合理的最小宽度，但不得关闭双向溢出。
- 表格的标题、表头、数据行、底色和分隔线必须始终位于所属 `Panel` / 连续可见表面内；长数据只能在表格 viewport 内滚动，禁止让行内容溢出到页面背景上。使用 `ScrollArea` 承载表格时，必须把共享 `.table-viewport` 放在 `viewportClassName`，并在外壳通过继承的 `--trada-table-viewport-max-height` 调整上限；禁止只给 `ScrollArea` 外壳设置 `max-height`，因为没有确定 `height` 时内部 `height: 100%` 不形成滚动约束，会造成内容越出表面。
- `.table-viewport` 内直接承载的交互表格默认冻结整个 `thead`，纵向滚动时表头保持在视口顶部；多行表头作为一个整体冻结，业务应用不得重复实现普通表格的粘性表头。文档预览表格继续作为明确例外。
- Stoka 的 `DataTable`/`MatrixTable`、Platform 账号类表格、FormDesk 资料表、Seal 归档/映射表、Expenses 的审计/规则参考表都必须消费该容器；新增交互表格同样适用。
- 已实现更复杂多行冻结逻辑的矩阵表可显式使用 `trada-table-own-sticky-header`，避免与默认整组表头冻结叠加；该例外仍必须保证自己的表头冻结且背景不透明。
- FormDesk 提货单/送货单等纸张或 PDF 预览内的表格属于文档排版，不属于交互数据表格：它们保持纸张画布的固定几何，由外层文档预览视口负责缩放和滚动。

### 定制滚动条（硬规则）

- 需要自动隐藏、拖动滑块或双向位置提示的主要交互滚动面统一使用 `@trada/ui/scrollArea` 的 `ScrollArea`。内容继续使用浏览器可靠的滚动机制，但可见轨道、滑块、角落、拖动与键盘交互全部由 Trada 控件绘制；业务应用不得自行复制滚动条 JSX、监听器或计时器。Seal PDF 页面画布是首个强制接入面。
- `ScrollArea` 在滚动、指针移动、键盘聚焦或拖动时显示控件；停止交互 800ms 后自动淡出。拖动滑块、点击轨道、方向键、Page Up/Down、Home/End 均须可用；`prefers-reduced-motion` 下取消可感知的淡入淡出。
- 控件内部隐藏原生滚动条的规则只允许位于共享 `styles/base.css`（由 `foundation.css` 兼容加载），可见控件样式只允许位于共享 `components.css`。滚动条尺寸、轨道、滑块、悬停态和角落颜色继续只由 `--trada-scrollbar-*` token 维护。manifest 中全部运行 App 不得声明 `scrollbar-width`、`scrollbar-color` 或 `::-webkit-scrollbar`，不得局部隐藏、变细、换色或另造滚动条。
- 壳层主区、侧栏、移动导航、通用 Modal、浮层、业务 Tab、表格和长列表统一由 `ScrollArea` 承载。绕过 AppShell 的嵌入页也必须提供受视口约束的共享主滚动区，长表不能回落到 document 原生滚动。原生多行编辑器使用 `TextAreaField`；需要保留原生事件、ref 或纸内尺寸的调用使用 `TextAreaControl`。其 viewport 就是 textarea 本体，保留选区、输入法、键盘滚动及原有 resize 约束；滑块不额外占用 Tab 停靠点。
- 普通 viewport 不创建 inline-size 尺寸隔离，避免紧凑控件或纸张预览的固有宽度被压缩；交互表格的尺寸容器由 `.table-viewport` 显式提供。
- 下拉选择器在超过 8 个选项时提供共享搜索，搜索只过滤显示、不改变选中值和业务排序；方向键及 Home/End 移动后，焦点项必须在可见滚动范围内。
- foundation 的历史原生滚动条兼容样式不作为运行 App 新滚动面的实现方式；不得为了自动隐藏而使用透明滑块、零宽滚动条或页面本地 JavaScript。迁移必须逐个验证布局、粘性表头、滚动定位、缩放和 Modal 层级，不能只替换 CSS，也不能把尚未迁移的界面记为验收通过。
- 业务组件继续按自身布局需要声明 `overflow-x`、`overflow-y`、`overflow: auto/scroll`、最大高度、overscroll 和 `scrollbar-gutter`；这些只决定滚动行为，不取得滚动条视觉所有权。任何新增或迁移滚动面都必须通过 `scrollbar-theme.test.mjs` 与 `scroll-area.test.mjs`。

### z-index 叠放阶梯（硬规则）

叠放层级 token 唯一定义在 `@trada/ui/styles/tokens.css`，任何应用不得另立硬编码：

```css
:root {
  --trada-z-table-header: 5;          /* 滚动表格的冻结表头 */
  --trada-z-mobile-header: 120;       /* 移动端固定页头 */
  --trada-z-modal: 1000;              /* 普通 Modal/Drawer 遮罩与面板 */
  --trada-z-popover: 2147483000;      /* ChoiceSelect / 表格筛选等 portal 浮层 */
  --trada-z-session-gate: 2147483600; /* 不可关闭的会话过期硬门禁 */
}
```

阶梯：**`table-header(5) < mobile-header(120) < modal(1000) < popover(2147483000) < session-gate(2147483600)`**。

- Modal 必须盖住移动端固定页头，所以 modal > 120。
- Modal 内部打开的 dropdown/popover（ChoiceSelect、表格筛选）必须盖住 modal，所以 modal < popover。
- 会话过期是阻止全部业务交互的不可关闭硬门禁；即使过期前已有 portal popover 打开，也必须由 `.session-expired-backdrop` 使用 `--trada-z-session-gate` 覆盖。
- `.modal-backdrop` 必须使用 `var(--trada-z-modal)`，禁止写死数值。
- 护栏：`trada/design-system/test/ui-unification-guards.test.mjs` 锁定完整阶梯，并保持普通 modal < popover 的既有交互规则（CX10）。

### 业务专用预览弹窗（硬规则）

Seal PDF 工作区、FormDesk 文档预览等业务专用面板可以不迁移到通用 `Modal`，但“业务专用”只豁免组件形态，不豁免弹窗的完整视觉边界和可访问性交互：

- 桌面端弹窗必须在遮罩可用区域内水平、垂直居中；内容超出可用高度时，在弹窗内部滚动，不能由预览内容把整个弹窗顶出居中位置。
- 桌面端预览弹窗的横向尺寸应随实际预览内容收紧，只保留必要内边距，并设置视口最大宽度；禁止在内容明显更窄时仍默认按大比例视口宽度撑开，形成无用途的左右空白。
- 标题栏、操作控件和预览主体必须包含在同一个可见弹窗表面内，共用连续的边框、圆角、背景和阴影。禁止把标题栏做成独立悬浮横条，同时让预览主体在透明外壳中呈现为“弹窗外页面”。
- 承载长预览的 grid/flex 容器必须显式允许主体收缩（例如 `minmax(0, 1fr)` 与 `min-height: 0`），并把 `overflow: auto` 放在预览主体，而不是依赖外层页面滚动。
- 小屏可切换为全屏预览；全屏模式仍需保持标题栏和主体属于同一连续表面，并保留初始聚焦、Tab 约束、Escape（允许关闭时）和关闭后焦点恢复。

### 控件与导入流程

- XLSX 导入：`useXlsxImport`（文件、自动预检、确认同步的状态和请求）+ `ImportForm`（文件选择、文件名摘要、预检统计、错误行、动作行的标准布局）。库存、计划分摊模板、船期安排、客户订单的导入弹窗都必须走这一套，流程固定为「下载模板 -> 选择或拖入文件后自动预检 -> 确认同步」，确认动作必须有确认门槛。预检按钮只作为失败后的重试，不能作为成功路径的必经步骤。（当前实现在 `frontend/apps/stoka/` 和 `backend/apps/stoka/`，是 Stoka 业务流程，未上移到 `@trada/ui`。）
- 组件样例统一维护在 `frontend/apps/stoka/src/pages/workbench/ComponentDemoPage.tsx`，新增共享控件时同步补充样例。

### 浮动入口与浮层（硬规则）

全部运行中应用使用 `@trada/ui/floating`，不得在页面中复制浮层定位、边缘避让、开闭监听或动画外壳。

| 场景 | 唯一入口 | 行为 |
| --- | --- | --- |
| 应用/工作区常用动作 | `FloatingToolbar` + `FloatingAction` | 在内容顶部集中为一组紧凑工具，相对所属滚动视口吸顶；壳层已把移动页头排除在主视口之外时，不重复计算页头偏移；不为每个功能分别设置屏幕固定坐标，不在 hover 时突然扩宽按钮 |
| 短说明 | `HelpTip` / `Panel.titleHint` | 共用 `FloatingPopover` 的 tooltip 模式；文字不包含交互动作；hover、focus、触屏都可查看 |
| 带操作的摘要、筛选、选择器 | `FloatingPopover` | 锚定触发按钮，内容变化/滚动/缩放时重新测量，不够空间翻向，超高内容内部滚动 |
| 行操作/右键菜单 | `FloatingPopover` 的 menu 模式 | 支持按钮锚点或指针坐标；方向键/Home/End跳过禁用选项，Escape关闭并回焦；菜单权限及确认由业务应用控制 |
| 复杂编辑 | `Modal` | 使用共享焦点约束与遮罩；FormDesk签章编辑属于此类，正式PDF业务预览保留既有专用实现 |

- **统一外壳**：工具区与浮层使用共享8px圆角、边框、背景和阴影；按钮桌面紧凑、触屏点击区域至少44px。业务 CSS 只定义内容布局，不再为浮层外壳声明 fixed/absolute 坐标、层级、动画、背景或阴影。
- **完整开闭**：定位容器不参与 transform，内部表面沿锚点方向在160ms内淡入；关闭立即更新业务状态、移除可访问性/可交互性，再用120ms完成退出。调用方保持组件挂载并用 `open` 控制；快速重开取消旧退出计时。普通内容更新不重播整个面板入场动画；减少动态偏好下立即关闭。
- **焦点与嵌套**：普通鼠标打开不抢焦点；需要键盘进入的路径显式提供 `initialFocus`。共享层识别嵌套 portal，点击子层不误关父层，Escape只关闭最上层。关闭后的焦点回到触发点，打开后续编辑弹窗时不得抢回焦点；焦点移动使用 `preventScroll`。日期网格与选择器保留各自的选中项/键盘语义。
- **同组互斥**：同一工具区的交互浮层使用相同 `exclusiveGroup`；打开一个关闭另一个。互斥只用于同级面板，不关闭嵌套选择器。权限提示、Toast和会话过期门禁继续各走既有共享组件，不加入业务动作组；会话门禁仍在所有普通浮层之上。
- **共享准入**：工具区的长期 adapter 为FormDesk制单与Stoka计划工具；指针菜单的长期 adapter 为Expenses分类与Richer业务/合同操作。共享 invariant 是定位、外壳、开闭、键盘和焦点；业务数据、权限、API、确认与保存均留在应用。删除任一 adapter 不改变另一方或共享模块接口，禁止共享模块导入应用源码。
- **护栏与示例**：`trada/design-system/test/floating.test.mjs` 锁定开闭、定位和嵌套交互；`floating-governance.test.mjs` 锁定全应用采用和禁止复制外壳。Stoka组件示例与实际FormDesk制单工具供直接验收。

### 动效系统

Trada 的动效只用于说明层级、状态变化和用户操作反馈，不做装饰性循环动画。共享实现位于 `trada/design-system/src/motion.tsx` 和 `trada/design-system/src/motion.css`，各应用入口应先引入 `@trada/ui/motion.css`，再引入本应用样式。

动效 token：

```css
:root {
  --trada-motion-duration-micro: 120ms;
  --trada-motion-duration-fast: 160ms;
  --trada-motion-duration-panel: 220ms;
  --trada-motion-duration-tab: 240ms;
  --trada-motion-duration-page: 280ms;
  --trada-motion-duration-stage: 300ms;
  --trada-motion-duration-spring: 340ms;
  --trada-motion-ease-standard: cubic-bezier(0.22, 1, 0.36, 1);
  --trada-motion-ease-page: cubic-bezier(0.16, 1, 0.3, 1);
  --trada-motion-ease-enter: cubic-bezier(0.16, 1, 0.3, 1);
  --trada-motion-ease-exit: cubic-bezier(0.32, 0, 0.67, 0);
}
```

共享组件和类名：

- `ContentRefreshTransition`：页面、模块视图或有序记录切换时使用；主舞台默认执行从右向左的曲线微滑入场（支持 `direction` / `transitionIndex` 推导正反向），外层声明 `overflow-x: clip` 防止正向 `translateX` 引起底部横向滚动条闪烁且不创建中间滚动容器（保住 sticky 吸顶）；嵌套的同帧 `ContentRefreshTransition` 自动去重，保留滚动位置可按页面需要关闭。
- `MotionSurface`：弹窗、抽屉、浮层、tooltip、toast、提示条的进入动效包装。
- `MotionList`：toast 列表、短列表状态进入时使用，最多只做轻微错峰，不用于大表格行逐行动画。
- `.trada-motion-backdrop`：弹窗和遮罩层淡入。
- `.trada-route-loading`：侧栏切页、懒加载页面和数据口径切换的临时加载态；必须和 `ContentRefreshTransition` 一起使用，避免出现静态整屏过渡页。
- `.trada-motion-interactive`：需要统一 hover/focus 过渡的自定义控件可使用；按钮、输入框和表格控件优先沿用本应用已有类。

接入规则：

- 页面切换统一采用**方案 A 左右曲线动效**（曲线 `--trada-motion-ease-page: cubic-bezier(0.16, 1, 0.3, 1)`，零过冲）：
  - 左侧托盘切页：桌面端从右轻滑 `translateX(12px) -> 0`（`280ms`），窄屏 `translateX(8px) -> 0`（`220ms`）；
  - 顶部横向标签（`WorkspaceTabsPage`）：按标签左右顺序双向联动微滑（向右切 `+10px -> 0`，向左切 `-10px -> 0`，`240ms`，窄屏 `±8px / 200ms`），与标签左右切换顺序一致；
  - 跨子应用跳转（`@view-transition`）：桌面端为 `.app-shell > .sidebar` 固定 `view-transition-name: trada-sidebar` 稳住深色侧栏，仅主舞台旧页左退 `-8px`（`180ms`）、新页右入 `+14px -> 0`（`300ms`）；
  - 右侧抽屉（`Drawer` / `DrillDrawer`）：统一 `translateX(24px) -> 0`（`220ms`）加遮罩，与页面 `12px` 无遮罩微滑保持 2:1 幅度与层级区分。
- 固定定位与吸顶硬护栏：过渡容器常态严禁残留 `transform`、`filter` 或 `will-change: transform`，所有 DOM 位移关键帧一律使用 `animation-fill-mode: backwards` 并在结束后移除激活类（`#208` 护栏），严禁使用 `overflow-x: hidden` 破坏吸顶。
- 页面懒加载 fallback 使用 `trada-route-loading`，加载条只做 840ms 以内的轻量 pulse，不使用独立于页面切换之外的静态过渡屏。
- 弹窗、确认框和账号详情抽屉使用 220ms 以内的进入动画；遮罩淡入，主体从 12px 内上浮进入，关闭动作不阻塞业务状态更新。
- 下拉、筛选浮层、软件切换菜单和移动菜单使用 160ms 以内的 popover 动画；tooltip、说明气泡和帮助浮层使用 tooltip 动画，并按自身定位保留 transform anchor。
- Toast 和局部状态反馈使用 160ms 到 220ms；连续 toast 可以用 `MotionList` 做短错峰。
- 骨架屏只允许加载状态使用循环 shimmer；普通图标、卡片和空状态不使用无限动画。
- 所有动效必须受 `prefers-reduced-motion: reduce` 约束，关闭动画和长过渡，不能影响布局、可点击区域或焦点状态。
- 不用动画掩盖慢接口、失败状态或权限不可用状态；加载、空、错误和无权限仍需明确文案。
- 自定义紧凑工具条、图标按钮和可展开摘要必须复用上述 motion token：点击提供短暂按压反馈，刷新只对刷新指示器显示有限状态反馈，展开使用 panel/popover 级过渡。不要为普通图标或常驻卡片增加无限循环动画；`hover`/`focus` 的位移在减少动态模式下必须关闭，且 hover 不能是唯一的内容或操作入口。

### 手机触控手势与 PWA 独立壳层

移动端网页与 PWA 独立窗口体验统一收敛在 `@trada/ui` 共享底座与 `frontend/apps/platform/static/` 静态壳层，不在各子应用业务代码中重复实现：

- **底部弹层跟手下拉收起**：`Drawer`（`side="bottom"` 或 `mobilePlacement="bottom"`）、`Modal`（`mobilePresentation="sheet"`）与 `FloatingPopover`（`mobileSheet`）共用 `useBottomSheetDrag`。在顶部拖拽条与标题区下拉时 1:1 跟手位移并按距离渐淡遮罩；上拉提供橡皮筋阻力；达到距离或速度阈值后收起，未达阈值时按 `--trada-motion-ease-spring` 临界阻尼回弹；受 `closeOnBackdrop` 与 `prefers-reduced-motion: reduce` 约束。
- **下拉刷新与轻扫通知**：`installMobileRefresh` 采用橡皮筋阻尼位移曲线与蓄力旋转进度环，保留 `trada:before-page-refresh` 未保存草稿保护；顶部非加载态 Toast 支持向上轻扫关闭与临界阻尼回弹。
- **横向溢出渐隐提示**：`WorkspaceTabsPage` 与 `SegmentedControl` 在内容横向溢出时依据滚动边界自动呈现左右 `mask-image` 渐隐遮罩并随选中项自动滚入可视区。
- **克制触感反馈**：`Switch` 拨动、`CopyButton` 复制成功、`NumericControl` 步进器触碰上下限、下拉刷新蓄满以及底部弹层/Toast 手势收起，在支持 `navigator.vibrate` 且未启用减少动态偏好的设备上触发极轻微震动，在不支持设备（如 iOS Safari 与桌面端）静默降级。
- **移动端输入法、软键盘避让与原件触控缩放**：`Field`、`SearchField`、`NumericControl`、`DateInput`、`MonthInput` 与 `InlineEdit` 提供准确的 `inputMode`/`enterKeyHint`；窄屏及粗指针设备（含浮层内输入框与原位编辑）统一保持 ≥ `16px` 防止 iOS 自动放大；底栏、底部弹层、浮动提示条与顶部 Toast 联动 `--trada-viewport-top`/`--trada-viewport-bottom` 避让软键盘；`@trada/ui/evidence` 提供 `useDocumentTouchZoom` 支持原件预览双指缩放、放大态单指平移与双击切换缩放。
- **全站 PWA 入口与状态栏联动**：`/trada/` 总入口声明 `/trada/manifest.webmanifest`（使用 Trada 总标及各子应用专属图标 `shortcuts`），全部运行中子应用入口页各自声明独立 `./assets/manifest.json`、自适应全出血 `maskable` 图标（`./assets/install-192.png` / `install-512.png`）与 `/trada/install.js`（子应用仅注册 `/trada/service-worker.js`）；`ThemeProvider` 切换四套品牌色与深浅模式时实时同步 `<meta name="theme-color">`；`service-worker.js` 严格禁止缓存任何鉴权页面、API 响应或业务数据。

### 运营状态组件

Stoka 的覆盖率状态组件作为平台运营工具的参考组件：

- 覆盖率色板使用 `--coverage-covered-*`、`--coverage-warning-*`、`--coverage-risk-*`、`--coverage-critical-*`、`--coverage-missing-*` token。
- 覆盖率阈值：`>=100%` 为已覆盖，`80-99.9%` 为需关注，`50-79.9%` 为有风险，`0-49.9%` 为高风险，`0%` 为无覆盖。
- 覆盖型页面优先使用 `CoverageBadge`、`StatusCell`、`DrillDrawer`、`MiniTimeline` 这类可复用组件；主屏只显示摘要，明细走抽屉。
- 总览视角摘要区应优先给出可执行状态结论，例如“本周期无供货风险”或“有 N 个缺口组合需要处理”；涉及需求、缺口、预警、覆盖率的数字应可点击下钻到对应明细，而不是只显示总数。
- 全盘透视的矩阵视角应使用横向滚动的紧凑矩阵承载 `港口大仓 + SKU` 与周/日周期，客户只作为筛选和下钻明细归属；不做 Excel 截图式 1:1 复制。单元格顶部以辅助字号显示期初库存，并在右侧标识“期初”；期末余量使用更大字号、更高字重和更高背景对比度，正常、风险、高风险、断供及待确认状态均保持这一主次关系，明细抽屉沿用相同层级；下方固定带出订单量、计划尾段和期末余量，不在卡片内重复展示库存缺口；卡片颜色只展示四档：没问题、风险、高风险、断供，其中后端 `covered/none` 归并为没问题，`warning/risk` 归并为风险；顶部摘要卡点击使用 `DrillDrawer` 或弹窗解释对应组合，不只滚动到下方；单元格下钻使用 `DrillDrawer`，用紧凑表格展示对应订单、计划、库存和入仓明细，并保留跳转到补货队列和 SKU 时间线。
- 仓库产品池视角归入全盘透视工作台，应使用表格优先布局，但默认信息结构为三层：顶部风险摘要、`港口大仓 + 产品系列` 产品池风险表、`港口大仓 + SKU` 明细追溯表。产品池用于快速观察同系列库存和缺口，不得暗示同系列 SKU 自动互相覆盖；“备选覆盖 SKU”只显示客户正在供应的主要产品和客户管理页为该主要产品显式指定的同类备选产品。SKU 明细必须保留当前可用、窗口入仓、当前/未来缺口、供应客户、客户需求和建议动作。
- 客户管理类页面应把“新增客户”做成引导式表单，客户编码由系统自动生成，新增时至少输入客户名称并选择正在供应产品；已存在客户的供应产品用共享 `Checkbox` / `CheckboxField` 或紧凑选择网格批量维护。供应优先级配置必须从供应产品中分离出来，按“主要产品 -> 同系列备选产品”维护；第 1 顺位固定显示主要产品，后续备选产品顺序用拖动调整，不使用数字优先级输入。
- 内部会议/全屏展示不新增独立营销式投屏页；浏览器全屏下，总览视角四周期表格自身要保持 16px 以上正文、28px 以上关键数字和可读对比度。
- 数据加载、空数据、错误和危险确认必须有明确状态组件，不用静默空表代替失败。

### Stoka 已采用的紧凑工作区模式（范围说明）

Stoka 的“计划与订单”与全盘透视采用本规范的一个**应用内**模式：计划放大作为共享设置的全局工具条，悬停/聚焦摘要列出客户及其产品，明确引导打开计划放大设置；Modal 按客户展示具体计划，比例输入左右提供每次 10 个百分点的加减动作。重置与取消/保存动作分组布置，组内至少 8px 间距，窄屏整组换行而不挤压按钮；保存有明确共享范围、权限、进行中和失败反馈。已保存计划将月份/日期、产品规格、大仓、原始/剩余/放大新增吨数直接放入表格，隐藏内部 ID。列表默认浏览，显式开启后才能多选，退出清空选择；删除只在飞书源表完成，操作列只为现有编辑动作保留紧凑宽度。飞书状态横条、异常提示、原位设置弹窗和唯一全局同步入口遵循上述规则。

这是 Stoka 的当前业务适配，不改变 `@trada/ui` 的共享 API，也不宣称其它运行中 App 已完成同样的视觉验收。其他 App 只有在具有相同长期交互不变量并完成各自验证时才采用对应共享能力。

## 权限展示规则

**R1 PassAuth 访问管理（本地验收完成）**：保留“用户与权限”管理员入口及现有 PassAuth 与各业务 App 的存储、校验和审计边界。账号列表收敛为显示名、用户名、状态、账号类型、更新时间、操作六类列；选中后在详情的“基本信息 / App 开通 / 业务权限”三段完成配置。普通目标账号的 App 全选/清空只改草稿，提交时逐项沿用用户名确认；平台管理员的 App 访问显示为不可编辑的始终开通。FormDesk、Stoka、Seal、Richer 只有在 grant 已保存且 profile 可读取、关联同一 `authUserId` 后才能编辑其本地角色；Folio、Expenses、Calculator、Buttercheck、Label 无独立角色。`canOpen=false` 要展示原因，不能单凭它锁住管理员修正本地角色或状态；首次改密和账号停用仍独立阻止用户进入。新 grant 保存并回读后才进入角色配置，撤权前处理同 App 脏角色草稿，账号类型/状态与 grant/业务权限分阶段提交。跨 App 或单 App 多请求失败时停止后续写入，分别标示已保存并核对、结果待核对、未执行；提交结果未知不得自动读、补偿或重试，不能丢掉无关 App 草稿。`view=permissions&account=<id>&section=profile|modules|business` 恢复详情位置，切换账号/Tab/视图、关闭与离开均守护未保存修改。P4 验收包含普通操作者无管理入口、后端独立拒绝、Folio 开通与 Stoka 新开通后配角色两种任务。详细分阶段保存契约

共享账号类型、App 开通、业务角色、具体功能权限和数据范围是不同层次。PassAuth 的「用户与权限」统一提供管理入口；平台身份在 PassAuth 账号中心明确显示，业务 App 侧栏统一显示本 App 的中文有效角色（平台管理员显示「管理员」）。普通账号的 App 管理员角色只在该 App 内生效。自定义侧栏文字只能作为标明「备注」的辅助说明；与有效角色中文名、角色键或当前平台管理员身份完全重复的备注不显示（忽略首尾空白和英文大小写），有意义的自定义备注保留，不能替代真实角色或暗示授权。原始备注在账号中心保留，不改写数据。

账号详情总览显示**已保存角色**及进入状态；可编辑卡片在修改后显示「待保存」，当前勾选只作预览。「恢复角色默认」只重置该 App 的草稿；保存后只更新对应 App 的基线，回读失败不得丢弃草稿或提示保存成功。Richer 的角色固定范围与治理能力独立展示，不得暗示给业务员勾选全部功能后就能访问全局业务或管理员设置。侧栏角色名称应与各 App 返回的角色目录一致，不再另用「操盘负责人」等含义不同的替代称谓。

PassAuth 只作为统一入口展示和转发业务权限：

- FormDesk 客户权限由 FormDesk 返回和保存。
- Stoka 角色和权限明细由 Stoka 返回和保存。
- Stoka 默认管理客户由 Stoka 返回和保存；用户可在 Stoka 系统设置自助维护，PassAuth 可以通过 Stoka 内部 API 代管设置，但只作为 Stoka 页面默认筛选，不等同于客户范围限制。
- Seal 角色和页面权限由 Seal 返回和保存；PassAuth 只能通过 Seal 内部 API 转发变更，不保存 Seal 业务权限副本。
- Platform/auth 不保存模块业务权限，只保存共享账号、显示名、共享状态、平台管理员标记、模块访问授权和 session。

Stoka 权限展示结构应包含：

```ts
type StokaRolePermissionSet = {
  role: StokaRole
  label: string
  permissions: Array<{ label: string; access: string }>
}
```

PassAuth 中 Stoka 角色选择器下方必须显示“角色权限明细”。该区域由 Stoka 的实际默认权限 key 与权限目录生成，逐项显示资源与动作，例如“船期安排 / 查看”“船期安排 / 编辑”；不得另写与实际默认权限不一致的概括，也不得展示原始 JSON 或内部 mode 字段。

Stoka 用户客户范围属于 Stoka 本地业务权限。它可以显示在 Stoka 内部用户偏好或由 PassAuth 通过 Stoka 内部管理 API 展示摘要，但不得保存到 platform/auth。配置了客户范围的用户，客户计划、客户订单、仓库产品池、总览和补货队列都应过滤到可管理客户。默认管理客户属于用户偏好，只预填客户筛选，不扩大或缩小客户范围权限。

## 新软件接入规则

新建平行软件时，按以下顺序落地：

1. 在 `frontend/apps/<app-name>/` 和 `backend/apps/<app-name>/` 创建应用，保持自己的服务、数据、日志、备份和业务权限边界。
2. 共享身份只接收 `authUserId`，不要把业务权限写入 platform/auth。
3. 路由接入平台软件切换入口，新增 `<AppName> / <短动作>`。
4. 使用本文档唯一的松石绿 token、侧栏宽度、移动端顶部菜单、圆角和控件密度，并按「浏览器标签与应用标识」生成 favicon 与标签标题。
5. 首屏直接进入业务工作台，不做 landing page。
6. 导航按业务域分组，避免重复入口；设置统一进入系统设置。
7. 账号生命周期统一接入 PassAuth：创建账号、共享状态、密码修改或重置不在新软件内实现。
8. 新软件只保留本应用 profile 绑定和自助资料；业务权限如需统一管理，提供内部管理 API，由 PassAuth 调用并显示摘要，权限仍由本应用保存。
9. 提供加载、空状态、错误、无权限、保存成功和危险确认状态。
10. 在入口挂载共享 `ToastProvider` 并创建唯一 App adapter；瞬时反馈不得另建通知视口。
11. 写测试锁定 shell token、移动菜单、通知入口、权限边界和关键业务操作。
12. 接入前跑该应用测试；跨 platform/auth 或共享切换时跑相关根目录验证。完整工作流和验证矩阵见 [开发规范](../../docs/development.md)。

## 已知问题清单（现状，2026-09 全库审计）

以下问题来自 2026-09 一次全库 UI 审计，按 App 列出、标严重度和当前状态；不是历史策略文档，过时后应直接更新或删除对应行，不新开一份平行清单。

| App | 问题 | 严重度 | 状态 |
|---|---|---|---|
| 八应用 | 危险动作调用方漏声明语义、标准操作组混用两种尺寸；之前没有覆盖这些调用的自动门禁 | Medium | 2026-09-06 规整：复用现有控件，新增 manifest 驱动按钮护栏；不修改共享控件本体，不改变业务删除流程 |
| Richer | 集团/业务组删除混在顶部新建旁，历史 `richer-inline-actions` 无基础布局，草稿操作和经营贡献工具条混用尺寸，附件/关系移除缺危险样式 | Medium | 已修复——删除移至独立底部管理区，其余动作按场景使用 `PageActions` / `TableActions` 与显式危险样式 |
| FormDesk / Seal / Expenses / Calculator | 部分货物、车辆、合同原件、附件、费用行的删除/移除采用普通按钮或普通图标按钮 | Medium | 本轮逐项按现有危险控件规整；取消、清除筛选和重置裁剪保持中性 |
| Platform / Stoka | 密码重置缺危险样式、账号表局部将标准按钮压为 28px，组件示例的删除图标未示范危险语义 | Medium | 本轮统一危险样式并移除账号表局部尺寸覆盖；组件示例同步示范共享紧凑危险动作 |
| Stoka | 周度到港面板的 `Panel hint` 用业务文案讲了 Excel 模板的 Sheet/列/行结构（“Sheet 名是产品，B 列为到港仓库…”），暴露实现细节到主工作区 | High | 已修复——主工作区改为业务语言 `titleHint`，Sheet/列字母/ISO 口径只留在导入入口 |
| Stoka | 同一面板的搜索框、带标签下拉、清除按钮因共享 `.page-actions` 用 `align-items: center` 而参差不齐（用户截图问题） | Medium | 已修复——共享 `.page-actions` 改为 `align-items: flex-end`；该页工具条改为无上标签的 `ChoiceSelectControl`，并在 `.panel-tools` 内沿中线对齐 |
| Stoka | 列筛选、排序、合计行体验 | — | 已落地——库存表与周度到港表支持逐列筛选/排序，合计跟随筛选结果并固定在表底 |
| Stoka | 上传预检自动触发 | — | 由并行任务在 `useXlsxImport` 落地，本次文档中的导入流程规则由该任务同步更新 |
| FormDesk | 无权限页标题硬编码英文 `FormDesk access denied`，侧栏品牌副标题英文 `Document Desk`，与其它六个 App 的中文短动作规范不一致 | Low | 已修复——改为“暂无 FormDesk 访问权限”/“制单”，并同步更新 `App.test.tsx` |
| FormDesk | 合同同步、PDF 导出、签名等多处失败路径把 `error.message` 直接展示给用户 | High | 2026-09-06 已修复——后端未知异常统一安全 500，前端统一过滤技术详情并保留可操作的中文业务提示；客户端和路由均有回归 |
| Seal | 飞书导入失败卡片、多处 `setError(...message)` 直出后端异常原文 | High | 2026-09-06 已修复——后端未知异常安全响应，前端统一过滤技术详情；保留合法中文业务提示及上传校验 |
| Seal | 飞书配置页出现“控件 ID”“飞书用户 ID”等技术术语 | Medium | 留待后续——该页面是管理员配置页，是否简化需要产品判断，不属于本次可单方面改写的明显缺陷 |
| Expenses | 原审计将 `matched_item_type_keys`、`candidate.key` 判为技术标识泄露 | — | 2026-09-06 复核纠正——当前值是可读业务分类名，保留分类信息，不用序号替代业务名称 |
| Expenses | PDF 预览失败使用自定义 `role="alert"` 区块而非 `@trada/ui/states` `ErrorState` | Medium | 已修复——PDF 预览失败统一使用共享 ErrorState 与重试动作 |
| Richer | 业务负责人、对账明细关联、运费下拉在缺显示名/编号时回退展示裸 `authUserId` 或截断 UUID | High | 2026-09-06 已修复——使用业务名称、编号、日期和数量；同标签记录用受控记录号区分，完整 ID 保留在展开的审计详情 |
| Richer | 合同/业务行操作菜单共享归属 | — | 已复核——当前操作菜单使用共享 FloatingPopover，属于轻量操作浮层，不迁移为 Modal |
| Platform | 原审计称“页面/功能权限”编辑器逐行展示原始 `item.key` | — | 2026-09-06 复核纠正——当前 IdManager 已展示 `item.label`，无此待修问题 |
| Platform | 账号详情抽屉手写 `role="dialog"` 而非共享 `Modal`；Stoka/FormDesk 角色选择使用原生 `<input type="radio">` | High/Medium | 已修复——账号详情使用共享 Modal；登录软件与角色选择使用共享 RadioGroup，保留说明、禁用态和键盘操作 |
| Calculator | 本次审计未发现明显违规 | — | — |

**R1 七项问题（2026-10-23 评估，独立于上方历史审计）**：本地实施、完整检查和本轮浏览器矩阵已通过；按 R1 交接逐批核对状态和证据，不把基线静态检查或 A+B 收据当成 R1 行为验收。

| 编号 | 问题与目标 | 计划批次 | 状态/证据 |
|---|---|---|---|
| #1 | 软件切换分类中文、产品名统一英文品牌名，Buttercheck 不被中文名替代 | P1 | 本地验收通过；manifest 品牌名、中文分类与十 App 入口矩阵通过 |
| #2 | 十个 App 身份区只显示有效身份与角色，移走 Folio/Buttercheck 运行提示 | P2 | 本地验收通过；十 App 管理员/普通账号、桌面/窄屏身份矩阵通过 |
| #3 | PassAuth 勾选/状态标记改用共享控件与语义 token | P2 | 本地验收通过；共享控件、禁用/只读、四主题勾号和边框对比度通过 |
| #4 | PassAuth 账号列表与三段详情、分阶段安全保存 | P4 | 本地验收通过；真实本地授权/角色流程及部分失败、未知提交、草稿和历史专项通过 |
| #5 | 70 条页面原型/表面/列绑定可核查，四个清单样板验收 | P3 | R1 本地验收通过；70 页、775 列绑定、45 个源文件/94 个静态容器及有限动态列集合校验，四样板通过；全页面业务验收仍未验证 |
| #6 | 四套受控主题、本人口径持久化、十个 App 首屏与隔离验收 | P5 | 本地验收通过；API、迁移、控制器、启动资源与十 App 主题矩阵通过，线上 CSP 另验 |
| #7 | 用户菜单弹层不重复身份，只保留动作 | P1 | 本地验收通过；共享菜单身份去重、键盘焦点和移动入口通过 |

## 验收清单

**R1 验收要求**：产品名/分类见 #1，身份及菜单见 #2/#7，PassAuth 勾选和三段详情见 #3/#4，目录 v2/四清单样板见 #5，四主题、本人与首屏隔离见 #6。每项需对应测试与本地真实流程证据；共享入口须覆盖 manifest 中全部运行 App。当前规则为“仅允许共享受控预设及账号偏好，禁止 App 私有主题与自由选色”；旧固定主题断言已同批迁移，历史审计保留原背景。R1 七项闭环不等于 M1–M5 全部完成。R1 DoD 与验证矩阵

- 桌面默认侧栏是 `184px`，折叠是 `72px`，且有可访问的折叠/展开按钮。
- 小屏 `1023px` 以下隐藏桌面侧栏，并显示顶部移动菜单。
- 小屏移动菜单按 manifest 提供全部运行 App 的切换入口，保留品牌名、功能说明、当前项和授权状态。
- manifest 中全部运行 App 和 Trada 应用切换器都有显式 SVG favicon 与规范标题；各 App 图形可区分，颜色、画布和圆角一致，覆盖清单从 manifest 自动派生。
- manifest 中全部运行 App 的桌面侧栏在「切换软件」上方显示子版本号；登录页和 Trada 应用切换器显示平台大版本。覆盖清单从 `@trada/shared/releaseVersions` 派生。
- 页面没有重复入口或无必要页脚控件；主题选择仅放在共享用户菜单及对应移动入口。
- 非关键说明默认收起到共享标题提示/帮助入口；Hover、聚焦、触屏和 Escape 可用，错误、权限、未保存和操作后果仍直接可见。
- 所有应用只使用共享受控预设主题；`data-theme` 样式分支由共享 tokens 管理，本人偏好由 PassAuth 持久化，App 不另建主题状态或存储。
- 圆角符合 `8px` 面板、`6px` 控件的规则。
- PassAuth 不显示模块内部原始 JSON。
- PassAuth 中 Stoka 角色展示权限明细。
- 共享 auth 不持久化 FormDesk/Stoka 或新软件业务权限。
- 新软件的业务数据和权限校验留在本应用。
- 页头标题/描述只走共享 `@trada/ui/surfaces` `Page`，默认紧凑（标题 `sr-only`、无装饰描述），可见标题用 `showTitle` 显式声明并登记。
- 通用确认/编辑弹窗走共享 `Modal`，未手写 dialog（业务专用抽屉除外）。
- 加载/空/错误/成功/无权限状态走共享状态组件，manifest 中全部运行应用一致。
- manifest 中全部 `runtimeEnabled` 应用入口各有且只有一个共享 `ToastProvider`；瞬时 `info/loading/success/error` 走共享 dispatcher，loading 会原位结束，不存在本地 toast 或系统通知。
- manifest 中全部 `runtimeEnabled` 应用都在后续 401、1 小时 idle 和其它标签页成功退出时显示不可关闭的会话硬门禁；退出失败可重试且不会假跳转，退出成功会同步锁定其它标签页；应用切换器点击卡片前会再次验证 PassAuth 会话。
- 未在 `frontend/apps/*/src` 新增手写壳层/页头/控件 class（护栏测试通过）。
- 新增后端能力需要用户操作时，提供对应前端入口。

### 可见单选选项

`@trada/ui/radio` 的 `RadioGroup` 用于需同时展示说明的少量单选卡片；长业务列表仍使用 SelectField。options 提供 value、label、description、meta 和 disabled；整体提交中传 disabled。可选 groups 通过 key、label 和 values 对选项分组，空组不显示，遗漏的选项仍保留；整个控件仍是一个单选组。方向键、Home/End 与单一 Tab 停靠点由共享层负责，并可跨分类移动。

软件选择页与侧栏切换菜单统一使用 `@trada/ui/appSwitch` 的分类和顺序：效率工具 Tools（FormDesk、Calculator、Buttercheck、Label）、流程办理 Workflows（Expenses、Seal）、业务管理 Management（Stoka、Richer）、基础服务 Foundation（Folio、PassAuth）。分类只组织当前选项，不决定访问权限；保留调用方的授权子集、未开通禁用状态、身份复核和当前项语义。静态选择页的分类模板通过回归与同一元数据逐项核对。

分类标题帮助定位软件，只显示中文：选择页桌面为左侧分类标题、右侧两列选项，窄屏标题上移；侧栏菜单使用低对比中文标题和轻分隔线，应用名及功能说明左右对齐。选项名称、说明与权限状态保持原语义，不加入演示账号或额外操作说明。

共享准入：长期调用方为登录软件选择与账号业务角色选择；共同不变量是单选、禁用和键盘交互，不承载授权判断或角色业务规则。Owner 为 Design System；删除任一调用方不应改变另一调用方行为，若仅剩单一用途则重新评估共享归属。组件样例在 Stoka ComponentDemoPage。新增示例文案仅用于组件演示，不加入业务页面说明。

### 布局回归

现有受影响检查扫描应用 CSS 对共享页面外沿和内容流的间距覆写。使用 `node trada/design-system/test/browser/navigation-width.mjs` 运行加载实际应用 CSS 的 Chromium 样例，覆盖折叠导航和软件切换、Stoka 筛选条边距、Label 窄屏操作。浏览器依赖使用本仓库已有的 `TRADA_PLAYWRIGHT_MODULE` 配置。涉及特定权限、动态工具条或吸顶遮挡时，在真实页面按上述工作区页签规则复核。

### 本地全 App 滚动回归

`trada/design-system/test/browser/scrolling-acceptance.mjs` 使用真实本地 App 与后端、已登录的隔离测试账号，不模拟 API 响应。通过 `TRADA_UI_ACCEPTANCE_BASE_URL` 指定本机入口，`TRADA_UI_ACCEPTANCE_STORAGE_STATE` 指定私有 Playwright 会话文件，`TRADA_UI_ACCEPTANCE_OUTPUT` 指定全新且被 Git 忽略的证据目录；Playwright 路径可用既有 `TRADA_PLAYWRIGHT_MODULE` 指定。带参数的页面必须通过 `TRADA_UI_ACCEPTANCE_FIXTURES` 提供真实 URL 状态、目标元素及身份参数断言；未提供的参数场景明确记为 skipped，不能计入通过。`--focus` 只运行纸内编辑焦点、窄屏吸顶和已提供的业务详情 Tab 回归，不能替代全量验收。运行 `node trada/design-system/test/browser/scrolling-acceptance.mjs`，检查全部运行 App 的桌面和窄屏页面、下拉键盘可见性、搜索清除、移动导航与原生滚动遗漏，并记录运行前后源码指纹。目录路由中需要真实对象 ID 的详情仍须准备对应样例，不能把缺少对象时的回退页面计作详情验收。
