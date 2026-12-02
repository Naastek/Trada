# Trada UI 设计规范

本文约束 Trada 平台下 `trada/foundation/shared/src/app-manifest.json` 中全部 `runtimeEnabled` 应用，以及未来平行于 `frontend/apps/*` 和 `backend/apps/*` 的新应用。文中“全部运行应用”均指 manifest 中 `runtimeEnabled=true` 的应用，覆盖清单从 manifest 派生，不在正文手写固定名单。

> **规范状态：Current / Normative。** 本文是 Trada UI 的唯一规则来源，所列条款均为硬性要求。规则变更必须先更新本文与实现/护栏，再同步速查入口；历史决策与证据从 git 历史追溯，不保留副本。

## 适用范围与文档分工

| 文档 | 负责什么 |
| --- | --- |
| 本文 | 全 Trada 通用的 UI 规则、例外登记、新软件接入标准与验收清单 |
| [DESIGN.md](../../DESIGN.md) | 面向人与 AI 工具的硬约束速查，只提炼本文，不新增或改写规则 |
| [CONTEXT.md](../../CONTEXT.md) | 全站唯一业务定名、11 款应用标准名称与禁用旧词词典 |
| [trada/design-system/README.md](../../trada/design-system/README.md) | 共享包 `@trada/ui` 的公开接口与所有权边界 |
| [catalog.json](../../trada/design-system/catalog.json) | 公开入口、导出成员、真实消费者，以及页面原型与列绑定 |
| [组件反馈与证据](component-feedback-and-evidence.md)、[信息与编辑契约](information-and-editing-contracts.md) | 已实现共享组件的用法示例，以及信息可信度、刷新和编辑状态的最低语义 |
| `docs/domain/<app>-rules.md` 的「UI 规范适配」 | 各软件的业务口径，以及对本文的业务改编（主规范来源、本软件做法、原因） |
| [浏览器回归说明](../../trada/design-system/test/browser/README.md) | 共享 UI 的浏览器样例与本地全 App 回归的运行方式 |

### 各软件定位

本文只放全 Trada 通用规则；各软件的应显示/不应显示内容、业务口径和 UI 改编写在各自规则文档的「UI 规范适配」，本文不复述。软件定名以根目录 [CONTEXT.md](../../CONTEXT.md) 与 `app-manifest.json` 为准：

- **PassAuth**（账号）：统一账号、跨软件岗位模板/组织汇报树权限与飞书入口。PassAuth 只存共享账号、密码哈希、状态、两档系统身份（系统管理员 / 普通用户）、模块 grant、岗位模板/汇报树和会话，不保存任何模块业务数据或业务权限的持久化副本。见 [PassAuth 业务规则](../domain/passauth-rules.md#ui-规范适配)。
- **FormDesk**（制单）：独立新单录入、资料维护、横版 A4 单据预览与 PDF 导出。见 [FormDesk 业务规则](../domain/formdesk-rules.md#ui-规范适配)。
- **Stoka**（计划）：全网页库存/在途自适应矩阵、客户计划与供需调度。见 [Stoka 业务规则](../domain/stoka-rules.md#ui-规范适配)。
- **Pacta**（合同履约）：业务员 100% 履约闭环主工作台（合同录入与归组、合同台账、同源制单台、订单发运、待归属单据、运费与差额登记），严格隔离 Richer 财务敏感利润表。见 [Pacta 业务规则](../domain/pacta-rules.md#ui-规范适配)。
- **Richer**（管理会计）：面向管理层与财务的纯只读经营毛利与最大现金占用分析、收付款提醒与对账结算核销工作台。见 [Richer 业务规则](../domain/richer-rules.md#ui-规范适配) 与 [Richer 只读分析与核销视图](../product/RICHER_ROLE_WORKSPACES.md)。
- **Seal**（用印）：合同上传、PDF 画布内用印编辑、归档与搜索。见 [Seal 业务规则](../domain/seal-rules.md#ui-规范适配)。
- **Expenses**（报销）：独立的发票规则、批量分类复核与广荟食品飞书报销工具。见 [Expenses 业务规则](../domain/expenses-rules.md#ui-规范适配)。
- **Calculator**（盈利测算）：独立的单份贸易利润与成本测算工具。见 [Calculator 业务规则](../domain/calculator-rules.md#ui-规范适配)。
- **Folio**（资料）：共同主数据（往来集团、我方/往来主体、产品与规格、库存仓/客户地点、联系人）与电子签章（企业印章、个人签名）维护中心。见 [Folio 业务规则](../domain/folio-rules.md#ui-规范适配)。
- **Buttercheck**（为了黄油！）：会话态即时送货资料原件核对工具。见 [Buttercheck 业务规则](../domain/buttercheck-rules.md#ui-规范适配)。
- **Label**（标签）：标签排版编辑与 A4 打印工具。见 [Label 业务规则](../domain/label-rules.md#ui-规范适配)。

## 设计原则

- **UI 统一**：同一平台内的壳层、导航、控件、状态反馈和权限展示使用同一套视觉语言。
- **边界清晰**：共享平台只展示和转发模块权限，不持久化任何业务 App 的业务数据与业务权限。
- **工具优先**：内部高密度运营工作台，首屏直接进入业务工作区，不做营销页、大 Hero、装饰性插画或低密度展示。
- **决策优先**：风险、异常、截止日期和待办排在一般统计之前；每个运营页面首屏有一个明确的主决策对象，次要元数据在视觉上弱于决策数据。
- **新软件可接入**：新应用按本文创建页面后，应与全部运行应用保持一致的 UX、视觉和模块边界。

## 壳层与导航

### 模块与导航

- **三级导航边界与横向标签层次**：
  - **L1 左侧托盘导航**（`AppShell` + `SidebarNavGroup` / `SidebarFolioGroup`）：专责切换独立业务功能模块与一级工作区（同步 URL `?view=`），禁止把独立业务模块藏进另一个页面的横向 Tab。
  - **L2a 页内多单据标签栏**（`DocumentTabsBar` / `WorkspaceTabsPage variant="document"`）：仅在同一个左侧菜单页内常驻主列表并动态开合多份同构单据详情或编辑草稿，**严禁点击标签或 `+` 改变左侧托盘当前激活菜单**，也不跨多个左侧菜单共享同一条顶栏。顶栏与页面底色（`--color-app-bg`）融为一体、左右内边距对齐 `var(--page-padding-x)`（在 `WorkspaceTabsPage` 内通过负外边距铺满全宽），采用方案 07「阶梯微压浮雕」材质分层——无通栏灰底槽、无顶部黑条、隐藏底部滑动细线，未激活标签轻微沉降于 `--color-tab-inactive-bg` 并带内凹微影 `--input-inset-shadow`，激活标签微凸为 `--color-surface` 暖白微压面板并配发丝细边 `--color-border-hairline`、顶缘微亮边 `--surface-rim-light` 与柔和外微影 `--shadow-tab-active`，保留固定钉、未保存草稿圆点、关闭 `×` 与新建 `+`。
  - **L2b 页内子视图标签栏**（`WorkspaceTabsPage variant="default"`）：在同一个左侧菜单页内切换同级子板块（如应用设置分区、同一驾驶舱的分析视角），与页面底色一体衔接，与 L2a 共用同一套「阶梯微压浮雕」样式（沉降未激活态 vs 凸起 `--color-surface` 微压激活态，隐藏底部滑动细线）；Tab 与记录选择写入可校验的 URL，切换时保留未保存提醒；窄屏允许 Tab 横向滚动。
  - **L3 面板/工具栏筛选与分段器**（`SegmentedControl` / `ChoiceSelectControl`）：位于 `Panel` 标题栏或 `TableToolbar` 内，负责列表数据过滤（如地点集团、产品系列、状态范围、合同方向），严禁把单纯的数据筛选做成顶层 `WorkspaceTabsPage` 导致相邻切页时顶栏忽隐忽现，也严禁各应用私写本地 Tab 样式。允许左右分栏的业务专用工作区见「页面原型与排布」。
- 每个软件首屏是实际工作界面，不是营销落地页。
- 主导航按业务域分组，避免重复入口。各应用侧栏底部分组统一为「设置与管理」：个人级设置统一为「偏好设置」，应用级管理设置统一为「`<软件名> 设置`」（如 `Stoka 设置`、`Pacta 设置`）；业务参数作为应用设置中的分区，不单独占用侧栏入口。
- 同一动作只保留一个主要入口。重复备份入口、重复权限文本都应删除。
- 删除、停用、恢复、重置密码等危险操作必须有明确文案和确认门槛（呈现见「按钮语义位置与分组」）。

### URL 与刷新定位

- **刷新定位**：当前顶层页面、业务 Tab、侧栏记录和会改变主工作区语义的下钻必须写入 URL；浏览器刷新后应恢复到同一位置，不得回到 App 默认首页、首个 Tab 或首条记录。筛选、草稿和瞬时弹窗是否持久化由业务边界决定，但不得用 `localStorage` / `sessionStorage` 保存会话令牌或越权业务数据。
- URL 状态必须校验允许值，并在会话/权限加载后对不可访问或已失效的位置回退到当前账号默认页或首个可访问位置。规范化 URL 时使用 `URLSearchParams` + `history.replaceState`，保留无关 query 参数和 hash；沿用 hash 表示顶层页面的既有 App 必须在「例外治理」表登记，并在该 App 规则文档的「UI 规范适配」写明做法（当前仅 FormDesk）。不得因数据刷新、保存后 reload 或整页 loading 重新初始化导航状态。
- 新 App 必须使用共享 URL 导航模型并提供刷新回归测试。新增页面、Tab、侧栏记录或下钻时应扩展同一模型并补真实 DOM 断言；不得另起只存在于 React 内存的平行导航状态。运行中 App 的实现与测试覆盖由 manifest 驱动的 `trada/design-system/test/app-entrypoints.test.mjs` 护栏检查。

### 侧栏与移动菜单

所有桌面端软件使用同一套壳层尺寸：

```css
:root {
  --sidebar-width: 184px;
  --sidebar-collapsed-width: 72px;
}
```

- 默认侧栏宽度 `184px`，折叠宽度 `72px`。桌面端侧栏必须支持折叠，但默认不支持拖拽调节宽度。
- 折叠控件必须放在侧栏品牌区同一行，使用 `PanelLeftClose` / `PanelLeftOpen` 或同语义图标，并提供 `aria-label` 或 `title`。
- 折叠时只保留图标和必要的图标按钮；软件切换图标保持可用，浮层在侧栏右侧打开。导航文字、用户详情和子版本号隐藏。折叠态的展开控件、导航图标、软件切换与账户触发控件沿侧栏中轴对齐。
- 桌面端侧栏固定在左侧，内容区使用 `grid-template-columns: var(--sidebar-width) minmax(0, 1fr)`。
- 全部运行应用（含 PassAuth）统一使用共享 `AppShell` 与 `AppSwitchMenu` 并传递折叠状态。保留可访问名称与键盘焦点，支持打开菜单、选择授权软件以及按 Escape 关闭并回到触发控件。核对加载应用样式后的实际位置与交互。
- 侧栏导航 active 状态必须使用共享 `.nav-item--active`（或兼容的 `.nav-item.active` / `.nav-item.is-active`）视觉；左侧高亮条、active 背景和文字色由 `@trada/ui/styles/shell.css` 统一控制，各应用不要本地重写。
- `AppShell` 通过共享 `.sidebar-navigation` 容器统一占满剩余高度并承接导航滚动，版本号、在线人数、软件切换和用户菜单区域始终位于侧栏底部；此保证不依赖应用的导航 class，支持自定义导航及多个导航根节点，新 App 无须补写撑高或底部定位 CSS。应用可使用 `nav-list` 与业务分组 class，不得用父级高特异性选择器重写 `.nav-item` 的背景、文字色或 active 状态。
- **侧栏分组**：业务分组统一使用 `@trada/ui/shell` 的 `SidebarNavGroup`（带分组标题的浅底卡片组）；嵌入的 Folio 共同资料入口统一使用 `SidebarFolioGroup label="Folio"`（细边框圆角框）。同一侧栏内各分组使用同一组件和同一间距，不得只给某个分组本地加缩进、左侧竖线或标题强调，也不得把静态分组伪装成可展开的树形父级；折叠态由共享组件自动隐藏分组文字。各 App 的具体分组见其规则文档。确需树形导航时先在 `@trada/ui` 定义共享组件、展开/收起交互和无障碍契约，再迁移所有适用调用方。
- `AppShell` 侧栏底部托盘（软件切换 + 用户菜单）与导航区之间仅保留一条顶部分隔线，底栏 `.sidebar-footer` 不再叠加第二条分隔线或双层底部内边距；`.sidebar` 与 `.app-shell` 统一使用 `100dvh` 对齐底边。各应用不得在本地 CSS 中重写 `.sidebar-footer` 或侧栏底栏间距。
- 侧栏在「所有应用」切换区上方分两列显示当前软件子版本号与全站在线入口：左侧使用共享 `SidebarReleaseVersion`（`getAppReleaseVersion('<app-key>')`，悬停显示完整提交号与提交时间；构建自动生成版本身份，未提交修改标记“开发”，生成与归档见[版本追溯](../development.md#版本追溯)），右侧使用 `OnlinePresence`「N 人在线」（悬停展示在线与近期离线成员）；折叠时隐藏文字详情。登录页与「所有应用」门户显示平台版本。
- `AppSwitchMenu` 的触发器、浮层菜单、菜单选项、当前项样式由 `@trada/ui/styles/shell.css` 统一控制；各应用只允许用本地样式调整它在侧栏里的布局位置，不要复制 `.sidebar-app-switch__menu` 等内部视觉规则。
- 小屏断点统一使用 `1023px`。小屏隐藏桌面侧栏，使用顶部 sticky 移动菜单，不把完整侧栏改成页面顶部全宽列表。
- 移动菜单必须提供软件切换入口；桌面侧栏隐藏后，全部运行应用仍必须可从小屏界面互相跳转。

### 身份与用户菜单

- 侧栏用户区使用共享 `SidebarUserMenu`：显示名和系统身份保留在单一触发按钮，退出登录、个人操作和只读模拟入口收入菜单。折叠时保留可访问入口；只读模拟身份、到期、只读限制及退出模拟仍在共享常驻横幅呈现，不能收入菜单。
- 用户菜单触发按钮一律传结构化 `userIdentity`，只显示一次身份：包含显示名和两档系统身份（`系统管理员` / `普通用户`）；可选用户名与明确标作“备注”的文字，与显示名相同的用户名（忽略大小写和首尾空格）以及重复身份的备注自动隐藏，次要元数据紧凑同行折行。身份区不承载运行模式、数据范围、权限明细、会话生命周期或只读模拟说明。弹层只放四套受控主题选择器、「飞书账号」和通用动作（退出按钮统一为「退出登录」），不重复姓名或身份。
- 全部运行应用的用户菜单与移动导航提供同一「飞书账号」入口，直接进入 PassAuth「个人中心」的个人飞书绑定页（`/trada/passauth/?view=feishu-account`）；其他业务 App 在新标签打开以保留当前工作区。业务流程内需要授权时保留共享拦截弹窗与独立 OAuth 窗口，成功后回读服务端状态。共享身份按本人有效账号和 App 开通状态展示；模块凭据、审批和权限仍归业务 App，不进入组件库。

### 软件切换与产品呈现

- **产品呈现**：切换选单、权限矩阵产品列与软件开通网格只用 manifest 的 `label` 英文品牌名；manifest 的 `chineseName`（见 [CONTEXT.md](../../CONTEXT.md)：`FormDesk` 制单、`Calculator` 盈利测算、`Buttercheck` 为了黄油！、`Label` 标签、`Expenses` 报销、`Seal` 用印、`Stoka` 计划、`Pacta` 合同履约、`Richer` 管理会计、`Folio` 资料、`PassAuth` 账号）作为副标题/短动作，切换器与浏览器标题均由 `@trada/ui/appSwitch` 从 manifest 同源派生。`/trada/` 独立主页标题与侧栏左下角切换触发按钮统一为「所有应用」；点击「所有应用」弹出的切换选单最顶栏单列居中显示「应用选择」并指向 `/trada/`。静态软件选择页须与共享分类、品牌名和顺序同源核对，保持已有 CSP 脚本字节。
- 「所有应用」门户与侧栏切换选单统一使用 `@trada/ui/appSwitch` 的分类和顺序：效率工具（FormDesk、Calculator、Buttercheck、Label）、流程办理（Expenses、Seal）、业务管理（Stoka、Pacta、Richer）、基础服务（Folio、PassAuth）。分类标题只显示中文，不渲染 `englishLabel`；分类只组织当前选项，不决定访问权限，保留调用方的授权子集、未开通禁用状态、身份复核和当前项语义。
- 桌面侧栏的软件切换浮层宽 `208px`，细指针桌面菜单项最小高度 `28px`、项间距 `2px`；窄屏或粗指针仍保持共享菜单的 `44px` 触达高度。

### 浏览器标签与应用标识

- 浏览器标签是 App 壳层的一部分，不是各应用可省略的装饰。所有 `runtimeEnabled` 前端和 `/trada/` 门户必须在 HTML `<head>` 中显式声明一个 SVG favicon 和一个非空 `<title>`；不得依赖浏览器隐式请求 `/favicon.ico`。
- 全部运行 App 的入口统一使用 `<link rel="icon" type="image/svg+xml" href="./assets/favicon.svg" />`、`<link rel="manifest" href="./assets/manifest.json" vite-ignore />` 与 `<link rel="apple-touch-icon" href="./assets/install-192.png" vite-ignore />`，资源位于各自 `public/assets/`（含 `favicon.svg`、`manifest.json`、`install-192.png`、`install-512.png`）。`/trada/` 总入口使用 `<link rel="icon" type="image/svg+xml" href="./assets/trada-favicon.svg" />` 与 `/trada/manifest.webmanifest`（`install-192.png` / `install-512.png`，桌面长按 `shortcuts` 分别指向各子应用专属 `/trada/<app>/assets/install-192.png`）。浏览器身份与 PWA 资源必须落在部署配置显式提供的 `/assets/` 或 `/trada/` 静态资源路由内，禁止放在会被 SPA fallback 接管的入口根路径；不使用内联 data URI，确保标识可检查、可缓存且构建/部署遗漏能被测试发现。
- favicon 视觉语法采用「分色深底色标体系」：统一 `32 × 32` SVG、`7px` 圆角、暖纸白 `#f7f7ef` 主图形与提亮焦点色，Trada 总标保持 `#15241f` 深森绿锚点，各运行中子 App 配对可区分的深色矿物底块与无字体路径业务图形，不得用 `<text>` 依赖本机字体，且全部标识（含 Trada 总标）互不撞标。PWA 图标采用 `512 × 512` 全出血不透明画布，核心图形严格落在中央 80% 安全圆内，同时声明 `any` 与 `maskable`。
- App 标签标题与软件切换器共用身份来源，格式为 `<label>｜<chineseName>`，例如 `Pacta｜合同履约`、`Richer｜管理会计`。名称与短动作取自 App manifest，分类与顺序取自共享 App switch presentation；不得在 HTML 中另造不同的软件名或业务口径。
- 新 App 脚手架先生成符合画布和配色的 Trada 占位图标；申请 `runtimeEnabled=true` 前必须替换为可区分的 App 图形、补齐共享 App switch presentation，并通过浏览器身份护栏。
- 防回归清单必须从 manifest 的 `runtimeEnabled` 项派生，禁止手写固定数量的应用数组。护栏位于 `trada/design-system/test/app-entrypoints.test.mjs`；静态切换器另由 `frontend/apps/platform/static/index.test.mjs` 覆盖；入口引用与 Nginx 静态资源路由的契约由 `docs/ops/nginx-trada-dual-app.test.mjs` 覆盖。

### 会话过期与跨标签页同步

- 全部 `runtimeEnabled` App 必须同时接入 `@trada/ui/sessionGuard` 的 `useIdleSessionGuard`（允许应用薄封装）和 `@trada/ui/authScreens` 的 `SessionExpiredDialog`。不可用或已过期的会话必须进入最高层、不可关闭的硬门禁；旧页面不得继续接受点击、键盘或 portal 浮层交互。
- 每个 App 的认证 API adapter 都必须把任一已认证业务请求的 401（包括文件下载）转换为本 App 的 session-expired 事件。共享 guard 收到事件后调用统一的 `notifySessionRevoked()`，在当前标签页立即锁定，并通过只含时间戳/随机 nonce 的 `trada:session-revoked-at` 信号通知同源其它标签页；该信号不得包含账号、token、权限或业务数据。
- 用户主动退出必须先等待 `POST /trada/passauth/api/auth/logout` 成功。存在模块本地会话的 App 还要按各自既有顺序完成本地撤销；任一步失败都保留当前工作区、显示真实错误并提供重试。全部必要撤销成功后才能调用 `notifySessionRevoked()` 并跳转登录页；禁止用 `window.location.assign(TRADA_LOGIN_PATH)` 代替退出请求。
- 客户端连续 1 小时没有真实用户操作时进入本标签页硬门禁。keepalive 只允许在页面可见且自上次刷新后发生过真实用户操作时执行；禁止无条件轮询 `/auth/me`，否则会把无人操作的服务端 idle session 永久续期。401 和成功退出需要跨标签页同步，单个标签页的纯客户端 idle 判定不广播为服务端已撤销。
- `/trada/` 应用门户必须在初次加载、页面重新可见和窗口重新聚焦时复核 `/trada/passauth/api/auth/me`，监听同一跨标签页撤销信号，并在每次 launcher 点击前再次复核。复核失败或网络状态不明时隐藏 launcher、给出登录入口或直接进入登录页，绝不能让陈旧卡片继续导航到业务 App。
- 防回归覆盖必须来自 manifest 的 `runtimeEnabled` 清单：`trada/design-system/test/app-entrypoints.test.mjs` 检查每个 App 的硬门禁、guard、真实退出和共享通知接入；`frontend/apps/platform/static/index.test.mjs` 锁定根切换器的点击前复核、focus/visibility 复核、idle 与跨标签页行为。新增 App 未满足这些契约不得启用运行时。

## 视觉基础

### 主题

四套受控品牌预设为松石绿 `turquoise`（默认）、靛蓝 `indigo`、赭石 `terracotta`、石墨 `graphite`。只改变品牌及侧栏派生角色；表面、正文、成功/警告/错误语义、密度与圆角保持原有含义。禁止 App 自建主题分支、重复定义品牌/侧栏 token 或自由选色。独立应用切换器消费共享 `foundation.css`，默认主题不依赖账号缓存。

`@trada/ui/theme` 只负责受控 UI、ARIA、token 应用与 `<meta name="theme-color">` 实时同步，不发网络请求。`frontend/integrations/themePreference` 负责本人 API、按可信 PassAuth `authUserId` 隔离的缓存、串行请求、失败反馈与会话撤销。PassAuth 仅保存本人四值主题偏好；GET/PUT 的 `X-Trada-Expected-Account` 必须匹配实际会话，避免旧工作区跟随新 cookie 写错账号。登录、未知身份、只读模拟使用默认主题；模拟含 FormDesk 本地用户模拟，均不访问偏好 API/cache。账号读取完成后才显示认证工作区；没有 PassAuth ID 的已认证本地兼容模式只读使用默认值。有效请求沿用会话续活，不新增后台轮询。

明确拒绝的保存可回退和重试；未知结果先停止后续写入并核对服务端，不宣称回滚或假成功。成功读取/保存携带服务端版本，PUT 通过 `X-Trada-Theme-Revision` 条件更新；409 停止排队并回读，防止迟到请求覆盖新选择。401/换账号清理内存并进入已有单一会话硬门禁；身份错配只锁住旧账号工作区，不撤销另一个标签的有效新账号。全部运行 App 使用同一内容哈希的外部经典启动脚本，由 manifest 路径下的 `assets/` 提供，在样式与应用之前只设置默认主题。

`ThemeProvider scheme` 是受控明暗接口；本人偏好仍只保存四个品牌预设，开放正式暗色入口前须完成业务页验收，不能由基础 token 已存在推导出产品暗色认证。

### 色彩 Token

品牌与侧栏角色由共享 `@trada/ui/styles/tokens.css` 的四套受控预设覆盖；该文件按“参考色板 → 语义角色 → 组件几何”三层维护，是色值的唯一来源。App 只消费语义 token（如 `--color-brand`、`--color-surface`、`--color-text`、`--color-border-hairline`、`--color-divider-row`），不在 App 重新声明，也不用 `--accent` 等本地别名或硬编码色值绕过主题。

对比度：普通文本至少 4.5:1；适用的大字、控件边界与焦点指示至少 3:1，需在每套预设下测默认、悬停、选中、聚焦、禁用及只读的真实计算色对，由 `design-tokens.test.mjs`、`feedback-contrast.test.mjs` 和浏览器验收提供证据。

### 字体

- 全部运行 App 和独立应用切换器统一使用 `@trada/ui/styles/typography.css`，字体角色和回退顺序只在此处定义，业务样式消费 `--font-body`、`--font-display`、`--font-mono` 和 `--font-numeric`，不得重复定义字体栈。
- 正文：Hanken Grotesk + Noto Sans SC；少量衬线标题：Newsreader + Noto Serif SC；等宽内容：Spline Sans Mono + Noto Sans SC；数字：Space Grotesk。中文网页不依赖用户是否安装苹方、微软雅黑或宋体。
- 六款字体的 WOFF2 可变字体和原始 SIL OFL 授权随代码保存，通过 `unicode-range` 按页面实际字符加载分片；字体版本、来源和校验值见共享 UI 的 `src/styles/fonts/sources.json`。不使用外部字体服务或 `local()` 抢先加载本机版本。
- Vite 将字体打包到各 App 自己的静态资源中；独立切换器也携带同一份字体源。字体更新必须覆盖全部 `runtimeEnabled` 应用及切换器，不允许只更新部分入口。正常加载完成后保持字形和字宽一致；首次加载、加载失败及字库未覆盖字符仍会使用回退字体，系统抗锯齿和缩放也可能保留细微差异。
- 修改字体后运行 `trada/design-system/test/typography.test.mjs`、切换器构建/路由回归和全部运行前端验证，并检查中文、英文、数字、按钮及窄屏。此规则仅针对网页 UI，不改业务 PDF 原件或后端文档字体。

### 圆角间距与密度

- 卡片、面板、弹窗、软件切换菜单：`8px` 圆角。输入框、按钮、表格内控件：`6px` 圆角。图标容器：`6px` 或 `7px` 圆角。
- 全平台统一紧凑桌面密度，不提供设备专用模式或整体 CSS 缩放。正文默认 `13px` / `1.5` 行高，面板标题 `14px`，显式页面标题 `24px`；屏幕 UI 辅助文字至少 `12px`，不通过缩小文字解决拥挤；文档/PDF 原件、打印标签及图表坐标按自身比例验收，不修改根字号。
- 标准控件统一由 `--trada-control-height` 定义：桌面 `32px`，`1023px` 以下或粗指针设备 `42px`；移动工作区 Tab 与菜单仍至少 `44px`。窄屏文本输入保留 `16px` 字号。
- 桌面页面左右留白 `16–20px`、上下 `16px`，面板内边距 `14px`、区块间距 `12px`；`600px` 以下页面留白 `14px`。各应用默认继承共享值，避免另设同义高度或旧间距覆盖；紧凑表格保持可读字号，主要收紧单元格上下留白。
- 文字按钮使用完整短句，默认不得断字或在 flex 工具栏中被压缩。搜索、筛选与动作按钮并排时，空间不足应让整个控件换行或纵向堆叠；禁止把中文动作压成逐字多行。确需多行的说明型大按钮必须由业务 class 显式声明，不得改变共享按钮默认值。
- **主内容区 spacing 单一来源**：页面内边距、面板内边距和面板间距只从 foundation token 读取：`--page-padding-x`、`--page-padding-y`、`--panel-gap`、`--panel-padding`、`--radius`。`AppShell` 的 `<main>` / `.main-content` / `.main-area` **只负责滚动，不加 padding**；页面内容间距由共享 `Page` 的 `.workspace` 消费上述 token。应用确需密度差异时，只能在应用 `:root`（或唯一页面根类）覆盖 token 并在窄屏验收可读性，不得重写 `.workspace`、`.workspace-content`、`.workspace-header`、`.trada-workspace-tabs__panel`、`.panel`、`.panel-heading`、`.stack`、`.main-content`、`.main-area` 等共享布局选择器。
- 同一层页面外沿与相邻区块间距各由一个容器负责。共享 `Page` 负责外沿与直属内容流，`WorkspaceTabsPage` 负责页签与页签内容区的间距。嵌套布局负责自身内部的分组。检查页头、提示、工具条与首个面板在实际渲染中是否对齐，并核对错误提示等条件区块出现时的间距。
- 页面保持表格优先和工具效率，但不能把区块、说明、表单和保存动作全部压在一起。权限抽屉、下钻抽屉和复杂配置表单应使用“摘要 -> 模块/分组 -> 明细 -> 保存动作”的垂直节奏；分组卡片、勾选列表和确认保存行之间要保留可扫描的空白，不用说明文字堆密度。
- 表格单元格仍保持中高密度，主要通过表格外的控制条、摘要卡、面板标题和抽屉分段增加呼吸感。
- 信息密度优先服务于决策：紧凑不等于挤满。业务 KPI 卡只保留一个可解释的主数字及短标签；同一数值不得在卡内以大字和近义小字重复。计划、库存、仓库、客户等判断所必需的数量、名称和口径不得用省略号截断，空间不足时允许自然换行、横向滚动或进入可访问明细（交互数据表身份列的唯一例外见「表格系统」）。
- 默认不要用大面积空白、Hero 卡或重复状态按钮替代信息。页面级大摘要只在确有跨面板决策价值时保留；表格、矩阵和紧凑行优先直接呈现关键来源、范围、数量和动作。不使用大面积装饰背景。
- **首屏单轨工具条与底栏粘性交付坞（Delivery Dock）分工**：
  - 普通清单工作区顶部只保留单轨 `TableToolbar` / `PageActions`（承载搜索、无标签紧凑筛选与当前页唯一主新建动作），禁止连续堆叠多行工具栏或全宽同步横幅把首个业务表格推离顶部；窄屏只在实际宽度不足时整组换行。
  - 当页面存在跨视图数据时效/变更通知、全局计划口径，或单据缺项检查/签章/导出复合交付流时（如 Folio 资料与活动页、Stoka 全局计划口径与放大栏、FormDesk 与 Pacta 制单台），统一收敛至页面底部的方案 04「底栏粘性交付坞（Sticky Bottom Delivery Dock）」（全宽贴底吸顶、毛玻璃表面、左侧进度或 `SyncStatusBar` 读数、右侧微符号检查/次级动作与唯一实心交付主钮；关联 `FloatingPopover` 使用 `placement="top-end"` 向上展开，窄屏联动 `--trada-viewport-bottom` 与安全区留白）。本条密度不适用于 `Modal` 表单；各 App 的具体排布登记在各自规则文档的「UI 规范适配」。

### 图标

- 按钮优先使用 `lucide-react` 图标。
- 主侧栏中每个可跳转的页面或资料类别都配一个与内容语义对应的 SVG 图标，优先使用 `lucide-react`；图标与可见短标签并列，不能只有文字、用字符/emoji 代替或让不同类别共用无意义的装饰图形。图标作为标签的视觉辅助，设置 `aria-hidden="true"`，导航项的可访问名称仍由文字提供；折叠后只隐藏视觉文字、保留图标与可访问名称，并能通过悬停提示辨认。移动菜单保留同一图标，使用共享移动导航的文字、背景和选中态。新增动态类别也须有图标兜底，再为正式类别指定语义图标。
- 侧栏折叠、退出、搜索、保存、删除、设置、菜单等通用动作必须用图标表达。
- 图标按钮必须有 `aria-label` 或 `title`（共享 `IconButton` 由必填 `label` 自动补齐）。

### 图表

- 趋势图、占比图、时间线等图表必须同时提供可访问的精确数据表格或等价明细（同页展开或相邻视图），数值格式遵循「数字金额与日期时间展示」。图表只做趋势判断，不作为唯一的数据来源。
- 状态和系列不能只靠颜色区分：需要配合文字标签、图例文字、图形或数值。可点击的图形元素必须有包含名称与数值的 `aria-label`。
- 系列色只消费共享 token，业务代码不得硬编码十六进制色板；共享层提供图表系列色 token 前，图表使用现有语义 token，并随四套主题验收对比度。系列过多时合并为「其他」并可展开。
- 坐标轴与数值标签使用 `var(--font-numeric)`；图表坐标字号按图表自身比例验收（见「圆角间距与密度」）。

### 动效

Trada 的动效只用于说明层级、状态变化和用户操作反馈，不做装饰性循环动画。共享实现位于 `trada/design-system/src/motion.tsx` 和 `trada/design-system/src/motion.css`，各应用入口应先引入 `@trada/ui/motion.css`，再引入本应用样式。

动效 token：

```css
:root {
  --trada-motion-duration-micro: 120ms;
  --trada-motion-duration-fast: 160ms;
  --trada-motion-duration-panel: 220ms;
  --trada-motion-duration-tab: 1000ms;
  --trada-motion-duration-page: 1000ms;
  --trada-motion-duration-stage: 1000ms;
  --trada-motion-duration-spring: 340ms;
  --trada-motion-ease-standard: cubic-bezier(0.22, 1, 0.36, 1);
  --trada-motion-ease-page: cubic-bezier(0.16, 1, 0.3, 1);
  --trada-motion-ease-enter: cubic-bezier(0.16, 1, 0.3, 1);
  --trada-motion-ease-exit: cubic-bezier(0.32, 0, 0.67, 0);
}
```

共享组件和类名：

- `ContentRefreshTransition`：页面、模块视图或有序记录切换时使用；切换后**立刻切入新页框架**，对页面内可见视觉组件块（工具条、摘要条、面板、区块、表格或轻量骨架块）执行总时长 **`1000ms`（1s）的自上而下依次滑入**（曲线 `--trada-motion-ease-page: cubic-bezier(0.16, 1, 0.3, 1)`）；若新页正处于整页级轻量骨架占位（`LoadingState variant="page"` / `.trada-page-skeleton` / `.trada-route-loading`），骨架立即入场且与真实数据/分包并行加载互不阻塞，真实内容到达后平滑接力落位；局部面板加载（`LoadingState` 默认 `block`）不阻断或重播整页动画；外层声明 `overflow-x: clip` 不创建中间滚动容器（保住 sticky 吸顶）；嵌套同帧自动去重。
- `LoadingState variant="page"`：默认 `delayMs = 0` 即时呈现轻量新页框架骨架占位（顶栏工具条 + 摘要占位 + 表格/面板行流光骨架 + 语义加载文案），消除 200ms 纯白空洞，与真实内容加载并行不冲突。
- `MotionSurface`：弹窗、抽屉、浮层、tooltip、toast、提示条的进入动效包装（普通面板 `.trada-motion-surface--panel` 不叠加弹窗入场动画）。
- `MotionList`：toast 列表、短列表状态进入时使用，最多只做轻微错峰，不用于大表格行逐行动画。
- `.trada-motion-backdrop`：弹窗和遮罩层淡入。
- `.trada-route-loading`：侧栏切页、懒加载页面和数据口径切换的临时加载态；必须和 `ContentRefreshTransition` 一起使用，避免出现静态整屏过渡页。
- `.trada-motion-interactive`：需要统一 hover/focus 过渡的自定义控件可使用；按钮、输入框和表格控件优先沿用共享类。
- 门户背景微动效：登录页与「所有应用」门户背景复用 `@trada/ui/motion` 导出的 `CharWaveCanvas` / `createCharWave`（浅银灰动态字符微浪，严格隔离前景交互区）与 `useRimTrace` / `createRimTraceController`（搭配 `.trada-specular-card` 实现 `@2x` 屏 `0.5px` 发丝级零内部光球邻近边缘光追）。

接入规则：

- 同软件页面与横向标签切换统一采用**总时长 `1000ms`（1s）的自上而下依次滑入动效**（曲线 `--trada-motion-ease-page: cubic-bezier(0.16, 1, 0.3, 1)`，零过冲）：
  - 左侧托盘切页与顶部横向标签（`ContentRefreshTransition` / `WorkspaceTabsPage`）：页面内自上而下最多 8 档视觉块依次轻滑入场（桌面端 `translateY(-14px) -> 0`，窄屏 `translateY(-10px) -> 0`），首块 `0ms` 即起滑，末块于 `1000ms` 精准落定；
  - 跨子应用跳转（`@view-transition`）：桌面端为 `.app-shell > .sidebar` 固定 `view-transition-name: trada-sidebar` 稳住深色侧栏，主舞台平滑切换；
  - 右侧抽屉（`Drawer` / `DrillDrawer`）：统一 `translateX(24px) -> 0`（`220ms`）加遮罩，与页面纵向依次滑入保持清晰层级区分。
- 固定定位与吸顶硬护栏：过渡容器常态严禁残留 `transform`、`filter` 或 `will-change: transform`，所有 DOM 位移关键帧一律使用 `animation-fill-mode: backwards` 并在结束后移除激活类，严禁使用 `overflow-x: hidden` 破坏吸顶。
- 页面懒加载 fallback 使用 `trada-route-loading`，加载条只做 `840ms` 以内的轻量 pulse，不使用独立于页面切换之外的静态过渡屏。
- 弹窗、确认框和详情抽屉使用 `220ms` 以内的进入动画；遮罩淡入，主体从 `12px` 内上浮进入，关闭动作不阻塞业务状态更新。
- 下拉、筛选浮层、软件切换菜单和移动菜单使用 `160ms` 以内的 popover 动画；tooltip、说明气泡和帮助浮层使用 tooltip 动画，并按自身定位保留 transform anchor。
- Toast 和局部状态反馈使用 `160ms` 到 `220ms`；连续 toast 可以用 `MotionList` 做短错峰。
- 骨架屏只允许加载状态使用循环 shimmer；普通图标、卡片和空状态不使用无限动画。
- 所有动效必须受 `prefers-reduced-motion: reduce` 约束，关闭动画和长过渡，不能影响布局、可点击区域或焦点状态。
- 不用动画掩盖慢接口、失败状态或权限不可用状态；加载、空、错误和无权限仍需明确文案。
- 自定义紧凑工具条、图标按钮和可展开摘要必须复用上述 motion token：点击提供短暂按压反馈，刷新只对刷新指示器显示有限状态反馈，展开使用 panel/popover 级过渡。`hover`/`focus` 的位移在减少动态模式下必须关闭，且 hover 不能是唯一的内容或操作入口。

### 手机触控手势与 PWA 独立壳层

移动端网页与 PWA 独立窗口体验统一收敛在 `@trada/ui` 共享底座与 `frontend/apps/platform/static/` 静态壳层，不在各子应用业务代码中重复实现：

- **底部弹层跟手下拉收起**：`Drawer`（`side="bottom"` 或 `mobilePlacement="bottom"`）、`Modal`（`mobilePresentation="sheet"`）与 `FloatingPopover`（`mobileSheet`）共用 `useBottomSheetDrag`。在顶部拖拽条与标题区下拉时 1:1 跟手位移并按距离渐淡遮罩；上拉提供橡皮筋阻力；达到距离或速度阈值后收起，未达阈值时按 `--trada-motion-ease-spring` 临界阻尼回弹；受 `closeOnBackdrop` 与 `prefers-reduced-motion: reduce` 约束。
- **下拉刷新与轻扫通知**：`installMobileRefresh` 采用橡皮筋阻尼位移曲线与蓄力旋转进度环，保留 `trada:before-page-refresh` 未保存草稿保护；顶部非加载态 Toast 支持向上轻扫关闭与临界阻尼回弹。
- **横向溢出渐隐提示**：`WorkspaceTabsPage`、`DocumentTabsBar` 与 `SegmentedControl` 在内容横向溢出时依据滚动边界自动呈现左右 `mask-image` 渐隐遮罩并随选中项自动滚入可视区。
- **克制触感反馈**：`Switch` 拨动、`CopyButton` 复制成功、`HoldConfirmButton` 蓄满、`NumericControl` 步进器触碰上下限、下拉刷新蓄满以及底部弹层/Toast 手势收起，在支持 `navigator.vibrate` 且未启用减少动态偏好的设备上触发极轻微震动，在不支持设备（如 iOS Safari 与桌面端）静默降级。
- **移动端输入法、软键盘避让与原件触控缩放**：`Field`、`SearchField`、`NumericControl`、`DateInput`、`MonthInput` 与 `InlineEdit` 提供准确的 `inputMode`/`enterKeyHint`；窄屏及粗指针设备（含浮层内输入框与原位编辑）统一保持 ≥ `16px` 防止 iOS 自动放大；底栏交付坞、底部弹层、浮动提示条与顶部 Toast 联动 `--trada-viewport-top`/`--trada-viewport-bottom` 避让软键盘；`@trada/ui/evidence` 提供 `useDocumentTouchZoom` 支持原件预览双指缩放、放大态单指平移与双击切换缩放。
- **全站 PWA 入口与状态栏联动**：`/trada/` 总入口声明 `/trada/manifest.webmanifest`（使用 Trada 总标及各子应用专属图标 `shortcuts`），全部运行中子应用入口页各自声明独立 `./assets/manifest.json`、自适应全出血 `maskable` 图标（`./assets/install-192.png` / `install-512.png`）与 `/trada/install.js`（子应用仅注册 `/trada/service-worker.js`）；`ThemeProvider` 切换四套品牌色与深浅模式时实时同步 `<meta name="theme-color">`；`service-worker.js` 严格禁止缓存任何鉴权页面、API 响应或业务数据。

### z-index 叠放阶梯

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
- 护栏：`trada/design-system/test/token-contract.test.mjs` 锁定完整阶梯，`trada/design-system/test/ui-unification-layout.test.mjs` 保持普通 modal < popover 的交互顺序。

### 定制滚动条

- 全站及内部浮层统一使用 `@trada/ui/scrollArea` 的 `ScrollArea`（「贴边零压盖 + 常态纤细 `4px`、悬停/拖拽变宽 `8px`」定制滚动条）。内容继续使用浏览器可靠的滚动机制，但可见轨道、滑块、角落、拖动与键盘交互全部由 Trada 控件绘制；业务应用不得自行复制滚动条 JSX、监听器或计时器，也禁止裸露原生溢出滚动条。
- `ScrollArea` 在滚动、指针移动、键盘聚焦或拖动时显示控件；停止交互 `800ms` 后自动淡出，并暴露横向滚动边缘属性（`data-can-scroll-x`、`data-scrolled-x`、`data-scrolled-x-end`）驱动冻结首列阴影与溢出渐隐。拖动滑块、点击轨道、方向键、Page Up/Down、Home/End 均须可用；`prefers-reduced-motion` 下取消可感知的淡入淡出。
- 控件内部隐藏原生滚动条的规则只允许位于共享 `styles/base.css`（由 `foundation.css` 兼容加载），可见控件样式只允许位于共享 `components.css`。滚动条尺寸、轨道、滑块、悬停态和角落颜色只由 `--trada-scrollbar-*` token 维护。全部运行 App 不得声明 `scrollbar-width`、`scrollbar-color` 或 `::-webkit-scrollbar`，不得局部隐藏、变细、换色或另造滚动条。
- 壳层主区、侧栏、移动导航、通用 Modal/Drawer、浮层、业务 Tab、表格和长列表统一由 `ScrollArea` 承载。绕过 AppShell 的嵌入页也必须提供受视口约束的共享主滚动区，长表不能回落到 document 原生滚动。原生多行编辑器使用 `TextAreaField`；需要保留原生事件、ref 或纸内尺寸的调用使用 `TextAreaControl`。其 viewport 就是 textarea 本体，保留选区、输入法、键盘滚动及原有 resize 约束；滑块不额外占用 Tab 停靠点。
- 普通 viewport 不创建 inline-size 尺寸隔离，避免紧凑控件或纸张预览的固有宽度被压缩；交互表格的尺寸容器由 `.table-viewport` 显式提供。
- 下拉选择器超过 7 个选项时自动开启中英文与拼音首字母/全拼快查（少量选项直接展开无冗余滚动条），搜索只过滤显示、不改变选中值和业务排序；方向键及 Home/End 移动后，焦点项必须在可见滚动范围内。
- 业务组件继续按自身布局需要声明 `overflow-x`、`overflow-y`、`overflow: auto/scroll`、最大高度、overscroll 和 `scrollbar-gutter`；这些只决定滚动行为，不取得滚动条视觉所有权。任何新增或迁移滚动面都必须通过 `scrollbar-theme.test.mjs` 与 `scroll-area.test.mjs`。

## 共享组件使用规则

### 共享组件库

平台 UI 基元统一收口到 `@trada/ui`，**全部运行应用都必须共用同一份实现**，未来新软件也从这里取用，不在各应用内重复造同名组件或同名 CSS。完整导出与真实消费者以 [catalog.json](../../trada/design-system/catalog.json) 和[组件库 README](../../trada/design-system/README.md) 为准，当前允许的 seam 例外以「例外治理」为准：

- **上移到 `@trada/ui`（业务无关）**：
  - `@trada/ui/controls`：`Button`（`variant: primary | secondary | danger | danger-subtle | black`，默认 secondary 与 `type="button"`，图标走 `icon` 属性；可选 `loading` / `loadingLabel`、`progress` 进度环、`done` / `doneLabel` 完成勾态）、`HoldConfirmButton`（`900ms` 等高长按防误触确认）、`ButtonGroup`、`ButtonLink`（按钮外观的导航或下载链接）、`IconButton`（必填 `label` 自动补 `aria-label`/`title`，支持 `danger` 无框危险态）、`TextAction` / `TextActionLink`（表格与紧凑行内无框文字动作，支持 `danger` 与 `muted`）、`SegmentedControl`（单轨滑块切换器，内置方向键漫游与可选 `description` 浮层提示）、`CopyButton`（双层滚轮翻字与动态 `getValue`，配 `copyTextToClipboard`）、`InlineEdit`、`RollingNumber`。
  - `@trada/ui/form`：`Field`（支持 `labelVisibility="hidden"` 无可见标签 `sr-only` 形态，以及 `type="password"` 的 `revealable` 眨眼显隐与新密码 `showStrength` 强度条）、`DisplayField`、`SelectField`、`TextAreaField` / `TextAreaControl`、`DateInput`、`MonthInput`、`NumericField` / `NumericControl`（受控草稿态防 `"NaN"`、禁聚焦滚轮误改、粘贴清洗货币符号与逗号、支持 `prefix`/`suffix` 单位槽、`align` 与 `showStepper` 长按加速步进）、`FileInput`（支持 `variant="compact"` 行内触发）、`SearchField`（支持 `clearable`）、`CheckboxField`、`FormGrid`（`variant: default | compact | filters`、`<= 640px` 单列全宽自适应）、`FilterGrid`、`FormSummary`（`tone: plain | stats | errors`）、`FormActions`（`inline`）、`focusFirstInvalidField`。业务应用禁止直接渲染原生 `<select>`，共享库不提供 native select 兼容组件，也不得通过导入别名绕过。
  - `@trada/ui/choiceSelect`：`ChoiceSelectField`（带可见标签的单选/多选，`SelectField` 基于它）与 `ChoiceSelectControl`（无可见标签的紧凑形态）。业务顺序不能重排时设置 `sortOptions={false}`，长选项设置 `wrapOptionLabels`，完整内容不得用省略号隐藏。
  - `@trada/ui/checkbox`：所有 checkbox 式布尔、权限、行选择和批量选择统一使用 `Checkbox` 或 `CheckboxField`；switch 式开关统一使用 `Switch` 或 `SwitchField`。业务 App 与共享 UI 都不得渲染 `<input type="checkbox">`、以 `createElement` / `document.createElement` 构造 checkbox，或用 `input[type="checkbox"]` 编写视觉样式。应用本地 CSS 只可安排共享控件在业务布局中的位置，不能重建 checkbox/switch 的视觉、状态或焦点样式。
  - `@trada/ui/radio`：`RadioGroup`（见「选择控件与表单字段」）。
  - `@trada/ui/workspaceTabs`：`WorkspaceTabsPage`（`variant="default" | "document"`）与 `DocumentTabsBar`（多单据开合标签栏，支持 `pinned`、`closable`、`dirty` 圆点、`onCloseTab` 与 `onAddTab`；URL 与业务生命周期由调用方负责）。
  - `@trada/ui/syncStatus`：`SyncStatusBar` / `SyncStatusReadout` / `FeishuMark`；规则见「数据时效与同步状态」。
  - `@trada/ui/deletionNotices`：`DeletionNoticeCenter` 是非阻断资料变更入口，只管列表呈现、用户切换清空、焦点刷新、新增未读单次钟摆轻晃和 30–60 秒轮询；读取、已知晓和恢复回调及权限由调用方持有，恢复需二次确认。
  - `@trada/ui/layout`：`Stack`（`compact`）、`PageActions`、`RowActions`、`TableActions`、`ChipList` / `Chip`。
  - `@trada/ui/table`：全站统一底层 `DataTable`、`MatrixTable`、`TableColumnSettings`、`TableControlSummary`、`TableEmptyState`、`DataTableColumnGroup`（自动计算可读最小宽度 `--trada-data-table-auto-min-width`，可选 `stickyFirstColumn` 与列级 `minWidth`）、`DATA_TABLE_COLUMN_WIDTHS_REM`、`computeDataTableMinWidth`、`TableToolbar`、`TableColumnFilter`（窄屏默认 `mobileSheet` 底部筛选弹层）、`TableFilterHeader` / `TableFilterOptions` / `TableFilterDateRange` / `TableFilterNumber` / `TableFilterText`、`TableSortHeader`、`TruncatedCell`、`resolveGridKeyAction`；不承载业务查询、筛选/排序状态持久化或权限。
  - `@trada/ui/surfaces`：`Page`（**所有应用页头和页面纵向节奏的唯一来源**，见「页头」）、`Section`（>=2 个相关面板的外部分组标题唯一模式）、`Panel` / `CollapsiblePanel`（支持 `tone="attention"` 表达待处理状态，`className` 仅放业务布局，支持可选 `id`、`ref` 与具名区域 `aria-labelledby`）、`HelpTip`、`Modal` / `ModalActions` / `ConfirmDialog`（支持 `confirmMode="hold"`） / `useConfirmDialog` / `Drawer`（支持 `side: 'right' | 'left' | 'bottom'`、可选 `maxHeight` 与 `mobilePlacement: 'bottom' | 'side'`，默认 `<= 767px` 自动转底部抽屉；复杂表单 `Modal` 通过 `mobilePresentation="sheet"` 在 `<= 767px` 转为带安全区留白的底部抽屉）。通用确认/编辑弹窗一律走共享 `Modal`，通用侧滑详情走共享 Portal `Drawer`；禁止手写 dialog 或调用 `window.confirm`（仅浏览器同步离页 `beforeunload` 允许原生确认）。共享 Modal/Drawer 负责可见性过滤后的初始聚焦、Tab 焦点约束、允许时 Escape 或点击遮罩关闭及焦点恢复；隐藏关闭按钮的不可关闭状态默认同时禁用 Escape 与遮罩关闭。业务专用预览弹窗按「业务专用预览弹窗」执行；页内画布工作区（如 Seal PDF 用印画布）不是弹窗，不适用本条。
  - `@trada/ui/shell`：`AppShell`（侧栏折叠态即时右侧 Tooltip）、`AppSwitchMenu`、`SidebarCollapseButton`、`SidebarNavGroup` / `SidebarFolioGroup`、`SidebarUserMenu`、`SidebarReleaseVersion`、`OnlinePresence`、移动菜单动作、`ReadOnlyPreviewBoundary` 与 `PermissionDebugFloatingNotice`（只读模拟提示条）。
  - `@trada/ui/states`：`LoadingState` / `FullscreenState`（支持四类纯 CSS 语义加载 `motif: 'ring' | 'document' | 'sync' | 'stack'`）、`EmptyState` / `ErrorState` / `SuccessState`、`StatusBadge` / `MicroStatus`（默认无外框零圆点微符号 `indicator="icon"`，支持 `blocker` 极淡底色）、`InlineStatus`（固定高度原位 `idle | saving | saved | error` 状态槽）、`PermissionGate`（前端隐藏不替代后端鉴权）。
  - `@trada/ui/floating`：`FloatingPopover`（自动计算 `--trada-floating-available-height` 防裁切，支持 `mobileSheet`）、`FloatingToolbar`、`FloatingAction`、`FloatingInteractionScope`、`OverlayLayerScope`、`useFloatingLayerPosition`、`useFloatingPresence`、`useMenuKeyboardNavigation`、`useBottomSheetDrag`、`isComposingEvent`（含 macOS Safari 中文输入法 `keyCode === 229` 守卫）。
  - `@trada/ui/toast`：`ToastProvider` / `createToastDispatcher`（全部 `runtimeEnabled` 应用唯一的瞬时通知队列、视口、层级、轻扫关闭与生命周期实现）。
  - `@trada/ui/format`：数字、金额、数量、百分比与日期时间的纯函数格式化（见「数字金额与日期时间展示」）。
  - `@trada/ui/evidence`、`@trada/ui/dynamicSummary`、`@trada/ui/pendingCount`、`@trada/ui/sessionGuard`、`@trada/ui/authScreens`（`PassAuthRedirectScreen` / `AccessDeniedScreen` / `SessionExpiredDialog`）、`@trada/ui/scrollArea`、`@trada/ui/theme`、`@trada/ui/motion`、`@trada/ui/appSwitch`、`@trada/ui/chunkPreload`、`@trada/ui/patternCheck`：见对应章节与 `catalog.json`。
  - 基础 CSS：`@trada/ui/styles.css`（聚合 typography → tokens → base → authentication → inputs → components → shell）。各应用入口先引入 `@trada/ui/motion.css`，再 `@import '@trada/ui/styles.css'`（及 `@trada/ui/toast.css`），最后叠加本应用样式。
- **保留各应用本地与跨应用业务集成（业务相关）**：Stoka 的 `TableSystem` 薄封装、覆盖率组件与矩阵工作台业务样式；FormDesk 与 Pacta 共用的 `frontend/integrations/logisticsDocumentPreview` / `logisticsDraftWorkbench` 单据预览与同源制单台；Pacta 与 Richer 共用的 `frontend/integrations/contractEntry` 合同录入编辑器；Folio 与消费端共用的 `frontend/integrations/folioCatalog`。各应用的侧栏导航分组内容因业务模型不同而各自维护，壳层 chrome 统一走共享组件。

页面层不在自己代码里手写 `primary-button`、`form-grid`、`row-actions` 等控件 class，统一用上述共享组件。全库 `ui-unification-guards.test.mjs`、`ui-unification-controls.test.mjs`、`ui-unification-layout.test.mjs` 按 manifest 动态扫描全部运行应用及共享 UI，锁定不使用原生 `select`、native checkbox 或裸 `textarea`；Stoka 通过 `frontend/apps/stoka/src/components/Primitives.ts` re-export 共享基元，其余应用直接从 `@trada/ui/*` 取用。

### 共享模块与产品动作边界

- 公开入口、导出成员、内部模块层级和真实消费者登记于 [`catalog.json`](../../trada/design-system/catalog.json)。新增/调整模块时同步目录；AST 门禁校验实际依赖，目录文字不代替运行证据。
- 飞书账号个人绑定入口由 `frontend/integrations/feishuIdentity` 在 App 根部装配，通过 `SidebarUserMenu.productActions` 和 `AppShell.mobile.productActions` 注入。共享 UI 不调用业务 API，不持有连接能力、绑定状态机或业务权限；只读模拟屏蔽和异步请求生命周期由产品集成负责。
- 清单搜索需要显式清除操作时启用 `SearchField clearable`。清除只发出空查询并将焦点归还输入，筛选语义、分区状态与 URL 由 App 持有；不能用该操作提交表单或清除其他分区的查询。
- 异步写入使用共享 `Button loading`（或 `progress` / `done`）表达进度，提交函数仍检查保存状态；失败保留草稿，未知结果不得当作成功。弹窗底部保存按钮在表单外时，通过 `form` 和唯一表单 `id` 关联，使用 `type="submit"` 与单一 `onSubmit` 路径，保证多输入表单 Enter 可用。
- 字段错误与说明使用 `Field` / `TextAreaField` / `SelectField` 的 `error` / `description`，上传错误使用 `FileInput error`。共享层负责真实焦点目标的 ARIA 关联；校验规则、时机、首错定位和业务请求归 App。
- 普通清单工具条使用 `@trada/ui/table` 的 `TableToolbar`，由 App 传入已授权结果数量及一次性原子 reset 回调（筛选重置文案统一为「清除筛选」）；支持单轨 `activeFilters` 已选筛选胶囊（超宽自动收拢为 `+N` 浮层，严禁换行或新增第二排筛选栏）与 `batchSelection` 同轨覆盖式批量操作栏（`Esc` 取消选择，零高度跳动）；列头筛选与排序分别使用 `TableColumnFilter` / `TableFilterHeader`、`TableFilterOptions`、`TableFilterDateRange`、`TableFilterNumber`、`TableFilterText`、`TableSortHeader`（`asc -> desc -> none` 三态排序），单行省略按需提示使用 `TruncatedCell`，矩阵键盘协议使用 `resolveGridKeyAction` 与 `.trada-cell-wash`；不能让共享组件接管 URL、查询、排序、分页或业务范围。
- 原件上的可激活关联使用 `@trada/ui/evidence` 的 `EvidenceMarker`（支持 `tone: 'neutral' | 'match' | 'warning' | 'conflict'` 语义分级与非色彩角标图标）、`FieldProvenance`（真实来源标签与原文片段/定位/恢复原值浮层，严禁编造百分比置信度）、`DocumentViewportToolbar`（32px 单轨页码、缩放、适应宽度与异常项快跳）与 `useEvidenceSync`（仅滚动预览内部容器，禁用整页 `scrollIntoView`）。坐标、页码、可信度、唯一匹配和保存语义归 App。跳转只改变定位或焦点，不得暗中写入业务值。示例见[组件反馈与证据使用说明](component-feedback-and-evidence.md)。
- 历史选择器重绘的未迁移范围由 `test/fixtures/shared-choice-legacy-overrides.json` 精确冻结到文件、选择器、媒体条件、属性和值，并注明 owner 和退出条件。它是待消除债务，不构成新的样式许可；新增、扩大或失效登记均由所有权门禁拒绝。

### 按钮语义位置与分组

- **五级按钮形态与分工**：
  1. **实心主按钮**（`Button variant="primary"`）：实心品牌色填充，每语义区块最多 1 个，用于当前主提交/主新建/主交付动作。
  2. **等高轻底/极细浅边次按钮**（`Button variant="secondary"`）：与主按钮等高（`--trada-control-height`），无厚重投影，用于并列常规动作。
  3. **危险按钮**（`Button variant="danger-subtle"` / `variant="danger"`）：常态入口使用无框浅红字（`variant="danger-subtle"`），与常用新建/编辑分区放置；二次确认框（`ConfirmDialog` 等）内的最终破坏性确认按钮使用实心红（`variant="danger"`）；中高危批量或不可逆破坏性动作优先复用长按防误触原语 `HoldConfirmButton` 或 `ConfirmDialog confirmMode="hold"`。
  4. **行内无框纯文字动作**（`TextAction` / `TextActionLink`，支持 `muted` 与 `danger`）：彻底去框，用于表格行与紧凑列表；在密集数据表（`.trada-data-table`）与树状行级次要操作中，细指针桌面端默认静默隐藏、行 `:hover` / `:focus-within` 时显现并保留占位，触屏/粗指针常驻可见。
  5. **无框纯图标钮与分段切换条**（`IconButton` 支持 `danger`、`SegmentedControl`）：去外框，仅悬停/选中态呈现浅底色层次。
- 删除、永久移除等破坏性动作，从入口到最终确认都必须声明危险语义：常态标准入口用 `Button variant="danger-subtle"`（或特定底部管理区 `danger`），确认弹窗内用 `Button variant="danger"`，表格内紧凑动作用 `TextAction danger`，画布工具条与紧凑列表内仅图标的删除动作用 `IconButton danger`（`label` 必须写「删除 + 对象」如「删除图层」，图标用 `Trash2`，消费共享 `.icon-button--danger`）；菜单项使用共享危险项样式。沿用共享红色 token，不能只在确认弹窗变红，不得用业务 CSS 手写红色，也不得给 `Button` 塞 `sr-only` 文字冒充图标钮。保留“删除 + 对象”文案和删除图标，颜色不能是唯一提示。取消、关闭、清除筛选和退出登录不归为删除。
- 详情头部放当前对象的常用新建、编辑动作；低频的集团/业务项目/整条记录删除放详情底部的独立管理操作区，或“更多操作”菜单的危险分组。不得把删除插在新建与编辑之间，也不得把整个父对象的删除混进子记录工具条。
- 同一标准操作区统一使用 `Button`，由共享 `--trada-control-height` 控制高度；不得混用紧凑 `TextAction` 制造一大一小的相邻按钮，不得单独覆盖字号、padding 或高度。表格行内才使用紧凑 `TextAction` / `TableActions`。
- **表格单元格禁止带「查看」文案的标签按钮**：进入详情/编辑应优先整行点击、`TextAction`/`TextActionLink` 或行尾 `IconButton`（必填 `label`）；操作列只用「编辑 / 删除」等不会折行的紧凑文字动作，同一格不得堆叠多个会换行的标签按钮。修订内容展开等非表格单元格文案（如「查看内容」）不在此禁。
- **密集列表与树状视图行级次要按钮按意图显隐**：低频行级次要操作在细指针桌面端默认静默隐藏，仅在鼠标移入该行（`:hover`）或键盘焦点进入该行（`:focus-within`）时显现，且须保留占位（通过透明度与指针事件控制）避免行高或列宽抖动；在触屏或粗指针设备（`@media (hover: none), (pointer: coarse)`）及窄屏下保持常驻可见且可达点按，确保悬停绝不是唯一入口。关键状态标识、主待办 CTA 与阻断提示保持常驻可见。
- 页头、详情和面板的按钮组使用共享 `PageActions`（组内间距 `10px`，末端对齐、整项换行）；表格行使用 `TableActions`，确认弹窗使用 `ModalActions`。禁止用只有名字却没有布局定义的业务 class 代替操作组。独立底部管理操作区与内容至少隔开 `16px`，可用分隔线区分；窄屏整组换行，不压缩按钮或拆字。
- 危险入口仍须遵守权限、关联阻断和确认规则；本规范只规定呈现，不能通过红色样式替代后端鉴权或删除前确认。清除筛选、重置裁剪等可恢复视图操作保持中性；重置账号密码会失效旧凭据，使用危险语义。
- 护栏 `trada/design-system/test/button-policy.test.mjs` 按 manifest 扫描全部运行应用的共享按钮（`Button`、`TextAction`、`IconButton`）：检查删除/移除/解除文案、`Trash2` 图标及共享操作组混用标准/紧凑按钮；支持导入别名。动态文案、自定义菜单、位置与实际 CSS 尺寸仍须应用回归和浏览器检查。

### 无外框微符号状态与全站圆点收口

- 全站业务状态统一使用无外框零圆点的纤细线性微符号 + 语义纯文字（`@trada/ui/states` 的 `StatusBadge` / `MicroStatus`，默认 `indicator="icon"`），淘汰带点胶囊/小方框；仅严重阻断态允许通过 `blocker` 属性衬无边极淡底色。
- 全站仅保留两处圆点指示：① 侧栏底栏「N 人在线」总入口（展开列表内部不再逐行加圆点）；② 单软件多单据标签栏内的「未保存草稿」提示点（`.trada-workspace-tabs__dirty`）。其余摘要卡、横幅、同步条、权限矩阵与个人菜单均不放置装饰圆点。

### 高频微交互与语义加载原语

- **原位复制翻字与动态取值**：`@trada/ui/controls` `CopyButton` 支持静态 `value` 或动态 `getValue`（同时导出 `copyTextToClipboard` 共享剪贴板回退），复制成功触发双层垂直滚轮翻字、描边对勾、`triggerHaptic('confirm')` 与 `aria-live="polite"`；禁止各 App 手写 `navigator.clipboard.writeText` 叠加全局 Toast。
- **长按防误触确认**：`@trada/ui/controls` `HoldConfirmButton` 与 `@trada/ui/surfaces` `ConfirmDialog`（可选 `confirmMode="hold"`，默认 `'click'` 向后兼容）提供 `900ms` 线性蓄力确认，严格保持 `--trada-control-height` 等高按钮几何不收缩变形，支持鼠标左键、触屏与键盘按住 `Space`/`Enter`，轻点不足 `240ms` 原位提示「按住以确认」并通过 `aria-live` 播报。
- **四类语义加载与按钮进度环**：`@trada/ui/states` `LoadingState` 与 `FullscreenState` 支持可选 `motif?: 'ring' | 'document' | 'sync' | 'stack'`（默认 `'ring'` 潮环，`'document'` 用于票据/PDF/AI 识别，`'sync'` 用于飞书与跨系统同步，`'stack'` 用于批量打包/矩阵重算），纯 CSS 驱动、颜色继承受控品牌令牌，并在 `prefers-reduced-motion: reduce` 下展示清晰静止几何图形；`@trada/ui/controls` `Button` 支持可选 `progress`（`0–100` 内嵌 `14px` 进度环）与 `done` / `doneLabel`（完成对勾态），全程保持按钮宽度不跳动。
- **墨滴开关与长按加速步进**：`@trada/ui/checkbox` `Switch` 采用滑块圆心品牌色 `clip-path: circle()` 双向铺展（无轨道外飞溅墨点）；`@trada/ui/form` `NumericControl` 在 `showStepper` 下支持按住 `420ms` 后指数加速连发步进并在触界时自动停步轻抖。
- **密码眨眼显隐、新密码强度与克制微反馈**：`@trada/ui/form` `Field type="password"` 支持可选 `revealable`（斜线收放眨眼显隐）与 `showStrength`（仅用于设置新密码的四段 `3px` 语义强度条，登录框与密钥框不开启）；`focusFirstInvalidField` 定位首错字段时触发单次 `±4px` 阻尼轻抖；`DeletionNoticeCenter` 在未读数新增时触发单次钟摆轻晃（绝不无限循环）；`RadioGroup` 保持平滑选中落点且不叠加额外圆点角标。全部微交互在 `prefers-reduced-motion: reduce` 下静默降级。

### 按钮与动作选择矩阵

| 组件 | 使用场景 | 不用于 |
| --- | --- | --- |
| `Button variant="primary"` | 当前操作区里完成任务的唯一主动作：保存、提交、确认、工具条主新建、交付坞主导出 | 取消、关闭、筛选、次要导航、同区放 2 个及以上 primary |
| `Button`（默认 `secondary`） | 同一区域的其它标准动作：取消、返回编辑、刷新、非主任务的导入导出 | 密集表格行内 |
| `Button variant="danger-subtle"` | 常态标准破坏性动作入口（无框浅红字，与新建/编辑分区放置） | 二次确认框内的最终确认主按钮 |
| `Button variant="danger"` | 二次确认弹窗（`ConfirmDialog` 等）内的最终破坏性确认主按钮 | 清除筛选、重置视图等可恢复操作 |
| `HoldConfirmButton` / `ConfirmDialog confirmMode="hold"` | 中高危批量或不可逆破坏性动作（`900ms` 等高长按蓄力防误触） | 普通高频无损保存 |
| `Button variant="black"` | 历史遗留无业务调用，新代码不使用。退役条件：核实仍无调用后从 `ButtonVariant` 删除 | — |
| `TextAction` / `TextActionLink` | 表格行、紧凑列表行内的无框文字动作（删除加 `danger`，弱化次要加 `muted`） | 页头、面板头、弹窗底部的标准操作区 |
| `IconButton` | 有通用图标语义的动作：折叠、关闭、更多、行尾进详情、画布纯图标操作（删除加 `danger`）；必传 `label` | 没有通用图标语义的业务动作（应当用文字） |
| `ButtonLink` | 外观是按钮、行为是导航或直链下载（有 `href`，可在新标签打开） | 触发写入、打开弹窗 |
| `CopyButton` | 原位一键复制（支持静态 `value` 或动态 `getValue`） | 复制以外的反馈 |

- **数量**：每个操作区（一个 `PageActions`、一个 `Panel` 头部动作组、一个 `ModalActions`、一个底栏交付坞右侧动作组）最多一个 `primary`；纯查看页面可以没有。需要两个同等重要的动作时，应拆成两步或两个区域。
- **顺序**：操作组末端对齐，从左到右为「次要 → 主要」，主动作放在最右。`ModalActions` 固定为「取消 / 返回（secondary）… 主动作（primary 或 danger）」。同级次要动作超过 3 个时，把低频动作收进 `FloatingPopover` 菜单模式的「更多」，不并排堆按钮。
- **文案与进度**：使用动词或「动词 + 对象」的短句；上下文已唯一时可只写动词（「保存」）。异步写入用 `loading` / `loadingLabel` / `progress` / `done`，不另造禁用态文案。

### 选择控件与表单字段

| 场景 | 组件 |
| --- | --- |
| 单选；选项来自业务资料、数量不定或超过 5 项；有可见标签（表单、`FilterGrid` 筛选区） | `SelectField` |
| 同上，但没有可见标签（表格单元格、工具条纯筛选） | `ChoiceSelectControl`（传 `ariaLabel`） |
| 多选；选项来自业务资料或超过 6 项；有可见标签 | `ChoiceSelectField allowMultiSelect` |
| 多选；没有可见标签（工具条） | `ChoiceSelectControl allowMultiSelect` |
| 表格列头筛选 | `TableFilterOptions` / `TableFilterNumber` / `TableFilterDateRange` / `TableFilterText` |
| 2–5 个互斥选项，每项需要说明或元信息，用户比较后再选 | `RadioGroup` |
| 2–4 个互斥的视图模式或展示口径，标签简短，切换即生效、不提交业务数据 | `@trada/ui/controls` 的 `SegmentedControl`（`mode="group"`）；切换完整子工作区用 `WorkspaceTabsPage` |
| 单个布尔值随表单「保存」一起提交；行选择、批量选择、权限勾选；6 项以内需要全部可见的多选 | `Checkbox` / `CheckboxField` |
| 单个布尔值切换后立即生效（启用/停用、视图开关），不需要另点保存 | `Switch` / `SwitchField` |
| 由上下文带出、此处不能修改的值 | `DisplayField` |

- 判断顺序：先看能否在此处修改（不能 → `DisplayField`），再看单选还是多选，然后看选项数量和来源，最后看有没有可见标签。
- `SegmentedControl` 超过 4 项，或标签需要换行、需要省略号时，改用 `SelectField` / `ChoiceSelectControl`。
- `Switch` 不用于需要随表单保存的值；`Checkbox` 不用于点了立即产生副作用的场景。
- 默认值只来自业务契约；契约没有默认值的必选项不预选。
- **派生与预选引用**：由已选项目自动带出、或由当前页面上下文预选且不可在此处改写的值，必须使用 `DisplayField` 展示标签和值；它不是禁用输入框，不能使用 `Field` + 空 `onChange` + `disabled` 伪装。值尚可由用户选择或重选时，继续使用 `SelectField`；`DisplayField` 不承载业务对象、权限或计算规则，只接收调用方提供的展示值。
- **下拉内新增**：凡选项来自当前 App 可由用户维护的业务资料（例如往来主体、产品、报销分类、计量/包装单位），下拉弹层底部必须通过共享 `createAction` 显示完整短句 `＋ 新增…`，并打开真实、可保存且有权限校验的新增流程。禁止把新增编码成伪选项值，禁止在字段外侧并排放置“＋”，保存成功后应刷新选项并自动选中新记录。
- **不提供新增的边界**：固定枚举（状态、方向、币种、含税/不含税、系统身份）、筛选器、只读历史引用、权限目录、外部系统同步选项，以及当前用户无创建权限的数据源，不显示装饰性或不可用的“＋”。如果新增动作属于另一个 App，使用明确的导航动作，不在当前表单伪造本地新增。
- **无可见标签的输入**：字段名/内容对齐的编辑行和表格单元格里，如果文本、数值或多行输入不需要可见标签，必须使用共享控件的无标签形态：数值用 `NumericControl ariaLabel`，多行用 `TextAreaControl aria-label`，单行文本用 `Field labelVisibility="hidden"`（以共享 `sr-only` 渲染标签，仍保留 `label` 关联与错误 ARIA；单行工具条搜索用 `SearchField`，横栏禁放 `Field`，见「工具条与筛选横栏」）。业务 CSS 不得通过 `.field > span`、`.choice-select-trigger > span` 等共享内部结构选择器隐藏标签或改写控件内部结构；共享能力未提供的形态，先在 `@trada/ui` 补能力，不在应用本地绕过。
- **可见单选选项**：`RadioGroup` 用于需同时展示说明的少量单选卡片；长业务列表仍使用 `SelectField`。`options` 提供 `value`、`label`、`description`、`meta` 和 `disabled`；可选 `groups` 通过 `key`、`label` 和 `values` 对选项分组，空组不显示，遗漏的选项仍保留；整个控件仍是一个单选组，方向键、Home/End 与单一 Tab 停靠点由共享层负责并可跨分类移动。组件样例维护在 Stoka `ComponentDemoPage`，新增共享控件时同步补充样例；示例文案仅用于组件演示，不加入业务页面说明。

### 日期与月份选择

- 日期使用 `Field type="date"` / `DateInput`；按月范围使用 `Field type="month"` / `MonthInput`。共享字段负责将两种类型转为项目日历，不得透传系统原生日期或月份选择器。月份始终保存 `YYYY-MM`，不得为了复用按日日历添加虚构的日期。
- `MonthInput` 的长期消费者包括 Richer 的经营分析和 Stoka 的计划分析。共享不变量仅为年月选择、键盘跨年移动、禁用/只读、浮层与焦点恢复；财务周期、计划区间、权限及 API 均由应用维护。删除任一应用不影响另一方或共享控件。

### 数字金额与日期时间展示

适用于全部运行应用的屏幕 UI。口径归属：小数位、单位、币种、时区、舍入方式、是否可加总由 App 的业务契约（后端字段定义）决定，并登记在 `docs/domain/<app>-rules.md` 的「UI 规范适配」；共享层只按传入口径渲染，不推断、不换算、不补零值。

| 类型 | 写法 | 千分位 | 小数位 | 示例 |
| --- | --- | --- | --- | --- |
| 金额 | 数字 + ISO 币种 | 是 | 由币种/契约定，默认 2 位；同列固定位数，不去尾零；单价等“每单位”金额最少 2 位、最多 4 位 | 列头「金额（CNY）」+ 单元格 `1,234.50`；混币种单元格 `1,234.50 USD` |
| 数量 | 数字 + 单位 | 是 | 由契约定（如吨 3 位）；同列固定位数；正文和卡片可去尾零 | 列头「数量（吨）」+ `12.500`；卡片 `12.5 吨` |
| 计数 | 整数 + 量词 | 是 | 0 | `1,024 条` |
| 百分比 | 数字紧贴 `%` | 否 | 由契约定，默认 1 位；同列固定 | `12.5%` |
| 日期 / 月份 | `YYYY-MM-DD` / `YYYY-MM` | — | — | `2026-11-29` |
| 日期时间 | `YYYY-MM-DD HH:mm`，24 小时制；秒只用于审计和日志 | — | — | `2026-11-29 09:05` |
| 编码、年份、单号、电话、税号 | 原样 | 否 | — | `2026`、`FC-000123` |

- **千分位**：金额、数量、计数绝对值 ≥ 1000 时一律用半角逗号分组；编码、年份、单号、电话、税号、版本号不分组。编辑态输入框不强制分组，粘贴清洗由 `NumericField` / `NumericControl` 负责。
- **负数**：在最前面加半角减号 `-`，位于币种符号之前（`-1,234.50`、`-¥1,234.50`），不用会计括号；取整后为 0 的值显示 `0` / `0.00`，不显示 `-0.00`。只有当负值代表业务风险或损失（亏损、毛利为负、库存为负、计划差异不足）时，才使用 `--color-danger` 文字色，并且必须同时保留负号或业务方向文字（如「缺 12 吨」「超发 5 箱」），颜色不能是唯一提示；退款、减项、冲销等正常负值保持正文色。禁止硬编码色值或 fallback 色。
- **币种**：使用 ISO 4217 三字码。单一币种的表格或摘要卡，把币种写在列头或标签（「金额（CNY）」），单元格只放数字；同一列可能混币种时，每格后缀币种码（`1,234.50 USD`）。不使用 `$` 等有歧义的符号。只处理人民币的 App 可以用 `¥` 前缀，但须在 App 规则文档登记。币种缺失时显示 `—` 或「币种待补」，**严禁静默默认回退 `CNY` 或任何币种**。跨币种不相加、不比较毛利率，合计按币种分行；需要总括时写「多币种，不可汇总」。没有经批准的汇率策略时不做折算。
- **单位**：表格里单位放列头，单元格数值优先；正文和卡片里数字与单位、量词之间留一个空格（`12.5 吨`、`共 3 条`），`%` 紧贴数字。输入字段的单位放在标签或 `NumericField` 的 `suffix` 二者之一，不重复写。单位取自业务记录，不使用主数据默认单位或推测单位。
- **对齐**：表格中的金额、数量、计数、百分比列，表头和单元格都右对齐，使用 `DataTable` 列 `numeric: true`、共享 `th/td[data-align="right"]` 或 `.trada-data-table__cell--numeric`；文本、状态、日期左对齐。列宽使用 `amount` / `quantity` 语义。表单数值输入用 `NumericField` / `NumericControl`，在表格行内编辑或需要与数值列对齐时传 `align="right"`，独立表单保持默认对齐。摘要卡（`DynamicSummary`）的主数字字体和对齐由共享样式负责，App 不覆盖。金额不得与名称、编号叠放在同一单元格充当身份列。
- **等宽数字**：`@trada/ui` 已在 `:root` 全局开启 `tabular-nums`，数值输入、表格合计、摘要卡使用 `--font-numeric`。App 不关闭 `tabular-nums`，也不重复声明数字字体栈。
- **合计行**：只对可加总列合计，按当前已筛选的可见行计算，放在 `tfoot`（共享样式）；不可加总列（单价、百分比、日期、状态）显示 `—`。比率用合计后的分子和分母重新计算，不对百分比求和或求平均。只累加同一口径字段，不得逐行在不同口径之间回退取值后相加。去重口径由 App 定义并写在列说明里。各项取整后的和与合计可能差一个最小单位，不得为“对平”去改合计。
- **缺失值**：未知、缺失、无法解析或无权读取的值，统一显示 `—`（U+2014，与 `DisplayField` 默认 `emptyText` 一致），不用 `-`、空串或 `0`；用户可以采取行动时，改用业务状态文字（「待补充」「待确认」「待配置」）；分母为 0 或不可比的比率显示「不适用」。真实的零必须来自数据，才显示为 `0` / `0.00`。展示层禁止 `Number(value ?? 0)` 这类兜底写法。
- **精度与计算**：金额和数量按后端返回的十进制字符串或整数最小单位渲染，不经 JS `Number` 做加总或换算；合计、小计、比率优先由后端在未取整的精确值上计算并返回，前端确需合计时用 `toMinorUnits` 换成整数最小单位（`bigint`）相加。截断还是四舍五入由契约规定，展示层不得静默截断；内部计算精度不得直接展示。
- **日期时间**：显式指定时区 `Asia/Shanghai`（业务另有约定的除外），不依赖浏览器本地时区，不使用无参的 `toLocaleString()` / `toLocaleDateString()`、`dateStyle` 等随语言变化的格式，也禁止对带时区时间戳直接 `.slice(0, 10)` / `.slice(0, 19)` 截取 UTC 字符。默认不用 `/` 分隔（已登记的业务适配或单据排版除外）。纯日期字段（无时间）不做时区换算；只有业务字段本身是日期时才显示到日。按日分组、筛选的日期键须与展示使用同一时区。矩阵、窄列等空间受限场景可用 `MM-DD` 短格式，但悬停或明细中必须能看到完整日期。同步时效的短写法沿用「数据时效与同步状态」。相对时间（「3 分钟前」）只用于通知和时效，不用于业务日期。
- **文档输出例外**：写入 PDF、Excel、飞书表单、实体打印单据的文字按目标格式契约生成，不受本节屏幕展示规则约束，但须在 App 规则文档登记。

**共享格式化入口 `@trada/ui/format`**（纯函数，不依赖 React，不含业务口径；owner `@trada/ui`；回归测试 `trada/design-system/test/format.test.mjs`）。各 App 不再保留私有的金额、数量、百分比或日期格式化副本，页面也不得零散调用 `toFixed` / `toLocaleString` 另起格式：

| 函数 | 用途 | 示例 |
| --- | --- | --- |
| `formatDecimal(v, { scale, trimZeros?, minScale?, grouping?, empty? })` | 通用十进制 | `formatDecimal('1234.5', { scale: 2 })` → `1,234.50` |
| `formatMoney(v, { currency, scale?, trimZeros?, minScale?, currencyDisplay?, empty? })` | 金额；`currency` 必传 ISO 三字码，缺失或非法时整格返回 `—`；`currencyDisplay` 为 `code`（默认）/ `symbol` / `none`（币种写在列头时） | `1,234.50 USD`；单价 `{ scale: 4, trimZeros: true, minScale: 2 }` |
| `formatQuantity(v, { scale, trimZeros?, minScale?, grouping?, unit?, empty? })` | 数量；表格单位写列头时不传 `unit` | `{ scale: 3, trimZeros: true, unit: '吨' }` → `12.5 吨` |
| `formatPercent(v, { scale, input: 'ratio' \| 'percent', trimZeros?, empty? })` | 百分比，不分千分位 | ratio `0.125` → `12.5%` |
| `isNegativeDecimal(v, scale?)` | 按展示取整判断是否为负，用于决定是否加危险色 | `-0.001` 在 `scale: 2` 下为 `false` |
| `toMinorUnits(v, scale)` | 转为整数最小单位（`bigint`）做精确合计；`bigint` 传回 `format*` 视为该 scale 的最小单位 | `formatMoney(12345n, { currency: 'CNY' })` → `123.45 CNY` |
| `formatDate(v, { timeZone, precision?, empty? })` | 日期 / 月份；纯日期串原样不换算 | `2026-11-29`、`2026-11` |
| `formatDateTime(v, { timeZone, seconds?, empty? })` | 日期时间，`timeZone` 必传 | `2026-11-29 09:05` |

缺失或非法输入统一返回 `MISSING_VALUE`（`—`），可用 `empty` 换成「待确认」等业务文案；舍入为四舍五入（远离零）。

### 原件原值与规范化值

适用于从原件、OCR 或 AI 视觉识别提取字段并展示核对结论的界面（如 Buttercheck 送货核对、Expenses 发票识别、Pacta/Richer 合同视觉识别）。

- 原件中的号码（批次号、铅封号、提运单号、发票号、电话、车牌）和原件日期按原文字符串原样展示，是主值；不得为了统一格式而加千分位、补零、改日期分隔符或重排年月日。
- 系统归一化或识别后用于内部比较的值只作次要信息，紧随原值并标明用途（如「当前识别值」「用于比对」）；原值与规范化值相同时不重复显示。
- 原值缺失时用统一业务占位（`—` 或「未识别」），同一 App 内同一字段的缺值文案保持一致，不得渲染成空串或残留分隔符。
- 原值可激活跳转证据时使用 `@trada/ui/evidence` 或共享 `TextAction`，不手写按钮样式；跳转只改变定位或焦点，不暗中覆写业务值。
- 解析口径（日期顺序、模板）属于 App 业务规则，登记在 `docs/domain/<app>-rules.md`，不写进本文。

### 文件上传

- 所有应用的文件、图片和附件上传统一使用 `@trada/ui/form` 的 `FileInput`。业务应用不得直接渲染原生 `<input type="file">`，原生控件只允许封装在共享组件内部并保持视觉隐藏。
- 可见上传框整块可点击，点击后打开系统文件选择器；上传框获得焦点后必须支持直接粘贴剪贴板文件，同时支持拖拽。Enter / Space 必须能打开文件选择器，禁用状态不得响应点击、拖拽或粘贴。
- 单文件和多文件使用同一交互。业务调用方只负责 `accept`、单/多选、业务校验、上传状态和错误反馈，不得复制上传框 JSX 或本地上传控件 CSS。
- 操作文案使用一条短句并完整显示，统一推荐 `选择、拖拽或粘贴文件`、`选择、拖拽或粘贴图片`。不要把操作说明拆成多行，不要写重复解释，不要用 `...` / `…` 或 CSS `text-overflow: ellipsis` 省略上传操作文案。
- 选中文件后显示完整文件名或明确数量（如 `已选择 3 个文件`）。长文件名可以自然换行，但不能用省略号隐藏；格式不支持、剪贴板无文件等失败必须给出用户可理解的反馈。
- 必需格式、大小限制保持简短可见；补充教学放在上传框外的按需说明入口，校验失败就地显示。不要把长说明塞进上传框造成拥挤和换行。
- **文件导入类流程**（任一 App）：选择文件后自动预检，预检按钮只作为失败后的重试；预检结果以业务语言展示统计和错误行；覆盖或同步现有数据的确认动作必须有确认门槛。导入的业务口径由各 App 规则文档维护。

### 浮动入口与浮层

全部运行中应用使用 `@trada/ui/floating`，不得在页面中复制浮层定位、边缘避让、开闭监听或动画外壳。下拉与菜单浮层由点击/键盘触发，不引入悬停展开的多级子菜单。

| 场景 | 唯一入口 | 行为 |
| --- | --- | --- |
| 页面级交付/同步/全局口径控制栏 | 底栏粘性交付坞（Delivery Dock）或紧凑 `FloatingToolbar` | 存在跨视图同步时效/通知、全局计划口径或单据缺项检查/签章/导出复合交付流时，统一收敛于页面底部粘性交付坞，关联弹层用 `placement="top-end"` 向上展开；不为每个功能分别设屏幕固定坐标，不在 hover 时突然扩宽按钮 |
| 短说明 | `HelpTip` / `Panel.titleHint` | 共用 `FloatingPopover` 的 tooltip 模式；文字不包含交互动作；hover、focus、触屏都可查看 |
| 带操作的摘要、筛选、选择器 | `FloatingPopover` | 锚定触发按钮，自动计算 `--trada-floating-available-height` 避免视口裁切，不够空间翻向，超高内容内部 `ScrollArea` 滚动；窄屏筛选支持 `mobileSheet` 转为底部弹层 |
| 行操作/右键菜单 | `FloatingPopover` 的 menu 模式 | 支持按钮锚点或指针坐标；方向键/Home/End 跳过禁用选项，Escape 关闭并回焦；菜单权限及确认由业务应用控制 |
| 复杂编辑与侧滑下钻 | `Modal` / `Drawer` | 使用共享焦点约束、遮罩与 `<= 767px` 底部抽屉适配；业务专用预览弹窗按「业务专用预览弹窗」执行 |

- **统一外壳**：工具区与浮层使用共享 `8px` 圆角、边框、背景和阴影；按钮桌面紧凑、触屏点击区域至少 `44px`。业务 CSS 只定义内容布局，不再为浮层外壳声明 fixed/absolute 坐标、层级、动画、背景或阴影。
- **完整开闭**：定位容器不参与 transform，内部表面沿锚点方向在 `160ms` 内淡入；关闭立即更新业务状态、移除可访问性/可交互性，再用 `120ms` 完成退出。调用方保持组件挂载并用 `open` 控制；快速重开取消旧退出计时。普通内容更新不重播整个面板入场动画；减少动态偏好下立即关闭。
- **焦点与嵌套**：普通鼠标打开不抢焦点；需要键盘进入的路径显式提供 `initialFocus`。共享层通过 `OverlayLayerScope` 识别嵌套 portal，点击子层不误关父层，Escape 只按栈顶顺序关闭最上层。关闭后的焦点回到触发点，打开后续编辑弹窗时清理旧回焦引用避免抢焦；焦点移动使用 `preventScroll`。
- **同组互斥**：同一工具区的交互浮层使用相同 `exclusiveGroup`；打开一个关闭另一个。互斥只用于同级面板，不关闭嵌套选择器。只读模拟提示、Toast 和会话过期门禁各走共享组件，会话门禁始终在所有普通浮层之上。
- **护栏**：`trada/design-system/test/floating.test.mjs` 与 `interaction-hardening.test.mjs` 锁定开闭、定位、嵌套栈和中文 IME 守卫；`floating-governance.test.mjs` 锁定全应用采用和禁止复制外壳。

### 工具条与筛选横栏

工具条、筛选行、页头动作区和页签动作区是单行横栏：所有控件居中对齐在共享 `--trada-rail-height`（等于 `--trada-control-height`）轨道上，增删控件不改变横栏高度。

- 横栏内只放单层控件：`Button`、`HoldConfirmButton`、`CopyButton`、`SearchField`、`ChoiceSelectControl`、`SegmentedControl`、`IconButton`。`Field`、`NumericField`、`SelectField`、`ChoiceSelectField`、`DisplayField`、`TextAreaField`、`CheckboxField`、`SwitchField` 这类“标签在上、控件在下”的双层字段严禁放入横栏；无可见标签的筛选统一使用 `ChoiceSelectControl` 并提供 `ariaLabel`。
- 共享 `.workspace-header`、`.page-actions`、`.trada-section__header`、`.trada-section__actions`、`.panel-heading`、`.panel-tools`、`.trada-table-toolbar`、`.trada-document-toolbar`、`.trada-workspace-tabs__bar`、`.trada-workspace-tabs__actions` 已统一 `align-items: center` 与 `min-height: var(--trada-rail-height)`；业务本地横栏沿用同一轨道，不得改为 `flex-start` / `flex-end` 或自定义高度。
- 确需展示可见字段标签的筛选，放进 `FilterGrid` / `FormGrid variant="filters"` 表单区，不放入单行横栏。
- 护栏：`trada/design-system/test/ui-unification-layout.test.mjs` 锁定共享横栏的居中与轨道高度，并静态扫描全部运行应用禁止横栏内出现双层字段。

## 页面与布局模式

### 页面原型与排布

统一骨架：`AppShell`（侧栏 / 移动页头）→ [可选 `DocumentTabsBar` / `WorkspaceTabsPage`] → `Page`（标题为 `sr-only`，内容流）→ [可选 `DynamicSummary`] → 单轨工具条（`TableToolbar` / `PageActions`）→ 主体（`DataTable` / `Panel`）→ [可选底栏粘性交付坞] → 浮层（`Modal` / `Drawer` / `FloatingPopover`）。新页面先在 `catalog.json` 中确定 `archetype` 和 `surface`，再按下表搭建：

| archetype / surface | 标准布局 | 现有样板 |
| --- | --- | --- |
| `list / table`（默认） | 工具条左侧放 `SearchField`、`ChoiceSelectControl` / `SegmentedControl` 筛选，右侧放「新建」（primary）→ `DataTable`（语义列宽、`stickyFirstColumn`、`TableEmptyState`、按需 `tfoot` 合计）→ 整行点击、`DocumentTabsBar` 新标签或 `Drawer` 下钻 | Folio 共同资料、Pacta 合同台账、PassAuth 成员目录、Stoka 运营表 |
| `list / cards` | 只在每项需要图像/签章预览、或卡片内有独立复合操作时使用；须在 `catalog.json` 登记例外（页面 ID、原因、owner、退出条件） | Folio 印章与签名、FormDesk 签章预设 |
| `detail / form` | 头部常用动作（新建、编辑）→ `Panel` / `Section` 分组的只读字段（`DisplayField`）→ 子表 → 底部独立危险管理区；需要可见标题时按「页头」登记 `showTitle` 例外 | Pacta 合同详情标签、业务项目详情 |
| `form / form` | 分组 `Panel`（字段多时用 `Section` 组织多个面板）→ `FormGrid` → 末尾 `FormActions` / `PageActions`，主动作「保存」 | 个人偏好设置、各软件设置页 |
| `workspace / table·cards·form` | 多视角或多单据工作台：`WorkspaceTabsPage` / `DocumentTabsBar`（状态写入 URL）→ 视角内容 → 按需常驻 `DynamicSummary` 或底栏交付坞 | Stoka 全盘透视、Expenses 报销工作台、Richer 履约成本 |
| `canvas / canvas` | 业务专用画布或预览（单据纸面、PDF 用印、A4 标签、可拖拽组织树），须登记例外 | FormDesk/Pacta 制单台、Seal 工作台、Label 编辑页、PassAuth 组织汇报树 |

**分栏**：默认单列。文档预览、对照编辑、纸张/标签画布等确需边看边改的业务专用工作区（`archetype` 为 `canvas` 或 `workspace`）允许“预览/画布 + 编辑栏”左右分栏；不得用分栏承载分类导航或普通“列表 + 详情”，也不得在 Tab 之外再加分类导航列（见「模块与导航」）。分栏在 `1023px` 以下或实际宽度不足时改为上下堆叠；编辑栏与画布各自滚动且使用共享 `ScrollArea`。每个此类分栏须在本文「例外治理」表或该软件 `docs/domain/<app>-rules.md`「UI 规范适配」登记分栏结构、原因和窄屏行为。

**Modal / Drawer / 新页面（或单据标签）**：

- `Modal`：单个对象的新建或编辑短表单、二次确认、导出参数；不承载复杂子表或多 Tab。复杂表单在 `<= 767px` 启用 `mobilePresentation="sheet"`。Modal 内只允许再打开确认框、选择浮层，或「下拉内新增」的新建弹窗。
- `Drawer`：需要保留列表上下文的只读下钻或单人权限/配置微调（明细、历史、成员权限抽屉），默认 `<= 767px` 自动转为底部抽屉；不叠第二层 Drawer；打开状态会改变工作语义时写入 URL。
- 新页面（URL 路由）或 `DocumentTabsBar` 单据标签：对象有多个分区或子表、需要多份单据并行对照或刷新后回到原位时使用。

### 页头

页头标题/描述（左上角标题 + 描述）**只有一个 source of truth：`@trada/ui/surfaces` 的 `Page`**。全部运行应用一律消费它，禁止在应用内手写 `className="workspace-header"` + `<h1>` 的页头，也禁止用本地组件覆盖（shadow）共享 `Page`。

- 默认显示规则：内部运营工具紧凑优先，**页面没有可见 H1**；`Page` 的 `title` 渲染为 `sr-only`（保留可访问性），不展示描述。左侧侧栏已经标识当前页面，可见页头标题会重复。
- 业务例外必须显式声明：只有侧栏没有命名的独立下钻页，才允许用 `showTitle` 展示可见标题；该例外必须在本文「例外治理」表登记，不得各写各的 JSX。
- `description` 只能跟随 `showTitle` 使用；不允许传入无可见标题的描述。默认紧凑页不展示描述，也不保留隐藏描述。
- 防回归：跨应用页头一致性测试 `page-header-consistency.test.mjs` + 护栏测试（禁止 `frontend/apps/*/src` 新增内联页头 class）。涉及页头/AppShell/侧栏/Modal/状态/权限的统一 UI 改动，必须覆盖全部运行应用。

### 内容间距与标题

- **零框套框与发丝级边界**：全部运行应用全面禁止「框套框」（不得在 `Panel` 或卡片内再套带边框的卡片/盒子）。面板默认采用零实体边框配发丝内微影（`--color-border-hairline`），嵌套子区块优先用间距、排版权重与浅底色（`--color-surface-subtle` / `--color-surface-alt`）建立层级，不靠层层描边和多余 `<hr>` / 水平分割线堆砌边界；**仅保留**可编辑输入框/下拉框极细浅灰边（`--color-border-input`）、高密度表格横向极细行底线（`--color-divider-row`）、Modal/Drawer 底部操作栏细线以及独立底部危险管理区分隔线。
- 多选列表使用内容自适应的紧凑行或选项，不给每个简单选项设置大面积卡片、固定大高度或多余描述；保留清晰选中态、焦点和可点击区域。
- 面板内的保存/取消操作区与最后一组字段或选项至少间隔 `16px`，操作按钮之间至少 `8px`；同类表单保持一致，不能以压缩操作间距换取页面密度。业务内容自身维护分组容器间距，不覆盖共享 `Panel` / `Page` 样式。
- **通用 Modal 表单间距**：编辑/确认 `Modal` 的字段区垂直节奏使用 `.modal-panel` 上的 `--modal-body-gap`（`16px`）。`Modal` 内所有 `Stack`（含嵌套、`stack--compact` 与 `onSubmit` 包装层下的子 stack）必须使用 `--modal-body-gap`，不得继续继承页面级 `--panel-gap`（12px）或 compact 8px；资料维护表单禁止再传 `Stack compact`。`Modal` 内 `FormGrid` 必须 `align-items: start`，行列间距均为 `--modal-body-gap`；禁止为对齐输入框底边而把只读 `DisplayField`、字段 hint 或说明行压进相邻列。只读元数据（如编号 + hint）必须独占一行或独立 stack 项，不得与可编辑字段同列底对齐。`ModalActions` 与最后一组字段/说明之间至少 `--modal-body-gap`，并可用顶部分隔线与字段区区分；按钮组内至少 `8px`。工作区可以紧凑，但不得把页面/表格密度规则套用到 Modal 表单。护栏 `ui-unification-layout.test.mjs` 检查 `.modal-panel .stack`、`.modal-panel .form-grid`、`.modal-panel__viewport > .modal-actions`。
- 页面纵向节奏是强制布局契约，不再依赖调用方记得添加 `Stack`：`Page` 强制包裹内容流为 `.workspace-content`，并使用 `--page-content-gap`（默认继承 `--panel-gap`）统一所有直属状态、面板、分栏和分组之间的间距。应用不得用直属兄弟 margin 模拟页面段落间距，也不得移除这一内容流；`Stack` 只用于页面内部需要继续成组的嵌套内容（嵌套 `.stack` 使用 `--panel-gap`）。
- 单个数据卡片/面板的标题必须在卡片内部，通过共享 `Panel` 的 `title` 渲染到 `.panel-heading`（自动关联 `aria-labelledby`）。一个独立数据面板应该有内部标题；不得同时出现卡片外标题和卡片内标题。
- `Section` 是唯一允许的“卡片外标题”模式，只用于给 >=2 个相关 `Panel` 组成的组命名。侧栏标识页面；`Section` 标识页面内部的子分组，两者语义不同。`Section` 标题为可见 `h2`，页面级 `h1` 仍由 `Page` 保持 `sr-only`。
- 被兄弟列或等高面板撑高的 grid/flex 容器，多余高度只能分给可编辑主体（textarea、预览、表格 viewport）。标题、标签、计数不得落在 `align-content: stretch` 的 auto 行里被垂直居中，从而在卡片顶部留下空洞。应使用 `align-content: start`，或把可增长轨道写成 `auto minmax(0, 1fr)`，并给收缩链补 `min-height: 0`；多卡片列表超出时在列表上滚动，不要把空白插进卡片内部。

### 顶部工作区 Tab

- 同一左侧菜单页面内切换子工作区或开合多份同构单据，统一使用 `@trada/ui/workspaceTabs` 的 `WorkspaceTabsPage` 或 `DocumentTabsBar`；`WorkspaceTabsPage` 已组合共享 `Page`，不再额外嵌套页面壳层。各 App 的实际消费者以 `trada/design-system/catalog.json` 登记为准。
- Tab 单行排列，左侧滚动区（`.trada-workspace-tabs__scroll`）占满可用弹性宽度（`flex: 1 1 auto; min-width: 0; overflow: hidden`），不足时仅 Tab 列表横向滚动并自动呈现左右 `mask-image` 渐隐提示，不挤压文字、不换成多行、绝不遮挡或被右侧操作区遮挡。选中项在切换或窗口变窄时自动滚入可见范围，不改变页面纵向滚动位置。
- Tab 栏相对 AppShell 的实际主 viewport 吸顶。窄屏页头占独立布局行，主 viewport 已位于页头下方，Tab 不再重复加页头高度；层级低于移动页头及所有弹窗。页面使用共享组件自带的 `overflow: clip` 几何，不能用 `overflow: hidden/auto` 制造阻断吸顶的中间滚动容器。
- 视觉统一采用方案 07「阶梯微压浮雕」（详见「模块与导航」L2a/L2b）：沉降未激活态 `--color-tab-inactive-bg` 与微凸 `--color-surface` 暖白激活面板，保留可见焦点，窄屏触达高度至少 `44px`。列表必须提供可读名称及 `tablist/tab/tabpanel` 关联；Tab 键进入当前项，左右方向键循环切换，Home/End 跳到首尾，继续 Tab 进入内容或栏内操作。多个实例的 ID 不得冲突。
- 业务页面只向组件传入权限过滤后的非空选项、有效选中值、切换回调和内容。URL 解析、权限回退、刷新定位、未保存草稿拦截及保留无关 query/hash 由页面负责；组件不读写 URL，不持有业务数据或权限。表单是否保留挂载由页面决定，切换后关闭不再活跃的确认弹窗。
- **页面级右侧操作统一收归顶栏 `actions` 插槽**：带有 `DocumentTabsBar` 或 `WorkspaceTabsPage` 的页面（含各子应用 `frontend/apps/*`、跨应用公共模块 `frontend/integrations/*` 及外层标签页内嵌视图），页面级右侧动作（新建、刷新、提交、编辑、归档等）必须直接放入顶栏右侧 `actions` 插槽（多单据常驻面板可通过 `actionsRef` 将当前激活标签页的操作区 Portal 投射到顶栏右侧），由共享组件自带左侧竖向分隔线（`border-left: 1px solid var(--color-border-medium)`）固定于右侧且桌面/平板端不折行，禁止在标签栏上方或下方再套 `<Page action={...}>` 形成双层顶栏（由 `@trada/ui` 全仓守卫测试自动拦截）；仅在手机窄屏（`<= 767px`）整块换行并取消左侧竖线。客户、时间、仓库、状态等只改变当前列表数据范围的筛选继续使用 `TableToolbar` 内的筛选控件，不赋予工作区 Tab 语义。

### 表格系统

**页面原型与列绑定**：`trada/design-system/catalog.json`（schema v2）为每个页面/入口声明 `archetype`、`surface`、`columns`、`listGroup`，真实表格逐列登记 `columnBindings`（列 key、含义、语义与源码证据），不得漏列或虚构 URL；没有实际表格的页面列绑定为空。清单默认用表格，卡片等例外须写页面 ID、原因、owner、退出条件和证据。只在同一 `listGroup` 内对齐身份、状态、日期、动作列的含义与呈现；数量与金额、业务日期与更新时间分别标注；`ratio/duration/count/contact/file/reference` 各有专门语义，不能借扩展枚举抹平业务差异。新增或调整页面、入口、列时同批更新目录，由 `architecture-catalog.test.mjs` 校验。

**全站统一表格底座与空状态规则**：

- **统一消费 `@trada/ui/table` `DataTable` / `MatrixTable`**：全站普通运营台账、主数据表、审批/归档/审计表与多级分组/列宽拖拽/虚拟滚动/交叉表统一使用 `@trada/ui/table` 的 `DataTable`（细横线 `--color-divider-row`、零竖框、统一表头/行高/悬停色、透明无灰框空状态）；全盘透视与周期覆盖率等非标准二维业务矩阵使用 `MatrixTable`（Stoka 运营表可通过本地 `TableSystem` 薄封装调用共享 `DataTable` / `MatrixTable`）。不要在业务页面内手写原生 `data-table`、粘性表头、排序按钮或筛选浮层；查询、筛选状态、排序栈、URL 同步与业务权限仍由各 App 页面持有。
- **窄屏与手机端统一采用「可读列宽 + 冻结首列横滑」**：交互数据表不改造成松散卡片列表，也不允许把多列锁死在手机屏宽内等比压缩成大面积省略号。`DataTable` / `DataTableColumnGroup` 自动按各列语义最小宽度（`DATA_TABLE_COLUMN_WIDTHS_REM` 及可选列级 `minWidth`）通过 `computeDataTableMinWidth` 写入父表 `--trada-data-table-auto-min-width`（调用方显式设置的 `--trada-data-table-min-width` 仍优先）；表头文字与列排序/筛选触发器保持单行完整可读、不截断为省略号。超出容器宽度的业务表通过 `stickyFirstColumn`（或 `.trada-data-table--sticky-first-col`）在横滑时固定首列（编号或主名称）并随 `ScrollArea` 的 `data-scrolled-x="true"` / `data-scrolled-x-end="true"` 展现边界阴影；窄容器下（`@container (max-width: 560px)`）首列若为 `wide-content` 自动收束至 `min(11rem, 48cqi)`，确保右侧留足可滚动阅读区。`TruncatedCell` 在触屏端支持点按展开完整内容。
- **保留表头时使用表内空状态**：列名仍能帮助用户理解当前范围时，表格继续渲染 `thead`，并在 `tbody` 内使用 `DataTable` 内置或 `@trada/ui/table` 的 `TableEmptyState`（透明背景、在当前可见视口内水平/垂直居中）。禁止保留空 `tbody` 后在表格外紧接通用 `EmptyState`，禁止手写只有一行文字的 `td colSpan`。筛选为空时明确写“没有匹配结果”并提供「清除筛选」动作；初始数据为空时说明如何建立第一条记录。
- **不保留表头时使用普通空状态**：没有必要展示列结构时，不渲染整张表，原位置使用 `@trada/ui/states` 的 `EmptyState`。单个单元格缺值继续使用 `—` 或明确的业务缺失文案，不使用 `TableEmptyState`；固定打印单据、PDF 文档排版表和非数据矩阵不迁移为空表状态。

**列宽、对齐、筛选与行交互**：

- **语义列宽**：运营列表逐列声明 `width`：`identity`、`status`、`compact-control`、`date`、`quantity`、`amount`、`actions`、`wide-actions`、`content`、`wide-content`。金额列必须用 `amount`，记录个数与重量等数量列用 `quantity`，不得借用 `identity`；不要按列顺序写 `nth-child` 宽度。
- **身份列单行截断边界**：交互数据表的身份列（集团名、主体名、产品名、单号等）保持单行、不折行，列宽用 `identity` / `wide-content` 给足最小宽度；仍超出时只能用 `TruncatedCell` 截断并支持悬停/聚焦/点按读全文。数量、金额、日期、状态、口径列以及需要按名核对的原件文件名不得截断；表格之外的摘要卡、详情、下拉选项与筛选结果按「圆角间距与密度」自然换行。
- **列筛选、排序与合计**：同类清单在 App 内保持一致的 `TableToolbar`（`SearchField` + 无标签 `ChoiceSelectControl` / `SegmentedControl` + 单轨 `activeFilters` 胶囊 + 同轨覆盖 `batchSelection`）与表头列筛选（`TableColumnFilter` 在 `<= 767px` 自动启用 `mobileSheet` 底部弹层，渲染为顶层 portal 不被面板裁切）；可加总列合计跟随当前已筛选可见行固定在表底，不可加总列显示 `—`。
- **行级上下文菜单**：行级操作若使用右键/上下文菜单，必须同时支持普通点击或键盘（ContextMenu 键 / `Shift+F10`）呼出、按页面权限过滤菜单项、关闭后焦点回到原行；悬停或右键不能是唯一入口。各 App 具体表格的列、筛选与合计口径登记在各自规则文档。

**方案 03 高级表格视图与表头直操引擎**：

- **双模式分层接入与零破坏兼容**：`<DataTable>` 默认 `viewMode="off"`，存量调用方零视觉/行为改动。主台账与分析宽表启用 `viewMode="full"`（两层紧凑控台：上层个人视图标签栏 + 下层「字段配置 / 筛选 / 分组 / 排序 / 冻结 + 搜索」精简操作条 + 生效条件胶囊行）；详情子表、配置表与弹窗小表启用 `viewMode="compact"`（单行紧凑控台：视图胶囊下拉 + 高频配置按钮 + 搜索），避免小表头重脚轻。表格个人视图标签严格留在表格舞台内部（`.trada-table-viewbar`），严禁混入顶层方案 07 阶梯微压浮雕横向标签栏。
- **完整 9 项能力与表头直操**：支持全局搜索、多条件组合筛选（按列类型自动匹配文本/枚举/数值/日期运算符）、可折叠分组（复用粘性分组头与虚拟滚动）、多列排序、真实多列冻结（`sticky` 左偏移实时重算 + 窄视口安全余量保护）、字段显隐、字段排序（字段面板拖拽/上下步进 + 表头直接拖拽排顺 + 表头 `▾` 快捷菜单：升/降序、按此列分组、冻结至此列、左右移列、隐藏列）、命名视图管理（保存、另存、切换、重命名、删除、放弃未保存修改、恢复系统默认）。支持客户端引擎（`viewProcessingMode="client"`，默认）与服务端分页/查询透传（`viewProcessingMode="manual"` + `onViewStateChange`）。
- **特殊场景保护开关（`viewProtection`）**：支持 `inlineEditing`（行内编辑态自动锁定列序、列显隐、分组与视图切换，防止输入焦点丢失）及按需细粒度锁（`lockColumnOrder` / `lockColumnVisibility` / `lockGrouping` / `lockFreeze` / `lockSorting` / `lockViews` / `readOnlyPersistence`）。
- **个人持久化适配器边界**：共享组件通过 `TableViewProvider` / `viewAdapter` 接收标准异步 `TableViewPersistenceAdapter`（`readLocal` / `writeLocal` / `load` / `save` / `readOnly` / `userLabel`），未注入时默认内置 `createLocalStorageTableViewAdapter` 本地兜底；只保存列 key、筛选/排序/分组/冻结/列序配置，不存业务行数据或敏感金额；列 schema 变更时自动过滤失效列并补入新增列；只读模拟预览态（`readOnly` / `readOnlyPersistence`）仅在会话内存生效，禁止覆盖任何持久层数据。

### 数据表格窄屏与溢出

- 交互数据表格必须放入共享 `.table-viewport` 容器（`DataTable` 已内置）。页面宽度或高度缩小时，第一响应是保持列宽、表头、行高和操作区的可读版式，让超出部分进入横向/纵向滚动区；禁止优先压缩列宽、强制断词，或在窄屏把同一张表改造成结构不同的卡片列表。
- `.table-viewport` 的滚动、最大高度、滚动条占位和表格固有宽度由 `@trada/ui/styles/components.css` 统一维护。业务表可以通过 `--trada-table-viewport-max-height` 调整纵向上限，但不得关闭双向溢出。
- 表格的标题、表头、数据行、底色和分隔线必须始终位于所属 `Panel` / 连续可见表面内；长数据只能在表格 viewport 内滚动，禁止让行内容溢出到页面背景上。直接使用 `ScrollArea` 承载自定义表格时，必须把共享 `.table-viewport` 放在 `viewportClassName`，并在外壳通过继承的 `--trada-table-viewport-max-height` 调整上限；禁止只给 `ScrollArea` 外壳设置 `max-height`。
- `.table-viewport` 内直接承载的交互表格默认冻结整个 `thead`，纵向滚动时表头保持在视口顶部；多行表头作为一个整体冻结，业务应用不得重复实现普通表格的粘性表头。已实现更复杂多行/多列冻结逻辑的矩阵表可显式使用 `trada-table-own-sticky-header` 避免叠加，但仍须保证表头冻结且背景不透明。
- 纸张或 PDF 预览内的表格（如 FormDesk 与 Pacta 同源制单台的《提货委托书》/《送货单》）属于文档排版，不属于交互数据表格：它们保持纸张画布的固定几何，由外层文档预览视口负责缩放和滚动。

### 常驻动态摘要

有跨记录待办、风险或经营判断需求的页面级信息总结统一使用 `@trada/ui/dynamicSummary` 的 `DynamicSummary`，作为共享 `Page` 内容中的常驻紧凑摘要卡，不使用独立大 KPI 卡阵列或默认隐藏的摘要小按钮代替。页面实际没有可解释的摘要数据时不为凑数量伪造指标；登录与整页权限门禁不增加业务摘要。只服务单个对象或单据流的工作区（如单份盈利测算、制单台、PDF 用印画布、标签编辑、合同履约执行单据）不接入本摘要，继续保留各自工作结构。实际消费者以 `catalog.json` 中 `@trada/ui/dynamicSummary` 登记为准，各 App 是否接入及原因登记在其规则文档的「UI 规范适配」；新增或移除消费者须同批更新目录。

- 默认显示最多 5 项，用户可选 4 / 5 / 6 项；不足时显示实际项目，不填空卡。按摘要容器的可用宽度换行，窄工作区不能只按浏览器宽度硬排多列。只有收起状态确有隐藏项时显示“全部展开”，展开后显示当前有权查看的所有摘要，包括正常、零值及只在展开中显示的项目。卡片值只显示一个主数值与单位，日期、对象或当前阻断可作短补充；统计教学与排序解释放在共享 `HelpTip`。
- 自动排序先使用应用提供的严重程度：紧急、近期预警、证据待确认/过期/失败、需关注事项、普通事件、常规数据；同级告警或事件按明确的发生/处理时间排序，再按个人置顶、个人顺序、应用默认顺序稳定排列。无告警、无事项的已知零值默认后置。不得用零库存、单独的历史断货日期或显示颜色自行制造“当前断货”；预测状态仍由应用既有计算决定。
- “摘要设置”允许开启/关闭紧急事项自动靠前、无事项后置，拖动或用上下移动按钮调整常规顺序，为每项选择自动展示、优先展示或仅展开显示。开启自动排序时，紧急/预警及证据待确认项目可超过常规置顶，并覆盖其“仅展开”选择；超出默认数量的需关注项目另有明确展开入口，不会静默消失。
- `state` 区分已知、未知、过期、读取失败、读取中和不适用。非已知状态不显示旧数值及单位，也不能显示绿色安全结论；应用可传“待核对”等业务状态名称。部分组合未知时保留其它组合的已知风险，但不得把已知子集说成全量安全。金额、单位、日期与范围沿用应用真实契约，不新增猜测合计。
- 摘要展开和跳转明细使用同一数据范围与证据。不同时间窗口（如本周/下周/本月）可能重复命中同一缺口时不能直接相加；预计到达与预计可入仓等不同口径分开展示。没有可靠身份的数据不得按该身份计数，仅展示来源确实支持的数量或组合数。
- 刷新时更新数值与排序；鼠标或键盘正在操作摘要、设置弹窗打开时固定现有项目位置，退出交互后再重排。冻结的仅是项目标识，已撤销权限的项目立即移除，数值和证据仍更新；新增的需关注事项保留明确展开入口。
- 偏好通过 `SummaryPreferencesProvider` 按**当前登录者 + 应用 + 页面**在本机保存，不使用正在管理的账号或正在查看的客户作为登录者。只保存摘要标识、展示数量、顺序与开关，不保存业务值、标签、身份凭据或权限。未取得稳定登录者身份时只在当前页面内存应用设置，保存失败必须如实提示。

### 数据时效与同步状态

后端读取、飞书拉取、资料加载等「数据时效」展示统一走 `@trada/ui/syncStatus`（`SyncStatusBar` / `SyncStatusReadout` / `FeishuMark`）。Stoka 与 Folio 是两个长期 adapter，必须消费同一套触发器与悬停披露，不得再实现第三套 sync pill 或自定义同步状态样式。共享的只是容器、呈现、焦点和披露行为，状态判断、时间来源、错误翻译、API 与权限仍由各应用持有；删除任一 adapter 不改动另一个调用方或共享组件。

- **默认收起**：只显示图标 + 短值（今日仅 `HH:mm`，跨日 `YYYY-MM-DD HH:mm`，时区 `Asia/Shanghai`）。完整诊断、同步计数、失败原因与重试仅在悬停/聚焦/点击的 popover 中（位于底栏粘性交付坞内时向上展开）。`@trada/ui/syncStatus` 只负责呈现、不内置时间格式化；adapter 用 `@trada/ui/format` 的 `formatDateTime` 生成时间并截取今日 `HH:mm`，单元测试覆盖今日、跨日和无效时间。
- **不得与左上角品牌或首屏抢位**：禁止全宽同步 banner、带边框的自定义 sync chip，或把 ISO 时间戳原样铺在工作区。打开 `Modal` 时必须传入 `detailsSuspended`，收起时效 popover。
- `DeletionNoticeCenter` 可用 `mobileTrigger` 配置移动端标签与图标，未配置时用铃铛，未读标记和通知流程不变。各 App 在底栏交付坞与窄屏的具体排布登记在各自规则文档。
- 护栏：`trada/design-system/test/sync-status-governance.test.mjs` 锁定 Folio 与 Stoka 都从 `@trada/ui/syncStatus` 导入；`trada/design-system/test/ui-unification-layout.test.mjs` 禁止 Folio 另起 sync 组件，并禁止运营表格单元格使用带「查看」文案的标签按钮。

### 运营状态组件

- 覆盖、缺口、预警类运营页面：主屏只显示可执行的状态结论和摘要；涉及需求、缺口、预警、覆盖率的数字必须能下钻到同口径明细（`Drawer` 或 `Modal`），不能只显示总数，也不能只滚动到页面下方。
- 状态分档的阈值、色板 token（如 Stoka `--coverage-*`）和矩阵单元格主次数字层级属于业务口径，由各 App 的规则文档定义并登记。共享层统一要求：颜色不能是唯一提示、待确认/缺数据不得显示为安全结论，主数字与辅助数字的层级在单元格和下钻明细中保持一致。
- 数据加载、空数据、错误和危险确认必须有明确状态组件，不用静默空表代替失败。

### 业务专用预览弹窗

物流单据放大审阅（`DocumentPreviewDialog`）等确需承载固定比例纸面的业务专用预览弹窗可以不迁移到通用 `Modal`，但“业务专用”只豁免组件形态，不豁免弹窗的完整视觉边界和可访问性交互（注：Seal PDF 用印画布等页内并排画布工作区不是弹窗，不适用本节）：

- 桌面端弹窗必须在遮罩可用区域内水平、垂直居中；内容超出可用高度时，在弹窗内部 `ScrollArea` 滚动，不能由预览内容把整个弹窗顶出居中位置。
- 桌面端预览弹窗的横向尺寸应随实际预览内容收紧，只保留必要内边距，并设置视口最大宽度；禁止在内容明显更窄时仍默认按大比例视口宽度撑开，形成无用途的左右空白。
- 标题栏、操作控件和预览主体必须包含在同一个可见弹窗表面内，共用连续的边框、圆角、背景和阴影。禁止把标题栏做成独立悬浮横条，同时让预览主体在透明外壳中呈现为“弹窗外页面”。
- 承载长预览的 grid/flex 容器必须显式允许主体收缩（`minmax(0, 1fr)` 与 `min-height: 0`），并把滚动约束放在预览主体，而不是依赖外层页面滚动。
- 小屏可切换为全屏预览；全屏模式仍需保持标题栏和主体属于同一连续表面，并保留初始聚焦、Tab 约束、Escape（允许关闭时）和关闭后焦点恢复。

## 文案与信息分层

### 业务语言与内部话术边界

主工作区（业务页面、面板、弹窗、Toast、表格）只使用业务语言。实现细节（Excel Sheet/列/行结构、数据库字段名、原始异常文本、内部权限 key、内部 ID）只允许出现在专门的操作指南/帮助页面或开发者文档里，不得复制进主工作区的 `Panel` `hint`、字段说明、Toast 或空态文案。

不得在主工作区展示：

- **导入/导出模板的实现结构**：Sheet 名、列字母（“B 列”“D 列起第 2 行”）、内部起始行号等实现细节。业务口径要用业务语言表达；模板结构说明只放进模板文件本身或专门标记为“指南/帮助”的独立帮助页，不进入主工作区的筛选栏、表头或提示文案。
- **内部字段名、表名和权限 key**：`snake_case`/`camelCase` 技术字段、`inventory.view` 一类权限 key、内部枚举原始值。业务用户看到的必须是人类可读的 `label`；需要给管理员保留可核对的技术标识时，只能作为次要小字信息，不能是唯一的识别方式，也不能出现在业务用户可达的页面。
- **原始异常文本**：`error.message`、HTTP 状态码、SQL/驱动异常原文不能直接透传给用户。`catch` 分支必须把异常转换成业务语言提示；技术原文最多记录到日志或审计，不进入用户可见文案。
- **内部 ID 兜底**：`authUserId`、其它内部 UUID 不得作为显示名缺失时的兜底文本。缺失显示名时使用业务占位符（如「未知操作人」「未知负责人」「待关联」），而不是把原始 ID 渲染给用户；显示名长期缺失应视为数据缺口修复，不靠前端裸露 ID 掩盖。

### 文案准入与交付门槛

新增功能、新增字段和纯文案修改均适用。默认不添加解释段落；先回答「这句话帮助用户完成哪个当前操作或避免哪种具体误填」，没有明确作用就删除。实现说明、模型生成结果和开发者自测结论不能直接成为产品文案。

写入 JSX 前，每条新增或修改的说明必须按下节信息分类表确定位置：重复内容删除；当前事实、必需输入约束和操作后果直接显示；填写示例、术语解释、默认值来源等补充说明放在对应字段或分组旁的共享帮助入口；完整教学进入帮助页。不得先把说明堆进正文，再等用户要求收起。

- **先核事实，再压缩表达**：日期截止口径、默认时区、数量/金额单位、是否覆盖旧数据、权限及成功条件必须来自当前业务契约与实现；未知信息保持待确认。模型辅助改写后仍由实施者核对，不能为句子流畅新增承诺或业务规则。
- **就近且可发现**：字段说明紧邻字段标签，分组说明挂在分组标题；帮助入口必须与它解释的标签对齐，不能把孤立图标放在弹窗顶部。入口形式（`titleHint`、`HelpTip`、`triggerText`）与交互要求见下节「信息分层与按需说明」。
- **简短且不重复**：标签只命名对象，按钮只描述动作，说明只补充标签没有表达的信息。默认一至三句，必要时用一个具体例子；不添加“在这里可以…”、“系统支持…”之类复述界面的文字，不把技术术语搬进 tooltip 当作合规处理。
- **分隔与眉题**：界面自有文案不使用中点 `·` 拼接字段；优先用独立文本、间距和换行组织信息，纯文本场景按语义使用中文标点。不得修改用户录入内容、业务原文或专名中的中点。区块不添加仅重复主标题的眉题、英文大写 Overline 或装饰性小标签；额外分类、所在对象、认证品牌等必要上下文可以保留，标签与内容应就近呈现。
- **交付审查**：检查默认视图、帮助打开状态以及相关错误/阻断状态；评审者应退回未分类的新增常驻说明，现有页面写法不是新增例外依据。

### 信息分层与按需说明

适用于全部运行应用及以后新增应用。主工作区默认展示完成当前任务所需的信息；背景说明、操作教学和规则解释按需展开，不常驻堆叠。

| 信息类型 | 默认呈现 | 示例 |
| --- | --- | --- |
| 当前任务的事实与控件 | 直接显示，使用短标签 | 客户、金额、单位、当前筛选、选中数量、保存动作 |
| 补充口径、字段来历、操作方式 | 标题旁共享说明入口 | 默认客户如何排序、库存计算公式、从哪里取得配置值 |
| 多步骤教学、长篇规则、模板结构 | 明确的使用帮助、手册或折叠说明区 | 完整接入步骤、业务规则手册 |
| 错误、阻断和操作后果 | 在发生位置直接显示 | 校验失败、权限限制、数据待确认、未保存、同步失败、覆盖/删除/锁账后果 |

执行要求：

- **禁解释界面自身的副标题与问号说明气泡（全站默认）**：主工作区页面、面板与表单一律不添加解释界面自身用途的副标题或说明段落（如“在这里管理…”、“勾选多个后…”、“点击下方按钮…”），也不默认在标签或标题旁堆放问号/信息说明气泡。能从标签与上下文直接看懂的字段不挂 `HelpTip` / `titleHint`；只有无法从标签本身读出的真实业务口径、计算公式或数据来源才按需挂接共享帮助入口。
- 删除标题和按钮已能表达的重复文字；不要在 Tab 下、Panel 标题旁和字段下重复讲同一个功能。复选框已表达选择情况时，不另加“已选择 0 个”；没有修改时，不常驻“当前修改已保存”来填空。
- 有用的补充说明优先使用 `Panel` / `CollapsiblePanel` 的 `titleHint`；非面板标题使用 `@trada/ui/surfaces` 的 `HelpTip`，传入简短可访问名称和 `content`。独立短标签本身需要解释时传入 `triggerText`，让文字直接触发说明（共享虚线下划线提示可交互，不再另放信息图标），可访问名称 `label` 必须包含完整可见文字（如“9月进度”对应“9月进度说明”）；文字由共享组件渲染为原生按钮，不能把交互元素嵌入其中。标签已经承担选择、排序、跳转等操作或用于关联输入框时，省略 `triggerText`，保留标签旁的信息图标入口；禁止在业务侧另造悬停组件或用 CSS 隐藏图标。`hint` 保留给当前状态、计数、时效和需要立即处理的信息，不能用来放静态教学段落。
- 每个语义分组最多一个说明入口，优先合并相邻字段的共同说明；能删掉的重复文字直接删除，不机械地把每一句改成一个信息图标。提示内容保持一至三句；需要列表、链接或多步操作时进入明确的帮助区，不塞进不可交互的 tooltip。
- 说明默认不占正文高度；鼠标悬停、键盘聚焦、点击/触屏均可查看，Escape 可关闭且不误关父弹窗。提示可被鼠标进入阅读，不能被滚动容器裁切或超出窄屏；关闭后保持焦点合理。只使用浏览器原生 `title`、只支持 hover、把帮助按钮放进另一个按钮或字段标签内，均不满足要求。
- 当前阻断原因、输入必需单位/范围、财务证据缺口、权限限制、未保存内容、上传/同步进度、提交目标和不可逆后果不藏进 Hover。可压缩文案，但用户作决定时必须看得到。成功反馈仍按瞬时通知与持久状态规范处理，不能用隐藏提示替代真实结果。
- 实际业务内容（合同原文、备注、凭证、操作记录）以及用户主动打开的帮助页不属于“冗余说明”，不得按文字长短删减。减少文字不能改变字段含义、业务口径、权限或确认门槛。
- 禁止用全局 CSS 隐藏所有 `small`、`p`、`hint`、`description`，也禁止共享组件按字符串长度自动决定隐藏。

## 反馈与状态

### 瞬时通知与持久状态

瞬时通知只有一个 source of truth：`@trada/ui/toast`。全部 `runtimeEnabled` 应用的 React 入口各挂载一个 `ToastProvider`，应用内只保留一个由 `createToastDispatcher` 创建的事件 adapter；队列、固定顶部居中的浮动视口、z-index、动效、向上轻扫关闭、可访问性、自动关闭和 loading 生命周期都由共享 module 负责。通知保留阴影与进入动效，适配窄屏和顶部安全区域，不拦截下方控件的指针操作。应用不得自建 toast state/timer/viewport/CSS，不得使用 `alert()`、`window.alert()` 或浏览器/操作系统 `Notification` 代替站内反馈。

调用判断：

- 用户触发的短操作已结束，需要跨当前控件确认结果：使用 Toast，并**显式传入 `info` / `success` / `error`**。
- 短操作正在后台执行且需要跨弹窗或页面持续可见：先发 `loading` Toast；它默认不自动关闭，必须用同一 id `update` 成 `success` / `error`，或明确 `dismiss`。
- 页面首次加载、路由懒加载、表格/面板持续加载：使用 `LoadingState` 或控件 busy 状态，不发 Toast。
- 空数据、权限拒绝、需要用户重试或会阻止后续操作的错误：使用 `EmptyState` / `PermissionGate` / `ErrorState` / `InlineStatus`，保留在发生位置。
- 字段校验、审批条件缺失、上传预检：显示在字段、表单或业务流程内，不发会自动消失的 Toast。
- 带下载、确认、修复等下一步动作的成功/失败结果：使用 `Modal` 或带 action 的状态组件；不能把 CTA 塞进 Toast。
- 飞书审批进展、收件箱消息等可回看的业务事实属于持久业务记录；可以额外提示一次 Toast，但 Toast 不能代替记录本身。
- 跨服务多请求写入失败时必须分别标示已保存、待核对、未执行；未知结果不得自动重试或宣称成功。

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

事件名、业务文案、错误翻译和何时触发由应用 adapter / 调用方负责；共享 module 不读取业务数据，也不根据业务对象决定文案。所有调用必须显式选择 `tone`，禁止新增或保留各应用自己的“按文案关键字猜成功/失败类型”规则。`loading` 分支必须在成功、失败、取消和提前返回路径上终结，防止永久悬挂。

### 整页启动与阻断状态

应用首次启动时的会话检查、模块授权核验、bootstrap 请求，以及这些请求失败或拒绝访问后的状态，会在 AppShell 建立前独占视口。共享 `LoadingState` / `ErrorState` 只提供状态内容和可访问性语义，不负责整页几何；调用方不得把它们作为根级裸节点直接返回。

- **整页状态必须占满并居中**：根级启动、授权、失败和重试状态必须使用 `@trada/ui/states` 的 `FullscreenState`（可按场景传 `motif="ring" | "document" | "sync" | "stack"`）；共享认证页面使用同一 `.trada-fullscreen-state` 契约。壳层至少占满当前动态视口，在可用区域内同时水平、垂直居中；状态内容按“指示器 / 标题 / 说明 / 动作”纵向成组，并设置窄屏安全边距和可读最大宽度。禁止依赖浏览器默认块布局贴在左上角，也禁止只给文字或按钮单独居中。
- **根级状态禁止裸返回**：全部 `runtimeEnabled` 应用的根组件不得直接 `return <LoadingState ... />`、`return <ErrorState ... />`、返回裸文本，或用无布局的 fragment 承载启动/授权状态。`PassAuthRedirectScreen`、`AccessDeniedScreen` 等认证状态同样必须满足整页壳层的居中与视口约束。
- **启动反馈必须可感知地运动**：首次加载不能只显示一行静态文字；必须使用共享 loading 视觉提示及其轻量循环动效（或具备本地缓存会话快照时瞬时渲染受控只读 `AppShell` 骨架并在主区展示 `LoadingState`）。整页状态首次进入、`loading -> error/access denied` 和 `loading -> AppShell` 的可见内容替换必须使用共享 motion token，在 `160–280ms` 内完成平滑过渡，不能无过渡地瞬间跳闪。失败与无权限状态本身不做循环动画。
- **局部刷新不得伪装成整页启动**：AppShell 已建立后的页面、表格或面板刷新保留现有壳层和空间，在发生位置使用 `LoadingState` / `ErrorState`、骨架或 busy 状态；不得再次使用 `100vh` 整页壳层遮掉导航，也不得因请求切换让内容先跳到左上角。
- **减少动态偏好仍保持几何正确**：`prefers-reduced-motion: reduce` 关闭位移、循环和长过渡并呈现清晰静态指示器，不得取消居中、状态层级、进度文案、错误动作或焦点可达性。
- **验收必须覆盖状态链**：每个应用至少验证一次冷启动 loading、成功进入、非 401/403 加载失败与重试；有模块授权的应用还要验证 redirect/access denied。自动化测试 `design-system-docs.test.mjs` 锁定根级壳层和共享 motion 接入。

## 权限展示

全站仅保留两档系统身份：`系统管理员` 与 `普通用户`，在 PassAuth 权限界面与各业务 App 侧栏左下角统一展示（已取消全部子软件内的固定角色单选下拉框）。`系统管理员` 可访问全部运行中应用并按各应用最高权限生效；`普通用户` 须在 PassAuth 显式开通对应应用，并受各应用细分功能权限与数据范围约束。自定义侧栏文字只能作为标明「备注」的辅助说明（通过 `@trada/ui/displayRemark` 自动过滤与显示名或系统身份重复的文本），不能替代真实系统身份或暗示授权。

PassAuth 通过「权限与组织」五视图工作区（成员目录、人员角色/岗位模板、软件开通、可拖拽组织汇报树、审计与只读模拟）及成员权限抽屉统一维护跨软件岗位模板与汇报树（`subordinateAccountIds`），分配岗位模板后同步各应用的细分功能权限与数据范围，并支持按成员微调（详情见 [认证边界](../architecture/auth-boundaries.md) 与 [PassAuth 业务规则](../domain/passauth-rules.md)）。

PassAuth 只作为统一入口展示和转发业务权限：

- FormDesk 制单客户范围与细分权限由 FormDesk 返回和保存。
- Stoka 细分功能权限、客户范围与个人默认管理客户由 Stoka 返回和保存（默认管理客户只预填筛选，不等同于客户范围限制）。
- Pacta 与 Richer 细分功能权限及基于汇报树的业务数据范围分别由 Pacta 与 Richer 返回、保存并在服务端逐接口强制校验。
- Seal 与 Expenses 细分功能权限及广荟食品飞书连接配置分别由 Seal 与 Expenses 返回、保存并审计。
- Platform/PassAuth 不持久化任何模块的细分业务权限副本，只保存共享账号、密码哈希、显示名、共享状态、两档系统身份、模块 grant、岗位模板/汇报树和会话。

## 例外治理

例外必须同时满足：显式 API/prop、明确 owner、可验证的理由和退出条件。禁止用本地同名组件、复制 CSS 或宽泛 allowlist 制造隐性分叉。历史策略文档不再作为例外来源。

- **共享组件 seam 例外**（豁免共享组件形态、尺寸、样式契约或 API，例如不迁移通用 `Modal`、`Page showTitle`、hash 路由）只登记在下表。
- **软件业务 UI 适配**（不改共享组件，只按业务调整版式、密度、单位、信息结构或文案分层）登记在该软件 `docs/domain/<app>-rules.md` 的「UI 规范适配」，每条写明“主规范来源｜本软件做法｜原因”，需要时附退出条件；本文不复述。

| 范围 | 当前例外 | Owner | 理由 | 退出条件 |
| --- | --- | --- | --- | --- |
| PassAuth 认证全屏页（登录、强制改密） | 使用共享 `authentication.css` 的 `.login-shell` / `.login-panel`，渲染可见 `h1` 与品牌眉题，不经 `Page` | Platform | 页面位于 `AppShell` 之外，没有侧栏命名当前页面 | 认证页由 `@trada/ui/authScreens` 统一组件接管标题渲染后删除 |
| Seal PDF 用印画布 | 工作台页内专用并排画布 surface，不改造成通用 `Panel` / `Modal` 结构 | Seal | 需要 50–200% 缩放、拖放、旋转、40mm 参考框、骑缝章联动和缩略图条，见 [seal-rules.md › UI 规范适配](../domain/seal-rules.md#ui-规范适配) | 出现至少两个长期 PDF 图层画布消费者且共同不变量稳定后重新评估 |
| 物流单据固定纸张预览（横版 A4 缩放、纸内快速编辑、放大预览 surface） | `frontend/integrations/logisticsDocumentPreview/`（`documentPreviewModel.ts`、`DocumentPreview.tsx`、`DocumentPreviewDialog.tsx`）及 FormDesk/Pacta 纸面样式：纸张几何、纸内编辑器尺寸与放大预览表面不迁移为通用控件/`Modal` | FormDesk / Pacta | 《提货委托书》与《送货单》保持 `1080px` 设计宽度、`297:210` 横版比例与按车分页语义；只豁免组件形态，不豁免焦点、权限、错误与响应式，见 [formdesk-rules.md](../domain/formdesk-rules.md#ui-规范适配) 与 [pacta-rules.md](../domain/pacta-rules.md#ui-规范适配) | 共享 `Modal` 与输入尺寸原语覆盖固定比例纸面且完成双端宽窄屏、焦点、滚动与真实 PDF 导出回归后评估上移 `@trada/ui` |
| FormDesk 顶层页面 hash 路由 | 顶层视图写入 `#<view>`，页内 Tab 用 `?tab=`；做法见 [formdesk-rules.md › UI 规范适配](../domain/formdesk-rules.md#ui-规范适配) | FormDesk | 既有入口与历史视图键仍需兼容重定向 | 迁移到共享 `URLSearchParams` 导航模型并保留旧 hash 重定向后删除 |

例外只豁免表中写明的 seam，不豁免可访问性、权限后端校验、z-index、定制滚动条、状态反馈或响应式要求。

## 新软件接入

新应用的创建、激活与部署流程以 [开发规范](../development.md) 和 [目录与运行时地图](../architecture/current-repo-map.md) 为准；本节列 UI 必须满足的条件，每一步以 manifest 驱动的护栏通过为完成标准：

1. **登记身份与边界**：先在 `trada/foundation/shared/src/app-manifest.json` 登记 App（`runtimeEnabled: false`、`grantable: false`），运行 `npm run build:packages` 重新生成派生清单，再创建 `frontend/apps/<key>/` 与 `backend/apps/<key>/`。数据、日志、备份和细分业务权限留在本应用，共享身份只接收 `authUserId`。账号生命周期（创建、共享状态、改密、重置）归 PassAuth；业务权限需要统一管理时，提供内部管理 API 由 PassAuth 调用并展示摘要，权限仍由本 App 保存。
2. **入口 `main.tsx`**：先调用 `installMobileRefresh()`；样式按 `@trada/ui/motion.css` → `@trada/ui/styles.css` → `@trada/ui/toast.css` → 本应用样式的顺序引入；挂载唯一的 `ToastProvider`（App 内只保留一个 dispatcher）；需要只读模拟时用 `ReadOnlyPreviewBoundary` 包裹。
3. **浏览器与 PWA 身份**：`index.html` 声明 SVG favicon、`./assets/manifest.json`、`./assets/install-192.png` 与 `<title><label>｜<chineseName></title>`，资源放在 `public/assets/`（含分色深底 SVG、`install-192.png`、`install-512.png`，规则见「浏览器标签与应用标识」）。
4. **壳层 `App.tsx`**：`AppShell`（`appBrandFor('<key>')`、`getAppReleaseVersion('<key>')`）；侧栏分组用 `SidebarNavGroup` / `SidebarFolioGroup`，底部设置组命名为「设置与管理」；软件切换使用 `AppSwitchMenu` 与 `appSwitchOptionsFor`；用户区使用 `SidebarUserMenu userIdentity`；移动菜单使用 `MobileMenuLogoutAction`；主题使用 `AccountThemeProvider`（`frontend/integrations/themePreference`，只消费四套受控预设与共享语义 token，不新增主题、色值、侧栏宽度、圆角或控件密度）；飞书账号入口使用 `FeishuSettingsProvider` 与 `FeishuSettingsSidebarAction`。
5. **会话与启动态**：`checkPassAuthSession`、`useIdleSessionGuard`、`SessionExpiredDialog`、`notifySessionRevoked`；启动/阻断态用 `FullscreenState`，未登录用 `PassAuthRedirectScreen`，未授权用 `AccessDeniedScreen`。
6. **URL 导航**：首屏直接进入业务工作台；页面、Tab 和下钻按「URL 与刷新定位」读写并校验允许值；在 `src/App.test.tsx` 写刷新回归，测试标题需符合 `app-entrypoints.test.mjs` 识别的命名（如 `keeps the current page selected when the app reloads`）。
7. **页面与格式化**：按「页面原型与排布」选定原型，并在 `catalog.json` 登记页面、`archetype`、`surface` 和列绑定；统一消费 `Page` / `Panel` / `Section`、`@trada/ui/form`、`@trada/ui/table` `DataTable`、`@trada/ui/format` 与共享状态/微交互原语；按钮、选择控件和数字分别遵守对应矩阵与「数字金额与日期时间展示」；提供加载、空、错误、无权限、保存成功和危险确认状态。
8. **业务规则文档**：新建 `docs/domain/<key>-rules.md`，在「UI 规范适配」里逐条写明对本规范的改编（主规范来源、本软件做法、原因），并在 `CONTEXT.md` 与 `docs/README.md` 同步登记。
9. **护栏验证**：运行 `npm --workspace ./trada/design-system test`（含按 manifest 扫描全部运行 App 的 `app-entrypoints.test.mjs`、`app-presentation.test.mjs`、`shell.test.mjs`、`toast.test.mjs`、`ui-unification-guards.test.mjs`、`ui-unification-controls.test.mjs`、`ui-unification-layout.test.mjs`、`button-policy.test.mjs`、`floating-governance.test.mjs`、`architecture-catalog.test.mjs`、`design-system-docs.test.mjs`、`page-header-consistency.test.mjs`、`typography.test.mjs`），并通过 `node frontend/apps/platform/static/index.test.mjs`、`node docs/ops/nginx-trada-dual-app.test.mjs` 与 `npm run verify:affected -- --base <sha>`。
10. **申请 `runtimeEnabled=true` 前**：在 `@trada/ui/appSwitch` 补齐分类与顺序，把占位图标换成互不撞标的 App 图形，并按「本地可验收交付」启动走通关键状态。激活前不得接入切换器、Nginx 或部署。

## 验收清单

- 桌面默认侧栏是 `184px`，折叠是 `72px`，且有可访问的折叠/展开按钮；小屏 `1023px` 以下隐藏桌面侧栏并显示顶部 sticky 移动菜单，移动菜单按 manifest 提供全部运行 App 的切换入口。
- 全部运行 App 和 `/trada/` 门户都有显式分色深底 SVG favicon、独立 PWA 图标与规范标题，覆盖清单从 manifest 自动派生；桌面侧栏版本行分两列显示子版本号与「N 人在线」。
- 页面没有重复入口、框套框或解释界面自身的副标题/气泡；主题选择仅放在共享用户菜单及对应移动入口，只消费四套受控预设与语义 token。
- 圆角符合 `8px` 面板、`6px` 控件的规则；屏幕 UI 辅助文字 ≥ `12px`；单行横栏居中对齐于 `--trada-rail-height` 轨道且不含双层标签字段。
- 非关键说明收起到共享 `titleHint` / `HelpTip`（Hover、聚焦、触屏和 Escape 可用）；当前错误、阻断、权限、未保存和不可逆后果原位直接可见。
- 数字、金额、数量、百分比与日期时间统一经 `@trada/ui/format` 按「数字金额与日期时间展示」呈现；数值列右对齐，缺失值显示 `—`，显式指定 `Asia/Shanghai` 时区，未出现默认回退币种、歧义 `$` 符号或跨币种直接相加。
- 危险操作从入口（`danger-subtle` / `TextAction danger` / `IconButton danger` / `HoldConfirmButton`）到确认弹窗（`danger`）均声明危险语义，业务状态统一采用无外框零圆点微符号（`MicroStatus` / `StatusBadge`）。
- PassAuth 不显示模块内部原始 JSON，不持久化任何模块的细分业务权限副本；内部 UUID / `authUserId` 不裸露给业务用户。
- 页头标题/描述只走共享 `Page`（默认 `sr-only`、无描述）；通用弹窗走共享 `Modal` / `Drawer`（`<= 767px` 底部抽屉跟手下拉），交互表格统一消费共享 `DataTable` + `ScrollArea`（窄屏可读列宽 + 冻结首列横滑）。
- 加载/空/错误/成功/无权限状态走共享状态组件（根级用 `FullscreenState`）；全部 `runtimeEnabled` 应用入口各有且只有一个共享 `ToastProvider`，调用显式传入 `tone`，loading 原位终结。
- 全部 `runtimeEnabled` 应用在后续 401、1 小时 idle 和跨标签页成功退出时进入不可关闭的会话硬门禁；退出失败可重试且不假跳转，「所有应用」门户点击卡片前复核会话。
- 未在 `frontend/apps/*/src` 新增手写壳层/页头/原生控件 class（设计系统护栏测试全部通过）；新增后端能力需要用户操作时，提供对应前端入口。
- 布局回归与本地全 App 滚动回归（`navigation-width.mjs`、`scrolling-acceptance.mjs`）按[浏览器回归说明](../../trada/design-system/test/browser/README.md)运行；涉及特定权限、动态工具条或吸顶遮挡时，在真实页面按「顶部工作区 Tab」与交付坞规则复核。
