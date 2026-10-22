# Design System 实施账本

本账本记录当前实施状态，不替代[目标架构与迁移契约](TRADA_DESIGN_SYSTEM_TARGET_ARCHITECTURE_AND_MIGRATION_CONTRACT.md)或[现行 UI 规范](../../trada/docs/ui/trada-ui-design-system.md)。版本基线为 `03fa65adcb68870c4deb1fe32089548763fc5d9f`；日期为 2026-10-22。工作区为获授权的 `design-system-contract/Trada`，并发主工作区其他任务的未提交文件不在此次修改范围。本轮已授权分批本地提交、修复、验证与整合；未授权推送、部署或创建 PR。

## P0 收口进度

- P0-1 已完成：分支 `codex/design-system-m1-batch1`，冻结提交 `df889042`、`23e9664c`、`a7d6ac18`、`93bfe850`、`02c54bf5`。全部20个新增文件已纳入版本控制；冻结后工作树干净。五份 `git format-patch` 与 SHA-256 清单保存在 worktree 外的任务备份目录。提交前仅清除了3个文件末尾多余空行。
- P0-2 已完成 worktree 文档校准：本契约是有效版本，README 指向实际实施与账本；飞书入口归属产品集成层，纯 Token 与兼容样式入口保持一致。主工作区旧副本留待整合时替换，不接管另一任务文件。
- P0-3 待完成受控 JSON 与独立重放入口；旧浏览器收据属于历史实测，不补造原来没有记录的提交/运行器哈希。
- P0-4/P0-5 待主工作区另一任务提交后整合与完整复跑。以下验证表是冻结前的历史结果，不能代替整合后的门禁。

## 当前阶段与证据边界

| 阶段 | 当前产物/目标 | 当前结论与退出条件 |
|---|---|---|
| M0 目标契约 | 五层职责、Token、M0–M5 路线；Folio→独立清单→表单/工作区 | 用户已授权实施；具体任务的运行证据继续按契约登记 |
| M1 基线与目录 | [机器目录](../../trada/design-system/catalog.json)登记全部 public export/member、owner、层级、两个真实消费者及 10 App 的源码起点/URL/未知项 | 34个公开入口、53个内部模块及10个App的源码盘点已建立；两个清单任务已有实测。全部业务页面/状态和其余体验基线仍待补齐，**不宣称M1全范围退出** |
| M2 基础层兼容迁移 | token-only 公开入口；foundation 兼容聚合；base/authentication/inputs 职责分开 | 引用图、启动页依赖闭包已验证；10 App真实CSS×桌面/窄屏共20组交互通过，11个选择器×11项computed style与拆分前完全相同。保留原主题与密度 |
| M3 完整清单样板 | Folio 只读清单→Richer 产品普通清单的独立 adapter | 两条实际前端任务已在1366×900/390×900、正常/减少动效下通过筛选清除、详情返回、URL刷新、503重试、403和只读入口检查；鉴权/数据夹具边界见下，不推广所有清单为stable |
| M4/M5 收敛与退出 | 由样板固化接口，再迁表单/专用工作区/其余 App | 产品集成批次已迁出飞书控制器并适配10 App；其余表单、专用工作区、主题差异及旧兼容层退出尚未完成 |

目录中的 `existing-unverified` 表示已有实现及源码消费者，`compatibility` 表示仍服务旧调用的聚合 facade。没有将现有能力批量晋升为 stable。相同 facade 可以承载不同层级的 member；例如 surfaces 的 Page/Modal 为 pattern，HelpTip 为 component，motion 的时长常量为 foundation。CSS 聚合层只是兼容组织方式，不是新增业务职责层。

## 可执行门禁

[architecture-catalog.test.mjs](../../trada/design-system/test/architecture-catalog.test.mjs)已接入现有 `node --test test/*.test.mjs` 发现范围。单独运行：

```sh
node --test trada/design-system/test/architecture-catalog.test.mjs
```

本次聚焦运行 **10/10 通过**；它只证明下面列出的源码约束及失败探针，不证明 UI 操作、像素呈现、性能或线上状态。本轮 `verify:affected --dry-run` 选择全量范围；测试、lint、构建结果见末节。

| 门禁 | 如何核实 | 失败证明 |
|---|---|---|
| Export/member 完整性与路径真实性 | 对照实际 package exports 与 TypeScript AST，含具名重导出和 export-star；核对真实源码/证据路径 | 新增未登记 export、错误 target、虚构 member、export-star 扩大 API 都被拒绝 |
| 真实长期消费者 | App 必须来自 runtime manifest；源码确有指定 import；经实际共享导入图可达 entry；适用能力至少两个独立 App | 虚构 import/consumer 被拒绝；不把同 App 两个 demo 算两个 adapter |
| 依赖方向与系统契约 | AST 扫描静态/dynamic/require/re-export；component 可用 component，pattern 可用 pattern/component；integration 只能导入其逐文件登记的 shared 系统契约 | component→shell、业务源码反向依赖、未登记 shared 契约、篡改层级策略被拒绝；合理传递依赖保留 |
| UI 与业务隔离 | 全部共享 TS/CSS 模块必须归层；共享 UI 禁网络原语和业务 API 路径；App/integration 使用公开入口 | fetch 别名、window/globalThis 访问、业务 API 字符串、私有源码入口与未知外部业务包被拒绝 |
| 成熟度与覆盖真实性 | stable 需行为和浏览器制品的版本、文件及内容哈希；目录覆盖当前 manifest 全部 runtime App | 只写 pass/stable 字段或删 App 行不能通过；注释中的示例不被误当真实导入/API |

门禁不对文字或 catalog 的人工 pass 声明给予运行证明。AST 规则是边界探针，不能替代安全审计或运行取证；业务规则、金额、权限与最终写入仍归 App。目录中的 evidence/defaultPendingEvidence 是索引，不是通过结论。

## 本批次已取得的实现与体验证据

- 基础层：纯变量入口 `styles/tokens.css`；原 `foundation.css` 按 typography、tokens、base、authentication、inputs 保持载入顺序。独立启动页递归复制相对 CSS 依赖与字体，并验证路径边界和真实 Vite 构建。
- 所有权：FormDesk、Expenses、Stoka status-config 删除34条等价声明；15条既有规则、49条视觉声明按路径/选择器/媒体条件/属性值冻结为未迁移债务。Seal和Stoka矩阵的混合规则保留，避免为删少量重复而复制更多非共享声明。
- 搜索：`SearchField clearable` 保持调用方受控语义，清除一次回调、不提交表单、归还焦点；默认关闭以兼容旧调用。Folio/Richer分别消费，不增加业务表格运行时。
- Folio：新增回归先复现禁用行click/Enter/Space仍打开、子按钮Enter冒泡提前打开；修复后7/7通过。Richer新增3/3覆盖分区URL、清除后保留其他参数/hash和无写权限入口。共享搜索DOM3/3通过。
- 共享CSS：真实Chromium加载10个App样式×1366/390两种宽度，共20组控件操作通过；对照拆分前，11个选择器×11项computed style及overflow完全相同。页面没有横向溢出；这不等于全部业务页面已验收。
- 清单样板：两个实际App前端×两种宽度×normal/reduced-motion，共8条任务通过。检查清除焦点、原始空数据/无结果/慢读取、Folio状态与排序及前进后退、URL刷新、Folio详情关闭后原滚动/焦点、Richer→Folio新标签详情→返回原查询、503重试、403不显示清单、无写入入口与页面overflow。Folio桌面/窄屏均从scrollTop=1052打开详情并回到1052。
- 动效：实测Folio普通对话框为220ms，减少动效时为0ms/none；两种模式均能完成同一任务。保存正常/减少动效录屏与动效结束后的截图，没有据静态图宣称流畅度或量化效率提升。
- 产品入口：真实10 App入口×桌面/移动×正常/只读预览，共40场景通过；正常场景覆盖唯一弹窗打开/关闭、合成401关闭设置并触发App真实会话门禁，预览场景验证入口隐藏且无身份请求。所有移动弹窗截图已逐个查看。
- 独立评审：飞书迁移与其余基础层/目录/搜索/静态产物分别由新评审者检查，当前无已确认P0–P3遗留。最终整体验证仍独立登记。

本地证据保存在本worktree的 `.codex-local/design-system-implementation/`：`before`、`after-final`为20组兼容测量，`pilot-acceptance`为两条实际前端任务的结果/截图/录屏。样板运行使用Node22.23.3与任务专属headless Chromium151.0.7922.34，输入均为合成数据。Folio接真实本地HTTP与临时SQLite/read-model fixture，PassAuth状态显式模拟；Richer响应和跨App来源映射显式模拟，Folio详情仍由实际页面渲染。这些结果证明前端任务和状态处理，**不证明真实OAuth、生产权限、Richer Postgres或线上行为**。

身份入口的独立证据在 `identity-browser-summary.json`。Seal默认合成数据中的首次绑定选择弹窗会阻挡导航，保留原始阻挡结果后，仅以已完成选择的合成状态补验；没有提交业务写入。其余非身份查询的合成404、Calculator计算503及Buttercheck过期清除405均在报告中明确记录，不能将入口通过泛化为业务工作台通过。

## 10 App 任务基线与迁移边界

详细入口/两个消费者由机器目录维护，此处只留任务与未验项目，避免复制完整导入列表。技术 owner 为对应 `frontend/apps/<app>`（PassAuth 为 platform）；人员负责人由主交互会话分配。

| App | 任务/URL 基线 | 需要保留与待验项目 |
|---|---|---|
| PassAuth | 登录/next；`view=account/permissions/permission-debug`；强制改密/不可用 | 账户/模块授权与会话门禁；专有壳层例外保留；登录、普通用户、改密、失败退出、窄屏待验 |
| FormDesk | `#draft` 与资料/签章/设置/账号各 hash | 原文、空白、模板、金额、双 A4 和签章；制单→预览→导出及离页恢复待验 |
| Stoka | `view=full_matrix` 与 subview；计划分析、库存/在途、计划/订单、客户/产品/仓库/设置/日志 | 库存/单位/风险与业务排序、矩阵、DataTable/ImportFlow 专用；筛选→SKU/缺口→编辑及子状态待验 |
| Seal | `view=workbench/drafts/archive/assets/feishu`；case | PDF画布/印章位置/审批/权限；上传→盖章→归档/导出、飞书收件流程待验 |
| Expenses | workbench/batch；飞书审批进展；规则/测试/审计/PDF设置/身份绑定 | 发票金额、OA状态、附件和异步写入；分类核对→提交/失败重试待验 |
| Richer | analysis/business/globalLedger/masterData/access/settings；subview/layout/树节点/tab；masterSearch.* | 历史条款/冻结成本/服务端范围/读取时序；首批只选产品普通清单，复杂财务流程另批验收 |
| Calculator | 单测算工作页；record 命名记录 | 单位/币种/税率/舍入/个人隔离；录入→计算→保存→恢复及失败待验 |
| Folio | 五类主档+contacts/history/tasks；view/record/q/status/sort/order；来源定位/embed | read-model主档只读与联系人可写区别；来源/投影/CAS留 App；首清单的已验范围见样板证据；联系人/历史/事项完整任务另批 |
| Buttercheck | 即时核对；batch/task | 会话内存生命周期；附件→识别→核对→重置待验，不新增持久化 |
| Label | view=editor；sample=1..50；输出/打印浮层 | 主体/联系人来源、模板隔离、标签尺寸/分页；编辑→A4预览→打印待验 |

上表保留全部App的任务盘点；只有本账本明确列出的Folio/Richer样板及产品入口具有本轮浏览器证据，其他完整业务任务仍未验。现有 App.test、共享 DOM 测试和 browser HTML 只是可复用测试资产；历史四 App 审计不能证明当前十 App 的视觉或行为。`test/browser/design-system.html` 是当前实施新增独立样例，需与真实 App 验收分别记证据。

## M3 两条样板任务的先决条件

| 项目 | Folio 首样板 | Richer 第二 adapter |
|---|---|---|
| 固定任务 | groups 清单→搜索/状态/排序→查看详情→关闭/后退→前进/刷新 | masterData/products→搜索→查看 Folio 来源详情→返回原合法上下文 |
| URL | `/trada/folio/?view=groups`；q/status/sort/order/record | `/trada/richer/?view=masterData&subview=products`；masterSearch.products |
| 当前实现 | FolioCatalogTable + App 的受控筛选、aria-sort、行 Enter/Space、只读 Modal 和 popstate；无分页/批量写入 | MasterDataView 的 per-section URL搜索和 ProductsTable；详情目前是 FolioSourceLink 的跨 App 来源入口，**没有同 App 产品只读 record详情** |
| 安全 fixture | `backend/apps/folio/scripts/previewReadModel.ts` + `scripts/fixtures/readModel.ts`：loopback、临时 SQLite、fake Feishu、QA authOverride；不是真实认证证明 | `frontend/apps/richer/src/App.test.tsx` 的 synthetic products/categories/mockApi；真实本地 HTTP验收仍需隔离 Postgres+PassAuth，模拟接口浏览器结果单列 |
| 成立条件 | 使用 read-model 模式或普通只读 actor；主档不可写不妨碍联系人原有编辑 | 确认现有来源链接的标签页行为、合法可见数据、返回路径与搜索/分区/滚动恢复；不能借样板新增写权限或把编辑 Modal 当只读详情 |
| 不适用 | 现有任务没有分页/批量写入，不为形式对称新增 | 同左；首批不改合同/利润/财务口径、归档删除或复杂业务地图 |

若跨 App 来源详情不能满足完整“查找→详情→返回”，第二 adapter 只能证明工具条/结果/空态等共同不变量；在退出条件成立前不得宣称完整清单模式 stable。备选 DealsView ledger 的搜索仅本地 state，且同页含财务摘要与归档菜单，不作为低风险默认替代。

### 三个体验维度的目标与测量条件

- **控件交互：保持已有行为，补齐实证。** 鼠标、仅键盘、窄屏触控均完成任务；主动作不依赖 hover；长中文不遮动作；Modal 初始焦点/Tab/最上层 Escape/关闭后归还正确。读屏名称、角色、状态单独记录。
- **动效：先保持等价。** 沿用 motion.css/ts 的现有参数；快速开关、重开、切筛选、切页签与卸载无残留遮罩/旧计时抢焦点。prefers-reduced-motion 下同任务成立；网络等待与视觉过渡分别测量，不用截图推断流畅度。
- **完整任务：保持可恢复。** 正常、原始空、无结果、慢读取、503失败重试、401、403/权限撤销、失效记录各自可达合法结束；URL刷新/前进后退、筛选/排序/当前对象、滚动和焦点按实际任务核对。取消视觉/读取不得取消业务写入。

前后对比需固定实际 SHA+dirty内容、角色、synthetic数据、浏览器/设备、网络/缓存、输入方式；本轮固定视口为1366×900和390×900；1024窄桌面、真实触屏和读屏仍待补充。记录任务完成、误操作/恢复动作、首次反馈/网络等待/视觉过渡；不预设无基线支持的效率百分比。已取得的基线、操作和录屏范围见上节；真实触屏/读屏、用户理解与效率反馈仍待获取，不把目标反写为已经观察到的收益。

## 已知债务、owner 与退出条件

| 项目 | owner/精确范围 | 状态与退出条件 |
|---|---|---|
| 飞书身份控制器曾位于共享 UI | frontend/integrations/feishuIdentity；原 `trada/design-system/src/feishuSettings.tsx` | 当前源码已迁出，10 App根部装配；能力/URL/预览/401/绑定解除自动化回归和独立评审已通过，实际10 App入口40/40通过（identity-browser-summary.json）；真实OAuth和后端RBAC不在本地夹具证明范围 |
| 控件内部重绘 | FormDesk App.css 的 choice-select-menu* 和 deletion notice 内部按钮；Expenses App.css 的 trigger视觉；Seal App.css asset-edit-form trigger；Stoka styles/status-config.css setting-row trigger | 34条重复声明已删除，15条规则49条视觉声明仍被冻结为精确债务；用共享语义variant/token表达并实际验收后继续删除，不能给整App宽泛豁免 |
| 资料变更/摘要/同步 | @trada/ui 对应 pattern，Folio/Stoka/Richer 等 adapter | 两个真实消费者已登记，但行为/独立样例/真实App证据未齐；不把 App schema、恢复权限、CAS或财务口径上移 |
| 合法专用呈现 | 现行 UI 规范登记的 PassAuth壳层/全屏页头、Seal PDF、FormDesk文档 | 保留现行精确例外；Label打印/Stoka矩阵仅保留业务专用版式，不自动新增通用控件豁免；满足至少两个独立 adapter与回归证据后才评估抽取 |

门禁中的 `debts` 只用于有精确源码哈希、owner、规则与退出条件的导入/API临时债务；当前为空，不代表上述迁移/体验债务已关闭。共享目录层级不等于所有全 App 风格漂移已处理。

## 验收、授权与资源

最终 `verify:affected -- --dry-run` 仍选择full及user-guide检查。运行环境为macOS/Node22.23.3；没有把本机证据当作Linux固定环境或线上证据。最终工作内容及SHA-256记录在私有 `implementation-manifest.json`，原始命令输出和分段结果保留在同一证据目录。

| 验证层级 | 当前结果 | 证据与边界 |
|---|---|---|
| 架构/静态 | `verify:architecture`、`check:boundaries`、全仓lint、user-guide原型检查通过 | `verify-full.log`、`verify-remainder.log`；最后的Richer测试fixture修改补跑lint也通过 |
| 共享UI自动化 | 201/201通过 | `ui-final.log`，包含目录、Token、CSS所有权和真实DOM；浏览器目录clearable开关另经真实Vite验收 |
| 10 App前端自动化 | 共2315项通过（按分段及修复后重跑合计） | 初轮FormDesk两个旧路径断言失败，原样指向inputs后该App文件153/153通过，其余194项已通过；Richer夹具补全Bootstrap后3/3复测通过 |
| 10 App后端自动化 | 2867项通过，31项已有skip | `test:api`退出0；Stoka跳过6项、Richer跳过25项，未将跳过项计为通过 |
| 构建 | 共享包及全部10 App前端/后端构建通过 | 原前端串行构建在Richer新增测试夹具类型不完整处停止；补全合成Bootstrap后，Richer及其后4 App逐一构建通过；未放宽类型检查 |
| 本地浏览器 | 20组共享兼容、8条清单任务、40项身份入口通过 | 详见前文合成API、设备与鉴权证明边界；不代表全部App业务任务完成 |
| 运维回归 | 仍有2项已确认基线失败；其余分组已完成且无新增失败 | 迁出飞书后的旧路径断言已修正且30/30通过；真实Docker回滚及Linux提权读取共2项按既有条件skip，未计为通过 |

全量入口 **尚未整体通过**。`test:ops:core` 中 `delete-auth-user.test.mjs` 的两项基线断言仍按新增SSH保活参数之前的数组结构检查：一项期望6个参数但实际10个；另一项从旧偏移读取rsync SSH目的地，将两个`-o`保活选项误判为目的地。失败测试及对应部署源码与基线一致，本任务未修改；并发主工作区已有针对这两处的修复且仍在验证，未复制其未完成改动。后续运维分组按原package脚本逐项执行完成，退出码均为0（见 `verify-final-remainder-results.json`）；其中真实Docker回滚和Linux专用提权读取共2项按原条件跳过。不能将分段通过冒充原全量入口通过。整合双方成果后须复跑该门禁。

首轮失败、路径修复后的复测、构建夹具修复和最终分组运行的结果均保留；没有删除失败收据、放宽断言或增加skip。构建输出中的既有大chunk提示不作性能改善证明。

为避免与正在修改CI/验证工具/体量门禁的任务冲突，改动留在独立worktree，未整合main。后续整合须核对双方最终文件状态，并在集成后的结果上验证；FormDesk App.css缩短需同步收紧新体量baseline，本任务不修改另一任务仍在维护的baseline。

主会话创建的4个服务（5299/5280/5282/15327）已经停止并核验PID退出、端口释放；合成SQLite完整保留。独立入口验收者的5290也已释放、所有登记PID已退出；一次性clearable目录演示也已通过并关闭。服务、浏览器及其停止证据登记在 `.codex-local/design-system-implementation/session.json`。结束时停止本任务服务并核验PID/端口，保留合成SQLite、录屏和工作树；不清理主工作区或其他任务资源。第一批已完成五个本地冻结提交；未 push、未部署。验收地址与安全重启方法记录在同一私有证据目录的 `REPLAY.md`，共享独立目录也可按[浏览器说明](../../trada/design-system/test/browser/README.md)重启。
