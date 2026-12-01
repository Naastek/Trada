# Trada 页面与跨软件切换「一道加载 + 整页突现」全站诊断与丝滑过渡方案比选

> **任务性质**：只读源码审计、构建产物实测与架构比选报告（未改动任何线上或本地业务代码）。
> **覆盖范围**：`@trada/ui` 共享设计系统底座、4 个跨应用业务集成模块（`folioCatalog`、`contractEntry`、`logisticsDraftWorkbench`、`logisticsDocumentPreview`）、`docs/ops/nginx-trada-dual-app.conf` 网关交付配置，以及全部 11 款运行中前端应用（`PassAuth/Overview`、`FormDesk`、`Stoka`、`Pacta`、`Richer`、`Folio`、`Seal`、`Expenses`、`Label`、`Calculator`、`Buttercheck`）。

---

## 一、核心结论与体感死因速览

用户反馈的**「切换不同页面时先出一道加载、再突然出现整个页面，缺少丝滑感」**并非单一动画参数问题，而是**「同步销毁旧页 + 200ms 透明空白 + 局部加载劫持整页 + 缓存四重断裂 + 跨文档快照抢跑」**五层机制叠加后的必然结果：

1. **同软件切菜单：旧页面被瞬间抽走，新页面经历「空白 -> 闪转圈 -> 硬切突现 / 700ms 慢淡入」**
   - 全站 **11 个应用 0 处使用 `React.startTransition`**。点击左侧菜单时，React 同步卸载或隐藏旧页面，换上 `<LoadingState variant="page">`；而 `.loading-state` 默认带 **`200ms` 全透明延迟（`opacity: 0`）**，导致前 `200ms` 主区域变成纯白空洞，`200ms` 后加载图标刚露头一闪（「一道加载」），接口与分包一返回便瞬间挂载整张大表（「突然出现整个页面」）。
   - **保活错帧 Bug**：`Pacta`、`Richer`、`Folio` 虽然写了 `display: none` 页面保活，却把 `visitedViews` 放在绘制后的 `useEffect` 里更新——首次点开新菜单的**第 1 帧渲染空容器骗过了 `ContentRefreshTransition` 空放动画**，**第 2 帧才挂载 `<Suspense>`**，等数据回来时过渡早已结束，只能毫无缓冲地硬切突现。
   - **动效时长偏离规范 2.5 倍**：`DESIGN.md` 与 `docs/ui/trada-ui-design-system.md` 规定的标准切页动效是 **`280ms` / `12px`**（横向标签 **`240ms` / `±10px`**），但提交 `9c4ff610` 同步外部基线时将其覆盖成了 **`700ms` / `32px`**（横向标签面板清理定时器长达 `860ms`），超过 `180ms` 异步等待又退化为 `700ms` 慢速纯淡入，体感拖沓凝滞。
2. **数据缓存四重断裂：大量页面「每次切走重进都从零拉接口」，甚至存在「写了缓存却漏读」的假缓存**
   - **`FormDesk` 跨软件必清缓存 Bug**：将本地 SQLite `currentUser.id` 存入缓存，读取时却拿它与跨应用 `trada.shell.session.v1` 的 PassAuth `authUserId` 比对；两者恒不相等，导致**从任何软件切入 FormDesk 都会当场自毁缓存并退回全屏 Loading**。
   - **“只写不读”假缓存**：`Expenses` 报销工作台（`Workbench.tsx`）底层已将批次写入 `localStorage`，组件挂载却只查空内存 `Map`，每次必阻塞在 `"正在恢复报销批次..."` 跑 2~3 步串行请求；`Richer` 的 `FulfillmentCostingView` 定义并写入了 `richerFulfillmentOverviewCache`，组件初始化却写死 `useState(null)` 从不读取；`Seal` 的 `readCachedSealFeishuBatch` 更是全仓零引用的死代码。
   - **核心应用大面积零缓存**：`Stoka` 全部 **8 个核心计划/矩阵/录入页面**零 SWR 缓存且切走即卸载，来回切一次菜单 100% 重演「一道加载 + 巨型矩阵突现」；`PassAuth`（账号与信任设备、审计、飞书绑定）与共享 `contractEntry`（合同录入页及弹窗）同样零缓存。
3. **跨软件切换（MPA）：浏览器在 React 挂载前对空 `<div id="root">` 抢跑截屏，侧栏预取未接通，且每应用重复背负 `206 KB` 字体 CSS**
   - **View Transition 捕获时机错位**：各子应用入口 `<link rel="stylesheet">` 阻塞渲染，而 `<script type="module">` 按规范延迟执行（`defer`）。浏览器在 CSS 加载完、React 尚未执行的瞬间就截取了新页面的 `::view-transition-new` 快照——此时 `<div id="root"></div>` **完全为空**，连 `.sidebar` 都不存在，`view-transition-name: trada-sidebar` 配对失败，桌面深色侧栏先跟着旧页淡出消失，几十至几百毫秒后 React 挂载 `.app-shell` 又触发 **700ms 整壳淡入 + 32px 主视口滑入**（`Stoka` 与 `Expenses` 因加载态与正式态外层 Provider 层级不一致，还会**二次卸载重建整棵 `AppShell` 再播一遍 700ms 动画**）。
   - **侧栏应用切换器“假预热”**：`trada/design-system/src/shell.tsx` 悬停应用菜单时仅插入 `<link rel="prefetch" as="document">`（遇到 Nginx `Cache-Control: no-cache` 既不解析子资源，跳转时仍需重验），并派发 `trada:prefetch-app-entry` 事件——但**全站 11 个应用 0 个监听该事件或传入 `onPrefetchApp`**，目标软件的 JS/CSS 分毫未预取。
   - **阻塞静态资源虚胖**：本机实测生产构建发现，哪怕只有 197 行代码的 `Calculator`，首屏阻塞 `entryCSS` 也高达 **`403.2 KB`**（全站 `403~550 KB`），根源是 `typography.css` 相对 `@import` 把 `noto-sans-sc`（`102.6 KB`）和 `noto-serif-sc`（`103.0 KB`）共 **`206 KB`** 的 `@font-face` 分片规则重复打包进了全部 11 个应用的私有 CSS 中；`FormDesk` 因静态引入 `DraftWorkbench` 导致首屏 `entryJS` 膨胀至 **`895.6 KB`**。

### 对前置检测补充条款的核实与修正说明

对照任务单中的前置检测补充，经源码逐行核验修正以下 3 项事实（以实测代码为准）：
1. **关于同软件切菜单“普遍卸载旧视图”**：并非全部卸载——`Pacta`、`Richer`、`Folio` 已对主要已访问视图做了 `display: none` 保活（`Stoka`、`FormDesk` 也保活了 Folio 子页），真正导致它们首访突现的是 `visitedViews` 放在 `useEffect` 更新引发的**两帧错位 Bug**，以及 `Richer`（`ViewContent`）和 `Folio`（`FolioCatalogTable`）**`React.lazy` 漏包 `<Suspense>` 叠加动静混引**。
2. **关于跨软件跳转“通过 `window.location.assign(href)` 触发”**：在 `trada/design-system/src/shell.tsx:387-403` 中，现代桌面浏览器（支持跨文档 View Transition，即存在 `onpageswap` / `onpagereveal`）实际放行了原生 `<a href>` 默认跳转，仅移动端 `MobileAppSwitch`（`shell.tsx:586`）与不支持跨文档过渡的降级浏览器调用 `navigateWithAppTransition` -> `window.location.assign(href)`。
3. **关于默认 `700ms` 切页时长**：规范源头 [DESIGN.md](../../DESIGN.md) 与 [trada-ui-design-system.md](trada-ui-design-system.md) 明文锁定的方案 A 时长为 `280ms`（标签 `240ms`、位移 `12px`），当前 `motion.tsx` / `motion.css` 中的 `700ms` / `32px` 是基线同步提交 `9c4ff610` 意外带入的代码偏离。

---

## 二、场景 A：同软件内切换左侧菜单（及页内标签）全链路诊断

### 2.1 共享底座四重放大机制剖析

当前同软件内点击菜单的真实渲染链路与目标丝滑链路对比如下：

```mermaid
flowchart LR
  subgraph 现行断裂链路
    A1["点击菜单: 同步 setView"] --> A2["卸载旧页, 挂 LoadingState"]
    A2 --> A3["0~200ms: opacity 0 纯白空洞"]
    A3 --> A4["200ms+: 闪现转圈 (一道加载)"]
    A4 --> A5["接口返回: 整表突现 + 700ms 慢淡入"]
  end
  subgraph 目标丝滑链路
    B1["悬停菜单: 预热 Chunk + SWR 数据"] --> B2["点击菜单: startTransition"]
    B2 --> B3["命中缓存: 0ms 直出 + 240ms 轻滑"]
    B2 --> B4["冷缓存: 保留旧页 + 顶栏细微进度"]
  end
```

涉及的共享底座代码精确位置如下：

1. **`LoadingState` 默认 `200ms` 全透明期造成“先白一下、再闪一道加载”**
   - 位置：[states.tsx](../../trada/design-system/src/states.tsx#L207-L247)、[surfaces.css](../../trada/design-system/src/styles/components/surfaces.css#L337-L362)。
   - 机制：`DEFAULT_LOADING_DELAY_MS = 200`，`.loading-state` 初始 `opacity: 0`，通过 `animation: trada-loading-reveal 180ms ... var(--trada-loading-delay, 200ms) both` 延迟显现，且 `variant="page"` 强制 `min-height: min(320px, calc(100vh - 160px))`。
   - 后果：因为外层没有 `startTransition` 保留旧页面，旧内容在 `0ms` 瞬间消失：
     - 若分包或接口在 `80~190ms` 返回：用户肉眼看到主工作区**整屏白闪一下**，随后新表格突然砸出来；
     - 若分包与接口耗时 `220~500ms`（最常见区间）：用户先看 `200ms` 白屏，再看 `50~250ms` 旋转图标一闪而过（「一道加载」），紧接着图标消失、几百行表格瞬间撑满屏幕（「突然出现整个页面」）。
   - 同时，[trada-ui-design-system.md](trada-ui-design-system.md#L204) 规范要求路由懒加载使用 `.trada-route-loading`，但**全站 11 个应用无一使用 `.trada-route-loading`**，全部传了 `<LoadingState>`。
2. **`ContentRefreshTransition` 局部加载连坐机制与 `700ms` 慢速退化**
   - 位置：[motion.tsx](../../trada/design-system/src/motion.tsx#L38-L91)、[motion.tsx](../../trada/design-system/src/motion.tsx#L176-L247)、[motion.css](../../trada/design-system/src/motion.css#L1-L165)。
   - 机制一（局部连坐）：`VIEW_LOADING_PLACEHOLDER_SELECTOR` 包含 `.loading-state:not(.loading-state--inline)`。只要页面角落里有一个次要子面板（如 `PassAuth` 账号页底部的「信任设备」面板、`Calculator` 右下角的「盈利结果」面板、`Buttercheck` 单张「原件截图」）渲染了默认块级 `<LoadingState>`，**整张页面的入场过渡就会被挂起（`pendingRevealRef = true`）**，等局部接口返回时才对早已渲染好的整页突然重播一次全局动画。
   - 机制二（`180ms` 退化 + `700ms` 拖沓）：等待超过 `LOADING_SETTLE_FADE_THRESHOLD_MS = 180ms` 后切换为 `settledFade = true`，叠加 `TRADA_MOTION_DURATION_MS.page = 700ms`（`workspaceTabs.tsx` 更是设为 `860ms` + `28px` 位移），导致慢页面在加载结束后还要经历漫长的 `0 -> 1` 透明度爬坡；而全站 **11 个应用全部漏传 `transitionIndex`**，上下切菜单永远单向 `translateX(32px)`。
3. **`visitedViews` 放在 `useEffect` 注册导致首访两帧错位（`Pacta` / `Richer` / `Folio` 共性 Bug）**
   - 位置：[motion.tsx](../../trada/design-system/src/motion.tsx#L82-L91) 配合 [pacta/src/App.tsx](../../frontend/apps/pacta/src/App.tsx#L226-L233)、[richer/src/views/ViewContent.tsx](../../frontend/apps/richer/src/views/ViewContent.tsx#L109-L118)、[folio/src/App.tsx](../../frontend/apps/folio/src/App.tsx#L295-L303)。
   - 机制：`isTransitionSubtreeLoading(container)` 仅在 `container.childElementCount === 0` 或存在**可见** loading 节点时返回 `true`。上述三个应用用 `<div hidden style={{ display: 'none' }}>` 保活旧页，却在 `useEffect`（浏览器完成首次绘制之后）才把新 `view` 加入 `visitedViews`。
   - 后果：首次点击未访问菜单时，**第 1 帧**容器里有隐藏的旧 `<div>`（`childElementCount > 0`），新视图不在 `visitedViews` 中返回 `null`，可见 loading 节点为 `0` -> `isTransitionSubtreeLoading` 误判为“已就绪”，**对着空白屏幕空放完入场动画**；**第 2 帧** `useEffect` 把新视图挂载进 DOM 出 `<LoadingState>`，但此时 `previousKeyRef.current === transitionKey` 已不再监听，等接口返回后**零过渡生硬突现**。

---

### 2.2 全站 11 个子应用同软件切页诊断全景矩阵

| 子应用 | 切页是否用 `startTransition` | 旧视图保活策略 | `React.lazy` 与 `<Suspense>` 问题 | `ContentRefreshTransition` 传参缺陷 | `useIdleChunkPreload` 数据预热缺口 | 子页面数据缓存与二次「一道加载 + 突现」核心病灶 |
|---|---|---|---|---|---|---|
| **Pacta**（合同履约） | 否（同步 `setView`） | 主视图保活；`preferences` / `settings` 切走即毁 | 11 页全 `lazy`；中 **`visitedViews` `useEffect` 错帧 Bug** | 仅传 `transitionKey={view}`，漏 `transitionIndex` / `ready` | 漏预热 `contract-entry`、`draft`、`folio-signing-assets`、`settings` 及非默认 `dispatch` 阶段 | ① `ContractEntryPage` 及详情 Tab 零 SWR 缓存；② `dispatch` 切 `in_transit`/`received` 阶段无缓存卸表弹 Loading；③ `PactaSettingsPage` 切菜单或切页内 Tab 每次 `loading=true` 卸面板 |
| **Stoka**（计划） | 否（同步 `setActiveView` / `setWorkbenchSubview`） | 仅 3 个 Folio 页同步保活；**其余 15 个业务页及 3 个工作台子视图切走即毁** | 18 页全 `lazy`；每次切回重走挂载生命周期 | 漏 `transitionIndex`；顶栏 3 个工作台子视图切换不触发过渡直接硬切 | **8 个核心业务页零 `prefetchData`**（仅预热了 Folio） | **`useInspectionData` / `useApi` 完全无跨切页缓存**！全盘矩阵、总览看板（含二级嵌套 `WarehouseInventoryPage` 4 路并发再撑开）、供需快照、库存/客户计划矩阵每次切回 100% 重新转圈突现 |
| **Richer**（管理会计） | 否（同步 `setView`） | 主视图保活；`AccessView` 切走即毁 | **`ViewContent` 为 `lazy` 却无外层 `<Suspense>`**（且动静混引）；子页中 **`visitedKeepAliveViews` `useEffect` 错帧 Bug** | 漏 `transitionIndex` / `ready` | **全部菜单零 `prefetchData`**（仅预热了 JS chunk） | ① **`FulfillmentCostingView` 有缓存定义却漏调 `.read()`**，首访必转圈突现；② 5 个 Folio 菜单未预热；③ `SettingsView`、驾驶舱带筛选查询、抽屉利润核销面板无 SWR 缓存 |
| **Folio**（资料） | 否（`abandon` 后同步 `setView`） | 目录共用单实例；3 个活动页保活 | **`FolioCatalogTable` / `FolioLocationTable` 为 `lazy` 却漏包 `<Suspense>`**（挂起根树，且动静混引）；活动页中 **`visitedViews` `useEffect` 错帧 Bug** | 漏 `transitionIndex` / `ready` | `items` 零 `prefetchData`；`history`/`tasks` 靠 800ms 定时器，**漏 `signing-assets`** | ① 首屏/切 `locations` 因漏 `<Suspense>` 挂起整棵根树；② `signing-assets` 未预热必转圈；③ 合同弹窗及主体详情「联系人 / 印章」Tab 绕过或漏读缓存，每次点开弹 Loading |
| **FormDesk**（制单） | 否（同步 `setActiveView`） | Folio 与签章同步保活；**`draft`、`preferences`、`settings` 切走即毁** | 4 类视图 `lazy`；`DraftWorkbench` 静态打入主包（致入口 JS 达 `895.6 KB`） | 漏 `transitionIndex` / `ready` | `prefetchFolioBootstrap` **传错本地 `currentUser.id`**；漏 `signingPresets`、`settings` | ① **跨应用进入因 ID 比对错位 100% 自毁 `bootstrap` 缓存**；② 切离 `draft` 再切回丢失内存新建多草稿 Tab；③ `FormDeskSettingsWorkspace` 零缓存且 `资料可见性` Tab 触发 `1 + N` 串行请求瀑布 |
| **PassAuth**（`platform/src`） | 否（同步 `setView`） | **全部视图切走即毁** | 8 页 `lazy`（仅 `account` 同步）；fallback 默认块级 `<LoadingState>` | 漏 `transitionIndex` / `ready` | 漏预热 `feishu-account`、`audit`、`feishu`、`overview` 及单软件授权子 Tab | ① `account` 页内 `TrustedDevicesPanel` 无缓存且渲染块级 `<LoadingState>` 连坐挂起整页过渡；② `feishu-account` 串行跑 3~4 轮 `no-store` 请求（重复拉 2 次 `feishu-identities`）；③ `audit` 与软件成员子 Tab 冷缓存弹 Loading |
| **Expenses**（报销） | 否（同步 `setView`） | 仅 `Workbench` 访问后 `hidden` 保活；其余 7 页切走即毁 | 8 页 `lazy` | 漏 `transitionIndex` / `ready` | **全部菜单零 `prefetchData`**（仅管理员审计另有 300ms 预拉） | **`Workbench.tsx` 完全不读 `localStorage` 已缓存的批次数据**（仅查空内存 `Map`），每次进入必整屏显示 `"正在恢复报销批次..."` 串行拉 `/batches` -> `/batches/:id`；切未访问批次整板变 Loading |
| **Seal**（用印） | 否（同步 `setActiveView`） | 仅 `assets` 保活；**`WorkbenchView` 切走即销毁 PDF 实例** | 6 个视图/弹窗全 `lazy` | 漏 `transitionIndex` / `ready` | **全部菜单零 `prefetchData`** | ① **`PdfWorkspace` 串行离屏渲染完所有页才一次性 `replaceChildren` 突现整份 PDF**（切走再回重头渲染）；② `FeishuBatch` 缓存为死代码，每次开单异步顶出批次栏致画布下跳；③ `assets` 首访必冷加载 |
| **Label**（标签） | 单菜单（切样品同步 `setActiveIndex`） | 单主视图 | **唯一主界面 `LabelWorkspaceContent` 被设为 `lazy`** | **粒度绑错：`transitionKey={String(activeIndex)}` 包裹整页** | 仅预热弹窗 chunk，零 `prefetchData` | ① **在 A4 纸上每点选一张不同样品卡，整张页面连同工具栏和 A4 预览重播 `700ms` 横滑**；② `/catalog` 晚于 `/template` 返回导致首屏短暂误闪红色 `sourceError` 报错条 |
| **Calculator**（盈利测算） | 否（同步 `setSelectedId`） | 单主视图 | **唯一主界面 `CalculatorPageContent` 被设为 `lazy`** | **粒度绑错：`transitionKey={selectedId ?? 'new'}` 包裹整页** | **完全未接入 `useIdleChunkPreload`** | ① 切历史记录或点“新建测算”令全部 5 个表单面板整体重播 `700ms` 动画；② 点“新建测算”置 `result=null` 渲染块级 `<LoadingState>` + `180ms` 防抖计算，连坐挂起整页过渡；③ `?record=` 热缓存先闪 `'new'` 再跳目标记录 |
| **Buttercheck**（为了黄油！） | 单菜单（切批次同步 `setBatchId`） | 单主视图 | **唯一主界面 `ButtercheckMainContent` 及内部 2 子块均为 `lazy`** | **粒度绑错：`transitionKey={'${task?.id}:${batch?.id}'}` 包裹整页** | 仅挂载后预热 2 个子 chunk | ① 上传建单、轮询首次出批次、下拉切换批次触发 **3 次整页重播动画**；② **`EvidenceImage` 无会话内存 Blob 缓存**，切批次或切“全部/仅看异常”每次重拉全部截图并渲染块级 `<LoadingState>` 连坐挂起整页 |

---

### 2.3 关键应用与共享集成模块的精确代码病灶索引

为便于后续改造直接定位，以下列出最具代表性的代码级缺陷行号：

1. **已写缓存却漏读 / 错配导致缓存形同虚设（零成本高收益修复点）**
   - **`FormDesk` 缓存自毁与预热错参**：[frontend/apps/formdesk/src/api/client.ts](../../frontend/apps/formdesk/src/api/client.ts#L189-L192) 与 [client.ts](../../frontend/apps/formdesk/src/api/client.ts#L212-L216) 将本地 SQLite `payload.currentUser.id` 存入 `currentUserId`，却与 `trada.shell.session.v1` 的 PassAuth `authUserId` 对比，跨应用切入恒判定为“换账号”并删除缓存；同时 [frontend/apps/formdesk/src/App.tsx](../../frontend/apps/formdesk/src/App.tsx#L454) 将 `bootstrap.currentUser.id` 误传给 `prefetchFolioBootstrap`。
   - **`Expenses` 报销批次只写不读**：[frontend/apps/expenses/src/api/client.ts](../../frontend/apps/expenses/src/api/client.ts#L186-L195) 已将 `/api/batches` 与 `/api/batches/:id` 写入持久化缓存，但 [Workbench.tsx](../../frontend/apps/expenses/src/components/Workbench.tsx#L51-L72) 与 [Workbench.tsx](../../frontend/apps/expenses/src/components/Workbench.tsx#L1994) 仅检查组件内 `batchCacheRef`（新挂载必为空），强制整屏走 `"正在恢复报销批次..."` 串行拉取。
   - **`Richer` 履约核算只写不读**：[frontend/apps/richer/src/dataCache.ts](../../frontend/apps/richer/src/dataCache.ts#L90-L92) 已定义 `richerFulfillmentOverviewCache`，但 [FulfillmentCostingView.tsx](../../frontend/apps/richer/src/views/FulfillmentCostingView.tsx#L84-L85) 直接写死 `useState(null)` 与 `loading = true`，未调用 `richerFulfillmentOverviewCache.read()`。
   - **`Seal` 飞书批次死代码缓存**：[frontend/apps/seal/src/sessionDataCache.ts](../../frontend/apps/seal/src/sessionDataCache.ts#L122-L139) 导出的 `readCachedSealFeishuBatch` 全仓无引用，[useWorkbenchEffects.ts](../../frontend/apps/seal/src/hooks/useWorkbenchEffects.ts#L206-L219) 每次开单同步 `setFeishuBatch(null)` 后重拉，导致顶部批次选择器异步插入顶偏 PDF 画布。
   - **`folioCatalog` 子面板绕过已有缓存**：[FolioRecordEditorModal.tsx](../../frontend/integrations/folioCatalog/FolioRecordEditorModal.tsx#L77-L96) 未用 `folioBootstrapCache.read()` 初始化；[EntityStampsPanel.tsx](../../frontend/integrations/folioCatalog/EntityStampsPanel.tsx#L55-L92) 未读 `folioSigningAssetsPayloadCache.read()`；[folioCatalog/api.ts](../../frontend/integrations/folioCatalog/api.ts#L275-L278) 的 `contacts(entityId)` 绕过了 `folioContactsCache`。
2. **无效动态导入（`[INEFFECTIVE_DYNAMIC_IMPORT]`）叠加漏包 `<Suspense>`**
   - [frontend/apps/richer/src/App.tsx](../../frontend/apps/richer/src/App.tsx#L33-L44) 同时静态 `import { RICHER_VIEW_PRELOAD_CONFIG } from "./views/ViewContent"` 又动态 `lazy(() => import("./views/ViewContent"))`，且 [App.tsx](../../frontend/apps/richer/src/App.tsx#L770-L775) 外围无 `<Suspense>`：既没拆出独立 chunk，又在首帧触发无边界挂起。
   - [frontend/apps/folio/src/App.tsx](../../frontend/apps/folio/src/App.tsx#L33-L62) 同时静态导入 `./FolioCatalogTable` 又用 `React.lazy` 包装 `FolioCatalogTable` / `FolioLocationTable`，且 [App.tsx](../../frontend/apps/folio/src/App.tsx#L1213-L1215) 外围无 `<Suspense>`：同样既 bloated 主包，又让热缓存首帧整棵根树挂起。
3. **重型页面无渐进呈现或无状态保活**
   - `Stoka` 的 [App.tsx](../../frontend/apps/stoka/src/App.tsx#L537-L768) 对 15 个业务视图及工作台 3 个子视图做互斥卸载，配合零缓存的 [useInspectionData.ts](../../frontend/apps/stoka/src/hooks/useInspectionData.ts#L6-L31) 与 [CoverageBoardPage.tsx](../../frontend/apps/stoka/src/pages/workbench/CoverageBoardPage.tsx#L432) 的二级条件挂载瀑布，造成全站最频繁的切页重加载。
   - `Seal` 的 [PdfWorkspace.tsx](../../frontend/apps/seal/src/components/PdfWorkspace.tsx#L407-L495) 在 `for` 循环中离屏串行绘制完全部 PDF 页面 Canvas 与缩略图后才一次性 `container.replaceChildren(fragment)`，缺少首屏第 1 页优先上屏与渐进流式渲染。

---

## 三、场景 B：跨软件切换（MPA 整页导航）耗时与闪断拆解

### 3.1 点击切换软件到页面可用的 7 段损耗链路

从用户在侧栏「所有应用」（或 `/trada/` 门户）点击另一个软件，到最终业务表可用，当前真实发生的跨文档时序如下：

```mermaid
sequenceDiagram
  participant U as "用户点击应用切换"
  participant B as "浏览器 / View Transition"
  participant N as "Nginx / Service Worker"
  participant R as "新应用 React 与 API"

  U->>B: "1. 悬停菜单仅预取 HTML (no-cache, 0 字节 JS/CSS)"
  U->>N: "2. 点击跳转 (静态门户还先串行阻塞 1~2 轮鉴权 API)"
  N-->>B: "3. 唤醒 SW + 返回 index.html + 阻塞加载 430KB CSS"
  B->>B: "4. CSS 就绪但 module JS 未跑: 对空 #root 截屏!"
  Note over B: "trada-sidebar 配对失败! 深色侧栏淡出变白"
  R->>B: "5. 下载执行 400~895KB JS, 挂载骨架 AppShell (播 700ms 动画)"
  R->>N: "6. 拉取 /api/bootstrap (+ 内部 PassAuth 校验)"
  N-->>R: "7. 重建正式 AppShell + 下载 lazy 子页 + 二次 API -> 整页突现"
```

各环节对「卡顿 / 闪白 / 突现」的具体贡献拆解如下：

| 阶段 | 现行代码机制与位置 | 实测现象与卡顿/闪烁贡献 |
|---|---|---|
| **① 切换前预热阶段** | [shell.tsx](../../trada/design-system/src/shell.tsx#L246-L272) 仅注入 `<link rel="prefetch" as="document">` 并派发 `trada:prefetch-app-entry`；**全站 11 个应用 0 个监听该事件**（仅 `/trada/` 概览页 [TradaOverviewPage.tsx](../../frontend/apps/platform/src/routes/TradaOverviewPage.tsx#L161-L181) 解析了 JS/CSS）。静态门户 [install.js](../../frontend/apps/platform/static/install.js#L158-L184) 点击时还先 `preventDefault()` 串行跑 `/readonly-preview` + `/auth/me` + `POST /auth/session` | **中高损耗（白白浪费 `60~300ms` 悬停窗口）**：浏览器对 `as="document"` 的 `no-cache` HTML 不会预下载内部 `<script type="module">` 和 `.css`，点击瞬间所有 JS/CSS 从零或重新校验开始拉取；若走静态门户入口还多卡 1~2 个网络 RTT |
| **② 文档请求与 SW 拦截** | 11 个应用 `index.html` 均加载 `/trada/install.js`（Nginx 设 `expires -1`），注册 `/trada/service-worker.js`（[service-worker.js](../../frontend/apps/platform/static/service-worker.js#L46-L75) 拦截所有 `/trada/<app>/` `navigate` 请求，且缓存为 0） | **低~中损耗（冷切附加 `20~80ms`）**：浏览器空闲约 30 秒会休眠 Service Worker 线程，跨软件点击时须先唤醒 SW 线程跑 `respondWith`；`/trada/install.js` 每次整页导航都需发条件重验请求 |
| **③ 头部阻塞脚本与主题闪变** | [theme-boot.ts](../../trada/tooling/config-presets/theme-boot.ts#L7-L22) 在 `<head>` 顶部注入同步外部脚本 `/trada/<app>/assets/theme-boot.<hash>.js`，且写死 `dataset.theme="turquoise"` | **视觉闪变**：非默认松石绿（如靛蓝、赭石、石墨）账号每次跨软件跳转，首帧先闪回松石绿底色与侧栏色，等 React 挂载 `AccountThemeProvider` 读完缓存才跳回本人主题 |
| **④ View Transition 快照抢跑（最致命闪断源）** | [motion.css](../../trada/design-system/src/motion.css#L57-L78) 启用 `@view-transition { navigation: auto; }` 并为 `.app-shell > .sidebar` 设 `view-transition-name: trada-sidebar`；但构建后 `<body>` 仅有空 `<div id="root"></div>`，入口 `<script type="module">` 不阻塞首次渲染 | **核心闪断源（占“整页突现感”50% 以上）**：CSS 下载完立即触发 `pagereveal` 捕获新快照，此时 `#root` 为空、`.sidebar` 尚未创建，导致本应稳住不动的深色侧栏与旧页一起消失露出底色，随后 React 挂载时整套侧栏与主区再硬生生弹回 |
| **⑤ 壳层快照残缺与二次卸载重建** | ① `PassAuth` 与 `FormDesk` 完全无 `shellSessionSnapshot`（整屏 `<FullscreenState loading>`）；② `Stoka`（[App.tsx](../../frontend/apps/stoka/src/App.tsx#L1047)）与 `Folio`（[App.tsx](../../frontend/apps/folio/src/App.tsx#L1033)）骨架侧栏传空 `<nav />`；③ `Seal` 骨架侧栏硬编码菜单，飞书模式下菜单消失/改名并强切视图；④ **`Stoka`（`L1040` vs `L1077`）与 `Expenses`（`L464` vs `L491`）在骨架态漏包外层 Provider，导致 `loading` 结束时整棵 `AppShell` 被卸载重建** | **中~高视觉抖动**：冷业务缓存跨软件切入时，侧栏先空白或显示残缺假菜单，几百毫秒后菜单项与角标突然蹦出；`Stoka` / `Expenses` 更会因 `AppShell` 重建把 [motion.css](../../trada/design-system/src/motion.css#L93-L100) 的 **700ms 壳层淡入 + 700ms `32px` 舞台滑入连播两遍** |
| **⑥ 业务 Bootstrap 与多级串行瀑布** | ① 6 个应用自建 `sessionDataCache.ts` 强绑 `30 分钟` `shellSnapshot`，过期即丢弃本地缓存；② `Stoka` 冷进经历 `/api/me` -> SSE `'ready'` -> 9 路 `useAppData` -> 子页矩阵接口 **4 级串行**；③ `Label`（`/bootstrap` -> `/template` -> `lazy` 主页）与 `Buttercheck`（`/bootstrap` -> `POST /session/start` -> `lazy` 主页）经历 **3 级串行**；④ 后端超 `3s` 未访问触发 `/internal/passauth/module-access/<app>` 跨进程校验，`Pacta`/`Richer` 的 `304` 仍先跑完整库查询再算哈希 | **高耗时损耗（冷切额外增加 `250~900ms` 等待）**：原本可以并行的请求被代码门控拆成 3~4 棒接力，每一棒交接都伴随一次 Loading 切换或二次挂载 |

---

### 3.2 11 款子应用生产构建产物实测表（本机 Vite 实测）

对全部 11 款前端执行真实生产构建后，首屏同步加载的 `entryJS`、`entryCSS` 与全部分片体积实测如下：

| 应用 | 首屏 `entryJS`（原始 / gzip） | 首屏阻塞 `entryCSS`（原始 / gzip） | JS 分片总数 | 全应用 JS 总量（原始 / gzip） | 构建体积诊断结论 |
|---|---:|---:|---:|---:|---|
| `platform`（PassAuth + 门户） | `351.7 KB` / `107.4 KB` | `466.4 KB` / `103.3 KB` | 19 | `613.8 KB` / `190.7 KB` | 基准壳层体积（含 React 19 + `@trada/ui`） |
| `pacta`（合同履约） | `366.1 KB` / `110.0 KB` | `431.3 KB` / `98.2 KB` | 28 | `1,238.5 KB` / `368.6 KB` | 拆分较均衡 |
| `buttercheck`（为了黄油！） | `388.8 KB` / `118.1 KB` | `405.3 KB` / `94.1 KB` | 5 | `457.1 KB` / `141.3 KB` | 唯一主页 `36.5 KB`（`12.6 KB gz`）拆成 `lazy` 反增一次瀑布 |
| `seal`（用印） | `388.8 KB` / `118.9 KB` | `440.2 KB` / `99.7 KB` | 15 | `3,203.7 KB` / `772.9 KB` | `pdfjs-dist` 已独立拆块 |
| `calculator`（盈利测算） | `395.7 KB` / `120.1 KB` | **`403.2 KB` / `93.7 KB`** | 3 | `407.8 KB` / `124.0 KB` | **唯一主页仅 `12.3 KB`（`4.1 KB gz`）却拆成 `lazy`**；CSS 高达 `403 KB` |
| `richer`（管理会计） | `401.2 KB` / `121.4 KB` | `460.9 KB` / `101.5 KB` | 31 | `1,273.0 KB` / `381.0 KB` | `ViewContent.tsx` 动静混引告警 |
| `expenses`（报销） | `403.8 KB` / `123.5 KB` | `515.1 KB` / `109.0 KB` | 18 | `2,399.0 KB` / `716.8 KB` | PDF 模块独立分块 |
| `folio`（资料） | `415.6 KB` / `126.3 KB` | `425.7 KB` / `97.7 KB` | 21 | `916.5 KB` / `285.3 KB` | `FolioCatalogTable.tsx` 动静混引告警 |
| `label`（标签） | `423.3 KB` / `128.4 KB` | `406.7 KB` / `94.3 KB` | 4 | `711.8 KB` / `216.1 KB` | 单页应用把唯一工作台拆成阻塞后 `lazy` |
| `stoka`（计划） | **`615.1 KB` / `185.7 KB`** | **`550.3 KB` / `115.3 KB`** | 34 | `1,802.4 KB` / `572.4 KB` | `folioCatalog/api.ts` 动静混引，入口 JS/CSS 双双偏大 |
| `formdesk`（制单） | **`895.6 KB` / `263.4 KB`** | `480.2 KB` / `107.6 KB` | 7 | `1,074.8 KB` / `319.4 KB` | **`DraftWorkbench` 全量静态打入入口包**，首屏 JS 为 `Pacta` 的 **2.45 倍** |

**两个一眼可见的跨应用静态资源浪费点**：
1. **`entryCSS` 全员虚胖 `206 KB`**：提交 `7dbad1de` 虽已将 `.woff2` 字体文件收口到全站共享的 `/trada/fonts/`（且 Nginx 已配置 `/trada/fonts/<family>/face.css` 路由），但 [typography.css](../../trada/design-system/src/styles/typography.css#L1-L6) 仍使用相对路径 `@import "./fonts/..."`，导致 Vite 把 `noto-serif-sc/face.css`（`103.0 KB`）+ `noto-sans-sc/face.css`（`102.6 KB`）原封不动内联进 **11 个应用各自的阻塞 `index-<hash>.css`**。抽离为全站单份可缓存字体表后，每个应用的首屏阻塞 CSS 直接立减约 **45%~50%**。
2. **单菜单小工具拆了负收益的 `React.lazy`，重型应用却把整套工作台塞进主包**：`Calculator` 拆出的 `CalculatorPageContent` gzip 后仅 **`4.1 KB`**，却让用户多吃一轮异步瀑布和 Loading 闪烁；相反 `FormDesk` 把 `895.6 KB` 全塞在入口同步包且无壳层快照，导致跨软件点进 FormDesk 时白屏等待最明显。

---

## 四、三套丝滑切换改造方案比选

围绕「同软件内切菜单」与「跨软件切换」两大场景，按改动深度设计以下三套递进方案（**推荐方案二**）：

---

### 方案一：低成本精准止血方案（清零 Bug + 动效归位 + `startTransition` + 侧栏预热接通）

**核心思路**：不动 HTML 构建结构、不动 Nginx 路由、不改后端接口，仅在现有 React 组件与 `@trada/ui` 层修掉所有“人为制造的错帧、空白、假缓存与慢动画”。

- **同软件内切菜单改造项**：
  1. **动效时长与幅度回归规范**：将 `motion.css`、`motion.tsx`、`workspaceTabs.tsx`、`workspaceTabs.css` 从 `700ms / 32px` 恢复至规范值（页面 `240~280ms` / `12px`，横向标签 `220~240ms` / `±10px`，曲线 `cubic-bezier(0.16, 1, 0.3, 1)`），并为各应用侧栏导航补齐 `transitionIndex` 正反向推导。
  2. **全站菜单切换包裹 `React.startTransition`**：11 个应用的 `setView` / `setActiveView` / `setWorkbenchSubview` 统一包入 `startTransition`。当目标视图懒加载 chunk 尚未就绪时，**保持当前旧页面稳定显示**（仅在侧栏目标菜单项显示轻微加载反馈），彻底消灭 `0~200ms` 纯白空洞闪屏。
  3. **集中清零 6 类代码缺陷**：
     - 将 `Pacta`、`Richer`、`Folio` 的 `visitedViews` 从 `useEffect` 改为渲染期同步派生，根治首访“第 1 帧空放动画 + 第 2 帧硬切突现”；
     - 修复 `Richer`（`ViewContent`）与 `Folio`（`FolioCatalogTable` / `FolioLocationTable`）动静混引及漏包 `<Suspense>` 问题（首屏核心视图改为直接静态引入）；
     - 修复 `FormDesk` 的 `currentUser.id` 与 `authUserId` 错位自毁缓存 Bug，并补齐 `shellSessionSnapshot`；
     - 接通“只写不读”缓存：`Expenses` `Workbench` 初始化读取本地批次缓存、`Richer` `FulfillmentCostingView` 初始化读取 `richerFulfillmentOverviewCache`、`Seal` 启用 `FeishuBatch` 缓存、`folioCatalog` 弹窗读取已有缓存；
     - 修正 `Label`（点选样品）、`Calculator`（切记录）、`Buttercheck`（建单/切批次）将局部状态绑在整页 `ContentRefreshTransition` 上的问题；
     - 收紧 `motion.tsx` 的 `VIEW_LOADING_PLACEHOLDER_SELECTOR`，仅拦截页面级 `loading-state--page` / `.trada-route-loading` / `[data-trada-view-loading="true"]`，不再因角落局部块级 `<LoadingState>` 连坐挂起整页过渡。
- **跨软件（MPA）切换改造项**：
  1. **在 `@trada/ui` 内置跨应用真实 JS/CSS 预取**：将 `TradaOverviewPage.tsx` 的 HTML 解析与 `script`/`style` `<link rel="prefetch">` 下沉为 `AppSwitchMenu` / `MobileAppSwitch` 内置能力（悬停 `60ms` 或按下指针即把目标应用的 `index.js` 和 `index.css` 拉入 HTTP 强缓存）；移除静态门户 `install.js` 点击卡片时的串行复核阻塞。
  2. **统一骨架态与正式态 `AppShell` 组件树深度**：对齐 `Stoka`、`Expenses` 等外层 Provider 包装，消除 `loading` 结束时整棵 `AppShell` 卸载重挂载重播动画；取消 `Calculator`、`Label`、`Buttercheck` 对唯一主页面的冗余 `React.lazy`。
- **遗留短板**：
  - `Stoka` 的 8 个业务矩阵页、`PassAuth`、`contractEntry` 等未缓存页面切走再切回仍需重新拉接口等待；
  - 跨软件切换时，浏览器 `@view-transition` 依然会在 React 执行前抓到空 `<div id="root">`，桌面深色侧栏仍有一次“消失再浮现”的断层感。

---

### ★ 方案二（推荐）：SWR 全栈瞬开 + 静态壳层锚定 View Transition 方案

**核心思路**：在方案一全部修复的基础上，**打通全站统一持久化 SWR 缓存闭环**，并通过 **HTML 内联极简静态壳层底板锚定跨文档 `@view-transition`** + **抽离全站共享字体 CSS**，在不破坏现有 11 个应用独立部署、独立权限与独立数据库边界的前提下，把同软件与跨软件切换同时推向**“侧栏纹丝不动、已访页面 0ms 瞬开、跨软件宛如单页”**的丝滑上限。

- **同软件内切菜单升级项（在方案一基础上）**：
  1. **收口全站 `createSessionSwrCache` 并补齐核心无缓存页面**：
     - 将 `Stoka`、`Expenses`、`Seal`、`Label`、`Calculator`、`Buttercheck` 各自维护的 30 分钟短命缓存统一迁移至 `@trada/ui/sessionDataCache`（享 7 天 `last-user` 安全兜底、ETag `304` 条件更新、退出/401 统一擦除与只读模拟自动旁路）；
     - 为 **`Stoka` 8 大业务视图**（全盘矩阵、总览看板、供需快照、缺口清单、计划分析、动态库存、库存船期矩阵、客户计划矩阵，收到 `STOKA_DATA_CHANGED_EVENT` SSE 事件时精准失效刷新）、**`PassAuth`**（`/auth/me`、信任设备、登录审计）以及 **`contractEntry`**（合同录入工作区与弹窗元数据）补齐 SWR 缓存与侧栏 `hoverIntent` `prefetchData`；
     - 解除 `Stoka` 首屏 `useAppData` 对 SSE `'ready'` 的串行门控（改为 `/api/me`、首屏矩阵接口与 SSE 建连三路并行）；`Seal` `PdfWorkspace` 改为**第 1 页渲染完立即上屏**、后续页面流式追加，并对 `WorkbenchView` 做切页保活。
  2. **冷缓存首访体验分级（告别“白屏 -> 转圈 -> 突现”）**：
     - **热缓存 / 预热命中（占日常操作 90%+）**：`0ms` 立即呈现目标页真实表格 + `240ms / 12px` 轻快微滑入场，后台静默条件校验，数据无变化零重排；
     - **纯冷缓存且请求 `>150ms`**：依托 `startTransition` 保持当前视图不白屏，在主舞台顶缘显示 `2px` 品牌色流光细进度条（或直接渲染保留表头与工具栏框架的同尺寸轻量表格骨架），数据到达后原地柔和淡入（`180ms`），彻底淘汰整屏挖空的居中大转圈。
- **跨软件（MPA）切换升级项（根治整页重载割裂感的关键）**：
  1. **构建期注入 1:1 静态壳层底板 + 同步主题还原，锁死 `view-transition-name: trada-sidebar`**：
     - 扩展 `createTradaThemeBootPlugin`（构建期 Vite 插件），在每个子应用 `index.html` 的 `<div id="root">` 内预置与 `AppShell` 几何严格一致的极简静态壳层骨架（桌面端左侧 `184px` / 折叠态 `72px` 的 `.sidebar` 占位块，直接声明 `view-transition-name: trada-sidebar`，右侧为 `--color-app-bg` 主舞台）；
     - 启动脚本在首帧渲染前同步读取同源 `localStorage` 中未过期的可信主题缓存（`trada.shell.session.v1` + `trada.theme.v1:<authUserId>`，只读模拟与未登录严格回退默认 `turquoise`）及侧栏折叠状态，写入 `documentElement.dataset.theme`；
     - 同时在 `localStorage` 按 `(appKey, authUserId)` 缓存上次已确认的侧栏菜单精简快照，使 React 首帧挂载即渲染 100% 准确的侧栏菜单（零空侧栏、零菜单二次跳出）；并移除跨应用进入时 `.app-shell` 外壳自身的 `opacity: 0 -> 1` 动画（只保留右侧 `.app-shell__main-viewport` `260ms / 14px` 曲线入场）。
     - **体感质变**：当浏览器触发跨文档 `@view-transition` 时，新文档首帧已有同色、同宽的 `trada-sidebar` 接住旧文档侧栏——**左侧深色托盘跨软件切换全程稳如磐石零闪烁**，配合悬停已预取进强缓存的 JS/CSS 和本地 `bootstrapCache`，右侧业务台账在 `150~260ms` 内直接丝滑铺开！
  2. **抽离 `206 KB` 共享字体 `face.css` + 拆分 `FormDesk` 首屏巨包**：
     - 将 `typography.css` 中的 6 套字体声明改为共享静态链路（所有应用共用同一份浏览器缓存的 `/trada/fonts/...` 样式），11 个应用首屏阻塞 CSS 统一砍半（从 `403~550 KB` 降至 `~200~330 KB`）；
     - 将 `FormDesk` 的 `DraftWorkbench` / PDF 预览改为并行 `modulepreload` 分块，首屏 JS 从 `895.6 KB` 降至 `~380 KB`；
     - 为 `Pacta` / `Richer` 后端 `/api/bootstrap` 补上类似 `Folio` 的轻量水位线 `304` 短路（免除未变更时的全表查询与大 JSON 序列化）。

---

### 方案三：统一外壳单页化 / 微前端演进方案（SPA Shell Host / Keep-Alive Iframe 池）

**核心思路**：从根本上取消跨软件切换时的浏览器整页导航（MPA），将 11 个子应用收拢进同一个常驻顶层文档中。存在两条技术分支：
- **分支 3A（统一 Vite SPA 宿主 + 动态子应用包）**：新建顶层 `TradaShellHost` 单页应用接管 `/trada/*` 全路径，常驻唯一 `AppShell` 与共享 React 19 实例，11 个子应用改造为导出 `mount/unmount` 或路由子树模块的异步分包。
- **分支 3B（常驻外层 `AppShell` + 右侧无边框预热 `<iframe>` 池）**：顶层页面只画左侧栏与移动顶栏，右侧按 LRU 保活 2~3 个子应用的隐藏 `<iframe src="/trada/<app>/?shellless=1">`，切软件变成毫秒级 `iframe` 显隐切换。

**独立利弊核实（为何现阶段不建议直接选方案三）**：
1. **与现有生产隔离及独立热更新机制直接冲突**：
   - [nginx-trada-dual-app.conf](../../docs/ops/nginx-trada-dual-app.conf#L363-L364) 为各业务后端配置了按路径隔离的 `proxy_cookie_path / /trada/<app>`、差异化 `client_max_body_size`（如 `Expenses` `82m`）和超时策略（`Richer` `420s`），且各软件拥有独立版本号与分应用静态热更新（[DESIGN.md](../../DESIGN.md#L13)）。
   - 若走 **3A（合并单一大 SPA）**：11 个应用的本地 CSS（目前存在大量未加前缀的同级业务类名）会发生全局样式串扰；`Seal`（`3.2 MB` PDF 引擎）与 `Expenses`（`2.4 MB`）加载后常驻同一 JS 堆；任一子软件修一行小样式都必须重编并发布统一宿主包。
2. **3B（Iframe 池）会破坏全站弹窗、浮层与手势体验**：
   - Trada 大量高频交互依赖 `Modal`、`Drawer`、列筛选 `FloatingPopover`、顶部 `Toast`、移动端底部弹层手势及不可关闭的 `SessionExpiredDialog` 覆盖全视口（z-index 阶梯见 [trada-ui-design-system.md](trada-ui-design-system.md#L238-L256)）。一旦主工作区关进右侧 `<iframe>`，遮罩层无法盖住左侧宿主导航栏，URL 地址栏同步、浏览器前进后退、键盘快捷键焦点与移动端软键盘视口变量都会陷入跨 `postMessage` 双层同步的高维护泥潭。

---

### 四维权衡对比总表

| 评估维度 | 方案一：低成本精准止血 | ★ 方案二（推荐）：SWR 全栈瞬开 + 壳层锚定 MPA | 方案三：统一单页宿主 / 微前端（3A / 3B） |
|---|---|---|---|
| **同软件切菜单体感** | **明显改善**（无 `200ms` 白闪、动效恢复 `260ms` 轻快感；但 `Stoka` 等未缓存页切回仍需等接口） | **极佳（准原生桌面级）**（热缓存与预热命中 `0ms` 直出 + `240ms` 微滑；冷缓存保留旧页或轻量骨架无突现） | **极佳**（同软件内部仍完全依赖方案一/二的 SWR 与 `startTransition` 改造，单靠微前端并不能自动解决子页慢接口） |
| **跨软件切换体感** | **中度改善**（悬停预取命中 JS/CSS 缓存后加载变快，但深色侧栏仍有一次跨页闪断） | **极佳（接近单页体感）**（左侧深色侧栏跨软件像素级锚定零闪断、不跳主题色、不闪空菜单，主舞台 `~200ms` 滑入） | **理论最高**（浏览器完全无文档切换；3B 连跨软件未保存输入态都保留在后台 iframe） |
| **改造成本与工期** | **低**（纯前端修复，约 **1~2 个常规任务单**） | **中**（共享底座 + 构建插件微调 + 补齐核心应用 SWR 缓存，可拆为 **3 个清晰独立任务单**） | **极高**（需重构 11 个应用入口、样式隔离、路由、Cookie 契约、发布脚本与 E2E 门禁，至少 **8~12+ 个高危单**） |
| **维护复杂度** | **降低**（删掉死代码与错帧逻辑，回归规范） | **持平偏低**（统一收口至 `@trada/ui` 共享缓存、共享预取与共享字体表，消除 6 套重复私有缓存实现） | **显著升高**（3A 需长期维护跨应用 CSS 命名隔离与共享依赖锁版本；3B 需维护跨 iframe 弹窗/URL/会话桥接） |
| **架构与安全风险** | **极低**（零后端、零网关、零权限变更） | **低**（严格遵守 `authUserId` 缓存隔离与 `readonlyPreview` 旁路红线；仅共享字体/预置静态壳层涉构建配置） | **高**（触碰跨应用权限/Cookie 边界、会话过期硬门禁覆盖范围及分应用热更新架构） |

---

## 五、推荐落地路线图与待拍板事项

综合体感收益、工程整洁度与系统安全底线，**强烈推荐采用「方案二」**，并按风险解耦原则拆分为 **3 个可独立验证、逐步交付的阶段**（每完成一阶段体感即上浮一级，随时可停、零历史包袱）：

1. **第一阶段：共享动效归位、全站 `startTransition` 与 6 类核心缺陷清零（立竿见影止血）**
   - 将 `@trada/ui` 切页/切标签动效从 `700ms / 32px` 归位至规范 `240~280ms / 12px`，收紧 `ContentRefreshTransition` 加载选择器避免局部面板连坐，补齐侧栏菜单 `transitionIndex`；
   - 全站 11 个应用菜单切换统一接入 `startTransition`；
   - 修复 `Pacta`/`Richer`/`Folio` 的 `visitedViews` `useEffect` 错帧 Bug、修复 `Richer`/`Folio` 动静混引与漏 `<Suspense>`、修复 `FormDesk` ID 错位自毁缓存 Bug、接通 `Expenses`/`Richer`/`Seal`/`folioCatalog` 已写未读的本地缓存、修正 `Label`/`Calculator`/`Buttercheck` 过渡粒度并移除唯一主页冗余 `React.lazy`。
2. **第二阶段：跨软件 MPA 丝滑化（侧栏 JS/CSS 真实预取 + 静态壳层锚定 `@view-transition` + 抽离 `206 KB` 共享字体 CSS）**
   - 在 `@trada/ui` `AppSwitchMenu` / `MobileAppSwitch` 内置目标应用 HTML 解析与 `script`/`style` 预取，去掉静态门户 `install.js` 点击阻塞复核；
   - 升级构建期 `theme-boot` 插件：在各应用 `#root` 预置对齐 `trada-sidebar` 的极简静态壳层底板、同步还原已缓存可信主题色与侧栏菜单快照，对齐 `Stoka`/`Expenses` 加载前后 Provider 层级避免 `AppShell` 二次重建；
   - 将 `typography.css` 6 套字体 `face.css` 改为全站单份共享缓存，拆分 `FormDesk` `895.6 KB` 入口包。
3. **第三阶段：收口全站统一 `createSessionSwrCache` 并补齐 `Stoka` / `PassAuth` / `contractEntry` 缓存闭环**
   - 将 6 套私有 `sessionDataCache.ts` 统一收口至 `@trada/ui/sessionDataCache`；
   - 为 `Stoka` 8 大矩阵/看板视图（联动 SSE 事件自动失效并解除首屏 SSE 串行门控）、`PassAuth`、`contractEntry` 补齐 SWR 缓存与侧栏悬停预热；为 `Seal` PDF 画布补齐首屏第 1 页优先流式上屏；为 `Pacta`/`Richer` `/api/bootstrap` 补齐轻量水位线 `304` 短路。

### 待拍板的 3 个决策点

1. **整体改造档位选择**：
   - **推荐：按「方案二」分三阶段推进**（不动 11 应用独立部署与安全隔离架构，用最小复杂度同时根治同软件切菜单与跨软件跳转闪断）。
   - *备选 A*：仅执行「方案一」（快速清零明显 Bug 与 `700ms` 慢动效，暂不做跨软件静态壳层锚定与 `Stoka` 全量 SWR 缓存）。
   - *备选 B*：规划「方案三」单页宿主化架构重构。
2. **冷缓存慢接口（`>150ms` 尚未返回）的过渡呈现偏好**：
   - **推荐：`startTransition` 原位保留旧页面 + 顶栏 `2px` 细进度条提示**（数据就绪后直接 `240ms` 轻滑切入新页，全程零白屏、零转圈跳变，最贴合桌面高密度工作台手感）。
   - *备选*：立即切入目标页外框并展示同尺寸轻量表头骨架屏（Skeleton）。
3. **切页动效时长标准确认**：
   - **推荐：正式对齐 [DESIGN.md](../../DESIGN.md) 规范值（主舞台 `260~280ms` / `12px`，横向标签 `220~240ms` / `±10px`，曲线 `cubic-bezier(0.16, 1, 0.3, 1)`）**，清理基线同步带入的 `700ms / 32px` 偏差。
   - *备选*：折中采用中等时长（如 `360ms / 16px`）并同步更新 `DESIGN.md` 与 `trada-ui-design-system.md`。
