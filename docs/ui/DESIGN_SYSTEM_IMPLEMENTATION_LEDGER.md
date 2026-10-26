# Design System 实施账本

本账本记录各阶段实施状态，不替代[目标架构与迁移契约](TRADA_DESIGN_SYSTEM_TARGET_ARCHITECTURE_AND_MIGRATION_CONTRACT.md)或[现行 UI 规范](../../trada/docs/ui/trada-ui-design-system.md)。第一批历史基线为 `03fa65adcb68870c4deb1fe32089548763fc5d9f`，交付提交为 `aa430ac2`。下方 A→B 的独立工作树、分支和“main 快进待确认”均为当时检查点记录；2026-10-23 R1 状态见紧接着的新节，不能把历史授权或待办当作当前操作指令。

## 2026-10-26 Arc / Ant / Carbon 融合批次

用户已授权[六批计划](../../trada/docs/ui/plans/2026-10-25-design-system-synthesis.md)的本地实现和验证，基线 `f51ed3f6f3bd0fe57a37d26d3d036872f953158d`，独立工作区 `uiarc-research/Trada`。状态：本轮本地实施及分阶段验证完成；本轮成果和最后证据见[融合实施记录](../../trada/docs/ui/references/2026-10-26-implementation.md)与[收据](../../trada/docs/ui/references/2026-10-26-local-receipt.json)，使用方式见[组件说明](../../trada/docs/ui/component-feedback-and-evidence.md)。未提交、push、合并主工作区或部署生产。

| 批次 | 本地成果 | 与 M1–M5 的关系 |
| --- | --- | --- |
| S1 参考库 | 34 个许可明确上游原件及版本哈希，339 项私有研究双副本 | 新增可追溯输入，不改旧证据 |
| S2 比较 | 同内容五视觉方向、原生 Ant 6.6.7 表单/清单、真实合成 PDF 与状态样例 | 新增比较基础，不声称所有供应商原生能力已验收 |
| S3 基础 | Button busy、字段错误/说明、语义对比度、受控明暗基础角色 | 兼容四品牌偏好，不新增产品暗色持久化入口 |
| S4 任务 | Folio / Richer 工具条及表单、原子筛选 reset、首错和 Enter 提交 | 增补真实 adapter；不宣称旧 70 页已全部迁移或 verified |
| S5 证据 | Expenses 字段/PDF 双向定位、Buttercheck EvidenceMarker | 保留业务/坐标职责，新增呈现交互不代表新增 OCR 能力 |
| S6 收口 | 唯一规范、组件说明、catalog 指纹、聚焦/全量检查、浏览器及独立复查 | 最新结果以融合记录为准；既有未完成项不自动升级 |

## 2026-10-23 R1 七项实施账本（目标与现状）

[R1 开发交接](design-system-r1-handoff.md)是本轮 P0–P6 的执行输入，适用基座为已快进 A+B 的 main `4c61a25442e1bf84bef9ed99c2fd5a2fd76243b0`，候选分支为 `codex/design-system-r1-20261023`。上述 A+B 章节及其“待快进”叙述只记录历史时点，不能覆盖本行当前基线。用户已授权本地实施直到 R1 最终完成；提交、合并、push、部署仍按实际授权分别处理。R1 七项闭环不等于 M1–M5 整体完成，线上状态未因本地实施自动得到验证。

| 批次 | 目标与目录维护 | 当前状态 | 退出证据 |
|---|---|---|---|
| P0 规范 | 主 UI 规范、目标契约、账本、索引；记录 v2 目录及主题职责的过渡，不改代码或提前升级 catalog | 四份规范/索引文档已更新；功能验收见各后续批次，提交状态另记 | `docs-app-inventory.test.mjs` 3/3、`design-system-docs.test.mjs` 3/3、`git diff --check` 通过；仅静态文档证据 |
| P1 命名/菜单 | manifest 品牌名、中文分类、菜单身份去重；同批更新目录公开成员、使用方与源码哈希 | 本地验收完成，十 App 入口与菜单矩阵通过 | #1/#7，十 App 入口与静态选择页核对 |
| P2 身份/勾选 | 十 App 有效身份、PassAuth 共享勾选；目录成员/证据同步 | 本地验收完成，十 App 结构化身份和共享勾选通过 | #2/#3，管理员/普通账号与移动入口 |
| P3 页面目录 | catalog schema v2，70 行原型/表面/列绑定，四清单 UI 样板；保留未验证项 | 本地验收完成，v2 的 775 条列绑定和四样板通过；70 页全业务证据仍未验证 | #5，正反向目录门禁、真实列及样板流程 |
| P4 PassAuth IA | 六列账号表、三段详情、grant 与业务权限分阶段保存；section URL 与拆分源码证据同步 | 本地验收完成，210 项平台回归及真实后端/故障注入流程通过 | #4，普通账号权限拒绝、部分失败、未知提交、草稿与导航 |
| P5 基础主题 | 四套受控预设、PassAuth 本人偏好、十 App 控制器与哈希启动资源；目录新入口/adapter/测试同步 | 本地验收完成，十 App 四预设、持久化与隔离矩阵通过 | #6，迁移保值、身份隔离、首屏、CSP/路径、十 App 实测 |
| P6 收口 | 冻结候选，完整门禁、浏览器矩阵、独立评审和 R1 收据 | 本地验收完成；完整门禁、148+5+13+240+4 次浏览器场景执行与独立证据审计通过 | 七项证据逐一绑定候选输入；未覆盖与资源清理如实列出 |

目前机器目录已为 v2，记录 35 个公开入口、10 App / 70 条页面入口和 775 条列绑定（静态 565、有限生成 210）；70 条页面运行证据保留 unverified。页面原型与业务语义由人工逐项审阅，门禁核对真实渲染路径、声明字段和有限动态生成器的完整列集合；静态列另以固定审查的 45 个源文件、94 个表格容器反向核对，防止整表漏登记。这些检查不替代运行验收。主题、身份、访问管理改变的源码与 URL proof 同批更新；四个清单样板不代表全部清单 UI 已迁移。现行规范已改为仅允许共享四预设及本人账号偏好，禁止 App 私有主题与自由选色；保留旧审计历史。最终验收以 R1 独立收据为准，不继承 A+B 的通过状态。

| R1 验收号 | 当前判定 | 预期证据与尚未覆盖 |
|---|---|---|
| #1 产品名/分类 | R1 本地验收通过 | manifest、共享切换菜单、PassAuth 和静态选择页 |
| #2 身份区 | R1 本地验收通过 | 十 App 有效角色、Folio/Buttercheck 运行提示迁出 |
| #3 勾选/状态色 | R1 本地验收通过 | 共享控件、语义 token、禁用/只读视觉 |
| #4 访问管理 | R1 本地验收通过 | Folio grant、Stoka profile/角色、确认、部分成功、未知提交和 URL/草稿守卫 |
| #5 页面原型/同构 | R1 本地验收通过 | 70 条声明、列绑定、例外与四个清单样板；其余 UI 未迁移则列范围 |
| #6 主题 B | R1 本地验收通过 | 本人 API/迁移、控制器、四预设、十 App 及首屏/换账号/失败矩阵 |
| #7 菜单去重 | R1 本地验收通过 | 身份只在触发按钮出现一次，桌面/移动键盘与动作回归 |

本轮结果见 [R1 执行报告](design-system-r1-execution-report.md) 和 [最终收据](design-system-evidence/design-system-r1-final-gates-receipt.json)：记录实际候选输入、命令、通过/失败/跳过、真实与模拟边界、浏览器证据、独立评审及服务清理。最终全量门禁与五组浏览器运行使用同一冻结输入，逐文件证明已纳入收据；末次状态文档单独检查。旧 A+B 证据只作基线，不转记为 R1 通过。


## 2026-10-23 合并验收检查点

当前终态：**SUCCESS-PENDING-FF**。用户授权等待目标任务完成15分钟后，在自己的分支合入已完成main；05:59 UTC已恢复，重复监控已暂停。合入main `49981a7056b8c52e8e81de428e9136c98dbe1005`；原8个A+B提交保留，本次合并/适配/证据构成第9个本任务提交。main尚未快进，未push、未部署、未建PR。

测试输入为父HEAD `c07c9410dad070937c942b8a7479225a812373ef`加待提交合并，候选树`0fb4f5c8414ca693e562d6b031d1b54554bf9af1`，输入指纹`74fcee81d24e1dab9727f7c6697b74b3b7df0b4342a51b332b5a6b03d0acf209`。本次从C第1项重新验证，10条命令全通过，前后输入一致；末次只补文档/收据并检查链接及文档门禁，运行代码保持不变。不能将旧父HEAD或旧C通过结论当作本次合并证明。

- A：仍为10 App / 70入口 / 0 verified / 70 unverified。语义核对main的拆分测试后更新50处旧SHA、补33处引用；当前267项证据、95个实际文件，URL proof、unknowns和负向门禁没有放宽。
- B：保留main拆分；App本地只读字段修复由2红转绿，最终22项回归、118项受影响测试、16/16浏览器场景通过，原格式、滚动、焦点及双A4保持。签署/导出/后端/共享UI未改；main既有只读签章按钮问题列为范围外风险。
- C：UI214、FormDesk前端413/后端337/领域24；实际全量10前端2445、10后端2914通过。31 PG及3 Node运维条件跳过继承基线；另5项Python PG fixture未启用，不能算真实PG证明。
- 例外仍3条，路径更新到main拆出的CSS/model文件；体量34个既有例外，仅收紧DocumentPreview 1610→1591、DraftWorkbench 2264→2263。
- 本轮两组本地服务和浏览器均关闭，5174/8791释放；合成SQLite与原始失败/通过日志私有保留。独立worktree和分支保留供审阅。

[本次执行报告](design-system-a-b-execution-report.md)给出矩阵、命令、首败、风险、回滚和下一步；[合并门禁收据](design-system-evidence/a-b-integration-gates-receipt.json)SHA `18a11366e466fd2ede6f407fe6d2ea99baac430d77b8894dfa4bf1fbacf67bd4`；[合并浏览器收据](design-system-evidence/a-b-integration-browser-receipt.json)SHA `b9bdb6ceb50ff4d9f862cb316fd9a46dc83121fe35cadcb328ce07d86956f810`。当前下一步仅为提供精确文件清单与Git历史后，等待用户单独确认main快进。

**以下A、B、C/D章节保留2026-10-22历史检查点与原收据，不代表当前main、文件体量或本次验证结果。当前状态以上节及最新执行报告为准。**

## M1 机器基线（A→B 批次）

A 提交检查点（已完成）：A 的目录与门禁通过规定验证和独立评审，三个本地提交及干净工作树已核实后才开始B。当前整体进度见下方B检查点。阶段顺序固定为 A 验证并提交、确认工作树干净后再开始 B。任务起点核实为 `aa430ac2`；受控证据目录实际已有 **8** 个 JSON（用户输入为6，以当前文件为准）。此轮不重跑上一批68场景。

[机器目录](../../trada/design-system/catalog.json)保留原34个入口、53个模块与10条App基线，仅新增 `pages[]`。70行包含页面、URL下钻与一次性弹窗入口，不把“行数”称为70个独立屏幕。PassAuth的3个管理页及登录/账号详情/飞书入口共6行；FormDesk完整10个hash页面及飞书入口共11行。其余8 App将既有URL状态落到页面，复杂动态值保留解析限制与未知项。

| App | 页面/入口行 | verified | unverified | n/a | 主要缺口 |
|---|---:|---:|---:|---:|---|
| passauth | 6 | 0 | 6 | 0 | 真实登录、授权和前进后退；next安全路径不等于可达性 |
| formdesk | 11 | 0 | 11 | 0 | B合成预览返回已验；真实身份与表内筛选仍有缺口 |
| stoka | 13 | 0 | 13 | 0 | 复杂JSON/个人视图/库存筛选仅记录parser边界 |
| seal | 7 | 0 | 7 | 0 | 首次绑定及case对应对象、真实签章/导出 |
| expenses | 8 | 0 | 8 | 0 | 真实批次/连接与写入结果 |
| richer | 14 | 0 | 14 | 0 | 业务tab、动态实体、合同版式与财务流程 |
| calculator | 1 | 0 | 1 | 0 | 真实记录读写和金额结果 |
| folio | 8 | 0 | 8 | 0 | catalog来自服务端；兼容写入不等于只读任务 |
| buttercheck | 1 | 0 | 1 | 0 | 仅会话task/batch；不能视为持久历史恢复 |
| label | 1 | 0 | 1 | 0 | 真实打印几何、sample与实际样品数量边界 |

所有70行均为 `runtimeEvidence: unverified`。`states` 的 normal、empty、loading、error、401、403、readonly 是待核验维度，适用性尚未逐项确认；没有用 n/a 消除缺口。每行 `evidence` 记录真实源码/已有测试文件和SHA-256，文件哈希只证明盘点输入，不代表该测试执行或真实业务任务通过。后续修改这些源码必须重新核对并更新证据。

新增 [app-baseline-catalog.test.mjs](../../trada/design-system/test/app-baseline-catalog.test.mjs)负责manifest精确集合、路径归属、必填字段、页面完整性、URL来源与哈希一致性。PassAuth `PASSAUTH_VIEWS`、FormDesk `viewKeys` 从 TypeScript AST 独立提取；登录路径仅对已有字符串/模板常量进行受限求值。其余URL通过精确源码片段及AST字面量绑定，动态ID/JSON只核对读取/写入入口和已记录的限制，不证明服务端权限、有效数据或所有参数组合。70行精确审计集合及URL proof签名防止悄悄删页、换值或拼接不相关字面量；登记页新增或URL变化须同步审阅。此门禁不是通用路由分析器，其余8 App新增路由不会自动成为完整枚举，不能据此声称全路由或所有动态值已覆盖。

A阶段规定检查全部退出0，Node 22.23.3 / macOS arm64；共享UI全套214项通过、0跳过，其中新目录门禁13组。首次A4全部通过后，仅将一条负向fixture换为真实Expenses源码片段，并要求错误只来自页面覆盖检查；重跑共享UI全套仍214/214。架构、边界及lint的输入没有因此改变，未重复无关检查。独立评审的两个URL证据漏洞与夹具准确性问题均已修复；2,431个独立删项fixture没有漏拒或异常。

| A规定命令 | cwd | 退出码 | 关键结果 |
|---|---|---:|---|
| `node --test test/*.test.mjs` | `trada/design-system` | 0 | 最终214通过，0跳过；含新门禁13组 |
| `npm run verify:architecture` | 仓库根 | 0 | 扫描666个源码、27个package manifest |
| `npm run check:boundaries` | 仓库根 | 0 | strict边界通过 |
| `npm run lint` | 仓库根 | 0 | 共享包、全部前后端通过 |

[本批M1静态收据](design-system-evidence/m1-baseline-receipt.json)记录运行时点、输入指纹、逐命令耗时/退出码/原始日志哈希和覆盖计数；SHA-256为 `f35e05d1c20d6f28698f5d5ba18c3b1f18b5fc4053c7cef6197fa6f6691dde17`。A目录SHA-256为 `4f676c6679f95e09178cbb5370a3f3799a3af6707777b8bd537ee4d7320b5816`，门禁SHA-256为 `b4e4b42aa0d27fe4d7f36f529ca61fb4e002e019eb835212fc4fb4a79a794cef`；234项证据对应79个真实文件，逐项路径和SHA保存在目录每行。测试输入为 `aa430ac2` 加本批待提交改动，未冒充该旧提交已包含新代码。原有architecture-catalog保持独立且通过，未降低门禁。首次dry-run按预期选择full+user-guide，实际全量留到C阶段执行。

A阶段自身没有服务、数据库写入或浏览器资源；B阶段的临时资源与清理另记如下。


## FormDesk 预览回流（B 检查点）

B提交检查点（2026-10-22 13:12 UTC）：测试 `1ffce0cd`、实现 `aa6f751d`、文档 `e165779c` 三个本地提交已完成，随即核实工作树干净、未跟踪0、main仍为 `aa430ac2`。本次纯文档提交封存已发生的检查点，再进入C。终态候选仍为 `SUCCESS-PENDING-FF`，整轮尚未完成：A与B已验收提交，全量验证及最终报告待执行。A的提交为 `42f93dbc`、`ded8f6d2`、`db3eba60`；进入B前已核实工作树干净。

仅调整现有“编辑草稿→放大提货/送货单→关闭后继续编辑”流程。App本地的 `PreviewReturnScope` 保留编辑控件、选区、控件内部滚动及祖先滚动；仍聚焦且可见时更新编辑位置，离开编辑区寻找预览入口时保留该位置；关闭弹层后恢复。无既有编辑控件时继续回到放大按钮，路由/会话拆卸不恢复旧位置。提取的 `DocumentPreviewDialog` 使用现有共享焦点生命周期、Button和动效；加载呈现复用LoadingState。没有更改共享组件API/行为、后端接口、计算、签署、识别、模板、导出或权限规则。只读放大预览不再生成无法保存的快速编辑框。

用户明确将B2的“金额”核验校正为现有件数、吨数原格式保留；没有新增金额字段。初次14项测试为8红6绿，5组均包含真实失败的返回场景；原文/数字/页数/401/403等既有不变量原本为绿，没有伪称它们此前损坏。实现后追加Escape、遮罩、无编辑上下文、快速填写、离屏与可见滚动测试，最终20项全绿、0跳过。两项滚动问题均先保存独立失败日志再修复。完整测试首轮还发现旧联合import源码护栏；随后分别检查新旧两个文件的共享控件导入，并将新弹层纳入禁止旧按钮class的循环；没有放宽或删除断言，独立复核已通过。完整lint随后将保存的DOM元素误判为不可变依赖；把相同滚动命令收敛为App文件内函数后，完整前端检查重跑通过，未禁用lint。后端输入未变，复用已通过的329项结果。

[受控例外登记](../../trada/docs/ui/trada-ui-design-system.md#例外治理)固定为3条：横版A4双纸张缩放、纸内快速编辑、专用放大预览表面。文件/选择器、原因与退出条件在唯一规范中逐条维护，不给整个App豁免。体量基线仅收紧：DraftWorkbench 2314→2313、DocumentPreview 1821→1799；App.css保持3189、App.test保持5151，所有新增文件低于1000行。

真实本地FormDesk前端+所需后端启动后，1366×900与390×900、正常与减少动效、编辑返回/只读/401/403共16场景全部通过。12次空白及非空提货/送货往返的滚动和编辑框位置恢复误差均为0px（断言容差2px）；`0012.00`与`0.1200`、原文空白与手动值保持。双A4为一张提货单加一张单车送货单，放大仅显示所选一页；原生1080px横版比例、无内容溢出、桌面24px/窄屏14px间距均通过。展开首次反馈21.6–70.3ms、关闭20.8–33.5ms；动画、字体与3稳定帧等待单列，属于含自动化调度的本机测量，不据此推断真实用户速度。

浏览器前6次未通过结果均保留：前两次完善真实App实际使用的fixture边界，第3轮发现401标记编码问题后、第四轮前修正UTF-8，并加强原位置取样，第4次修正编辑框可见前置条件，第5次转为可复现滚动产品回归后修复，第6次明确“离开视口”的刺激并新增离屏断言，第7次16/16通过；随后仅提取命令式DOM恢复函数以满足lint，第8次对最终运行代码重验仍16/16通过。没有同一错误连续3次无进展，没有改黄金值或放宽断言。真实后端只验证未登录bootstrap返回401；身份/角色/401/403/只读与Folio响应均为合成边界，不能外推真实OAuth或后端RBAC。

| B规定命令 | cwd | 退出码 | 耗时 |
|---|---|---:|---:|
| `npm --workspace ./frontend/apps/formdesk run test:run` | . | 0 | 89.946s |
| `npm --workspace ./backend/apps/formdesk run test:run` | . | 0 | 26.239s |
| `npm --workspace ./frontend/apps/formdesk run lint` | . | 0 | 5.355s |
| `npm --workspace ./frontend/apps/formdesk run build` | . | 0 | 24.335s |
| `npm run check:file-size` | . | 0 | 1.162s |

完整前端367项通过（25文件），后端329项通过（21文件）；无新增skip。浏览器时点为 `db3eba60` 加未提交B输入，最终浏览器复测绑定DOM函数提取后的源码指纹；各次B命令前后输入均一致，后端复用的前提与输入差异在收据中明确记录。浏览器关闭16个context及自身进程；父任务核对全部10个服务进程工作目录后停止其进程组，并验证5174/8791可重新绑定；SQLite、失败收据和原始日志私有保留，不提交。

- [浏览器受控收据](design-system-evidence/formdesk-preview-browser-receipt.json)：`76a11c15e27833c220b1f4802241ac2b2ed1df076b036f804970026ce5fa0212`；原始完整JSON字节SHA为 `1b756330e71a7ba36c396eaef63ebd8e2dee97b737c57f8554dddfa7c8301312`。
- [先红后绿与B门禁收据](design-system-evidence/formdesk-preview-gates-receipt.json)：`f10587effdf226e4e7002744a61cf0f488e67a1938e9f135fe26e71f6134a828`，包含输入哈希、失败/成功日志哈希、命令与清理结果。

下一动作：在封存检查点后的固定提交上按用户规定串行执行C的10条命令，dry-run确认范围后才运行实际verify:affected。main保持 `aa430ac2`；没有推送、部署或PR。全部70条页面基线继续unverified，此单一合成任务不能升级整个页面或M1阶段。

## 全量验证与终止检查点（C/D）

终态候选：**SUCCESS-PENDING-FF**。A与B的阶段验收和本地提交已完成；C规定10条命令最终均退出0，验证代码固定为`b4de33e89f56c858e4f3049a851c78dd5fc6c5d7`，前后工作树干净、输入指纹一致。最终报告和收据作为第8个本地提交封存；报告提交后的清洁状态由最终交付回读确认。main仍为`aa430ac2`，须用户审阅文件清单、Git历史及确切ff命令后确认一次；没有推送、部署或PR。

第9条实际全量首次因Richer窄屏地图测试超时退出1（220通过、1失败）；源码和断言未改，聚焦单例、完整120项文件、Richer全套221项及最终全量重跑随后均通过。首败、诊断与各次输入/日志SHA全部保留，根因尚未确认，不称为已修复。原31项PostgreSQL及3项运维条件跳过保留，未新增skip；单例的119项名称过滤不当作套件skip。

- [最终执行报告](design-system-a-b-execution-report.md)：覆盖矩阵、3条例外、10命令/cwd/耗时、风险、回滚范围及终止判定。
- [最终门禁收据](design-system-evidence/a-b-final-gates-receipt.json)：SHA-256 `1680fe7d26f7d902cc0a370b44bed7f074f7f9bdbcb03eba5f5fbcfe3de4d9a5`；包含首败和复查，报告的全量通过结论仅限最终一次完整执行。
- 全部70条页面/入口行继续为unverified。本批合成验收不替代真实OAuth/RBAC、PostgreSQL、导出、触屏或读屏证据。
- 两组任务服务与浏览器已关闭，5174/8791已核验释放；私有合成SQLite、失败证据和日志保留。独立worktree/分支保留供审阅与待确认集成。

满足T9后停止代码扩张；本轮下一动作仅为审阅最终报告并确认是否快进main。未确认或拒绝均以SUCCESS-PENDING-FF合法收尾。

## P0 收口进度（上一批历史）

- P0-1 已完成：分支 `codex/design-system-m1-batch1`，冻结提交 `df889042`、`23e9664c`、`a7d6ac18`、`93bfe850`、`02c54bf5`。全部20个新增文件已纳入版本控制；冻结后工作树干净。五份 `git format-patch` 与 SHA-256 清单保存在 worktree 外的任务备份目录。提交前仅清除了3个文件末尾多余空行。
- P0-2 已完成：主工作区与实施分支使用同一有效契约；旧 UI 文档已按原字节备份后同步。README、授权状态、飞书产品集成归属和样式入口均与实现一致。
- P0-3 已完成：受控历史 JSON/哈希及六文件便携重放入口已加入仓库；Node22最终重放68/68通过，7项负向检查通过，独立评审无遗留。原始日志、截图、录屏、SQLite继续私有保留。
- P0-4 已在实施分支整合另一任务提交 `1b7112a1`，合并提交 `ecf87d7d` 的树与 merge-tree 预演一致；同文件边界回归保留双方内容。体量门禁首先按预期拒绝旧3216行基线，再仅将 FormDesk App.css 收紧到3189行，对 `1b7112a1` 的基线检查退出0。主工作区两份旧 UI 文档已备份；main 已快进到通过全量验证的 `2f6979ff`，代码树与实施分支完全一致，另一任务 worktree 保持不动。
- P0-5 已完成：整合代码 `2f6979ff60fa0a1980578b62bdb8c996c53fb035` 上的 10 条必跑命令全部退出0；最终验证表及受控收据见末节。此结论限 macOS/Node22，本轮没有推送、部署或创建 PR。

## 当前阶段与证据边界

| 阶段 | 当前产物/目标 | 当前结论与退出条件 |
|---|---|---|
| M0 目标契约 | 五层职责、Token、M0–M5 路线；Folio→独立清单→表单/工作区 | 用户已授权实施；具体任务的运行证据继续按契约登记 |
| M1 基线与目录 | [机器目录](../../trada/design-system/catalog.json)登记全部 public export/member、owner、层级、两个真实消费者及 10 App 的源码起点/URL/未知项 | 34个入口、53个模块、10 App/70页面入口的最小机器清单已建立，A门禁已通过，全部页面仍为运行未验证；两个历史清单任务已有实测。真实业务任务、状态适用性和体验基线仍待补齐，**不宣称M1全范围退出** |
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

## 受控浏览器证据与重放

受控目录 [design-system-evidence](design-system-evidence/evidence-manifest.json) 只包含 JSON，原始截图、录屏、SQLite 和日志仍保存在本机私有目录且未提交。以下四份结果及其来源字节哈希、大小、导入方式由 `evidence-manifest.json` 登记。前后两份测量原样复制且字节相同；pilot 的原始结构只有4条条件记录，每条合并两个App任务，不能称为8次独立运行。

| 受控文件 | 记录覆盖 | SHA-256 |
|---|---|---|
| [before-measurements.json](design-system-evidence/before-measurements.json) | 拆分前20组兼容测量 | `4c18d484c054477dcf9d2e8b4298ac31847ef45d25379ef3392ef5706eff91fa` |
| [after-measurements.json](design-system-evidence/after-measurements.json) | 拆分后20组兼容测量 | `4c18d484c054477dcf9d2e8b4298ac31847ef45d25379ef3392ef5706eff91fa` |
| [pilot-results.json](design-system-evidence/pilot-results.json) | 4个环境条件 × Folio/Richer 2条任务 | `3f022104a734653b98230d3c7d5fc87d3efc4b8b06a0cf3c17da3927cf1b25d7` |
| [identity-summary.json](design-system-evidence/identity-summary.json) | 36项原始通过 + Seal 4项补验，另保留原4项阻挡 | `292d1bf9d81bc2746cf6c6771d0b2b237ab8e7475cebb382ba57178e14db5c8f` |

以上结果均标为 `historical-import`、`currentReplay: false`。原始结果没有绑定不可变的 tested commit、dirty tree、runner、lockfile 哈希、精确调用命令或开始时间，缺失值保留为 `null`；当前源码哈希不能补作历史证明。原身份脚本在初轮运行后修改过，受控摘要保留最初 Seal 4项被首次绑定选择弹窗阻挡的失败，再单列“完成选择”合成状态下的4项补验。非身份请求中的合成404、Calculator计算503、Buttercheck清除405也保留。

视口均为1366×900、390×900；兼容及身份入口使用减少动效，清单使用正常/减少动效。数据均为合成：兼容目录不访问API；Folio使用loopback HTTP、临时SQLite与QA actor；Richer和PassAuth明确模拟。身份入口使用App内design-mode fixture及隔离响应，不证明真实OAuth、业务后端RBAC或生产登录。

便携入口为 [acceptance/run.mjs](../../trada/design-system/test/browser/acceptance/run.mjs)，只依赖仓库源码/fixture、现有项目依赖及本机已安装的 Playwright/Chromium，不读取私有证据目录，不自动安装依赖。从仓库根目录运行；Node使用项目要求的22.x，`PLAYWRIGHT_MODULE` 指向当前环境已安装的 Playwright 模块（例如其 `index.mjs` 的绝对路径）：

```sh
node --import tsx trada/design-system/test/browser/acceptance/run.mjs --verify-evidence
node --import tsx trada/design-system/test/browser/acceptance/run.mjs --suite all --output "$PWD/output/design-system-replay-$(date +%Y%m%d-%H%M%S)" --playwright-module "$PLAYWRIGHT_MODULE"
```

`--suite compatibility` 生成当前20组测量并与受控before文件比较；`--suite pilots` 重放4个环境下两条清单任务；`--suite identity` 重放10App×桌面/移动×正常/只读预览。`--baseline` 可显式指定另一份JSON；`--apps` 只允许与 `compatibility` 或 `identity` 一起聚焦App，`pilots` 与 `all` 拒绝该参数。局部结果不得充作全量覆盖。输出目录必须不存在，避免覆盖原收据；默认不生成媒体，可用 `--screenshots` 另存本机截图。runner自分配loopback端口、使用空环境目录和合成响应；退出时关闭自身浏览器/服务，保留创建的SQLite。实际源码、运行器、依赖锁、浏览器及清理证据随新运行结果保存。

P0-3 冻结前重放于2026-10-22，以 Node22.23.3、Playwright1.62.1、headless Chromium151.0.7922.34 执行上述 `--suite all` 命令，**退出0，68/68通过**（20兼容+8清单+40身份）。当时源码输入来自 `c5ebb3d9ca542291c9559b5bd93b8e204bec6889` 加待提交重放脚本/README；不是伪称该提交已包含新脚本。前后 runnable 输入SHA均为 `f2dcda74ed68fa4b509a84ff1115b59f689395dd1614609f317aadfd036110bb`，六个runner、fixture、lock的哈希均在 [replay-receipt.json](design-system-evidence/replay-receipt.json) 中可查。受控收据SHA-256为 `efe376d9fb81340a1ffd5bd370c666557bd039aa1e55862573b07f6d3521c3bb`；原始结果SHA-256为 `e61a5e44a74017d4618848f29c2fc2c687001bd61a12b22a494c9c34c846ee7b`。该收据是P0-3重放的脱敏投影，与 `evidence-manifest.json` 中四份历史结果分开；`--verify-evidence` 验证历史四份，当前投影可用 `shasum -a 256 docs/ui/design-system-evidence/replay-receipt.json` 对照此哈希。

首次便携重放使用本机默认Node26.12.0并通过68项，原收据保留；P0-3结论以上述明确Node22运行及其源码哈希为准；整合后的最终重放另见下方收据。7项负向检查在Node22下均按预期退出1：拒绝production环境、拒绝pilots/all搭配App筛选、拒绝复用输出目录、拒绝重算哈希后仍声明失败的历史身份结果、拒绝缺失Richer返回检查的历史pilot、拒绝错误兼容基线并完成实际失败清理。检查摘要及原始哈希见P0-3收据。

最终68个browser context、浏览器和14项自有服务资源均已关闭，14个端口释放，运行PID退出；未生成截图/视频。合成SQLite关闭后保留并校验文件SHA。原始首轮、最终轮、负向收据与已关闭SQLite另存本worktree私有 `p0-replay/`，OS临时原件保留；没有删除失败证据或其他任务资源。


整合后在干净提交 `2f6979ff60fa0a1980578b62bdb8c996c53fb035` 上重新执行相同的 `--suite all` 命令，**退出0，68/68通过**。源码输入前后均无未提交项，runnable SHA-256均为 `1d1138efbb92509486ade7ffb5a06ba48f5b819519a5f1a40a6c1392ca209135`。新的 [integrated-replay-receipt.json](design-system-evidence/integrated-replay-receipt.json) SHA-256为 `d6cf11236615db8a926799ea34f5f69f22c94ba7e483ce959a2d21904e8f78b8`；原始结果SHA-256为 `93659418580c607927d4748cee07350092e0ff9de2081b46e8ef51824618f739`。收据记录全部68项结果、运行器/fixture/lock哈希及14项资源关闭状态；独立事后检查确认14端口释放、运行PID退出、68个context与浏览器关闭。P0-3收据原样保留，没有用后续结果覆盖原始记录。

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

最终本地验证绑定代码提交 `2f6979ff60fa0a1980578b62bdb8c996c53fb035`、树 `6d0536e2ebb2f80c1915b33dc7824703e09f445b`，开始/结束时工作树均干净。环境为 macOS arm64、Node22.23.3；`TRADA_FILE_SIZE_BASE=1b7112a1b4e07a5230e5cf751dd0f407fbac62be`，变更范围基线 `BASE=03fa65adcb68870c4deb1fe32089548763fc5d9f`。最终收据提交只更新本节、文档状态和 JSON 证据，没有在全量通过后修改运行代码。

[整合门禁收据](design-system-evidence/integrated-gates-receipt.json) 的 SHA-256为 `2d5483dd5d0ac1d7fd3448ee6a61b4f7e558a70d020646fc1871a7950cef07a0`。其中逐条保留命令、相对工作目录、开始/结束时间、退出码、原始日志SHA、20个App套件统计、构建范围和skip溯源。私有原始 `p0-final-validation/results.json` SHA-256为 `1a1a2f4e41bbb083c70c4d5ef3be5f6ea52aacf7e58c75a66e9c15db8b179756`；原始日志、数据库和媒体均未提交。独立评审逐一复核10条命令的日志哈希，未发现收据与原件不一致。

| 验证命令 | 退出码 | 结果及边界 |
|---|---:|---|
| `npm run verify:affected -- --base "$BASE" --dry-run` | 0 | full + user-guide；按两条任务整合后的实际差异确定范围 |
| `node --import tsx trada/design-system/test/browser/acceptance/run.mjs --suite all --output "$FRESH_REPLAY_OUTPUT" --playwright-module "$PLAYWRIGHT_MODULE"` | 0 | 20兼容 + 8清单 + 40身份，68/68；全部合成数据与鉴权边界仍适用 |
| `cd trada/design-system && node --test test/*.test.mjs` | 0 | 201/201，0 skip；在包目录实际运行 |
| `npm run verify:architecture` | 0 | 架构与版本/入口门禁通过 |
| `npm run check:boundaries` | 0 | 共享 UI 与产品集成边界通过 |
| `npm run lint` | 0 | 全仓通过 |
| `npm run build` | 0 | 共享包及全部10 App前端/后端构建通过 |
| `node --test docs/ops/nginx-trada-dual-app.test.mjs docs/ops/richer-compose-topology.test.mjs` | 0 | 41/41，0 skip |
| `node --test trada/tooling/scripts/ops/delete-auth-user.test.mjs` | 0 | 121/121，0 skip；两项SSH旧断言修复随 `1b7112a1` 整合 |
| `npm run verify:affected -- --base "$BASE"` | 0 | 完整入口耗时2432.575秒；含全量test/lint、10前端/10后端构建和user-guide检查 |

完整入口中的10前端Vitest共204个文件、2315项测试通过，0 skip；10后端Vitest共277个文件、2867项通过，另5个文件31项既有skip（Stoka6、Richer25）。表中数字不混入其他Node测试，不把skip计为通过。首次根构建与完整入口内的前后端构建均成功；现有大chunk提示仍保留，不作为性能改善证明。

### 条件跳过的统计更正

此前账本写“2项运维skip”不完整：只统计了 `verify-final-remainder.log` 的Richer/Linux两项，漏计更早 `ops-recheck.log` 中的Stoka Docker挂载验收。当前完整入口实际有**3项既有运维条件skip**，没有新增或放宽任何skip。以下三份测试文件在 `03fa65ad`、`1b7112a1` 与 `2f6979ff` 的Git blob完全相同，三版本完整blob值已存入整合门禁收据。

| 未执行的验收 | 原有条件 | 历史记录 |
|---|---|---|
| [Stoka真实Docker静态挂载切换/回滚](../ops/stoka-static-bindmount.test.mjs) | `TRADA_RUN_DOCKER_STOKA_STATIC_TEST=1` | 私有 `ops-recheck.log:320-332` |
| [Richer真实容器与完整回滚](../../trada/tooling/scripts/ops/full-release-containers.test.mjs) | `TRADA_RUN_FULL_CONTAINER_TEST=1`，指定SHA-256镜像 | 私有 `verify-final-remainder.log:2048-2050` |
| [Linux非所有者提权读取](../../trada/tooling/scripts/ops/folio-runtime-fence.test.mjs) | Linux且 `TRADA_PROTOCOL_PRIVILEGE_FIXTURE=1` | 私有 `verify-final-remainder.log:2893-2894` |

### 冻结前历史与当前限制

冻结前全量入口曾被两项SSH旧断言阻挡，后续以分段结果补齐；当时不能宣称全量通过。当前已整合另一任务的正式修复，原始121项及完整入口均退出0。首轮失败、旧路径修正、Richer夹具修复、旧分段结果和P0-3重放收据继续保留，没有覆盖旧失败记录。

主工作区已从 `1b7112a1` 快进至已验证的代码提交；两份旧UI文档先按字节备份并核验SHA后同步。FormDesk App.css的体量基线已从3216收紧到3189，对 `1b7112a1` 的体量检查退出0、门禁回归11/11通过。另一任务的18文件由其提交整合；除保留双方边界测试内容和本任务所需的FormDesk体量收紧外，没有改写其成果。另一条技术债任务现在使用独立 `Trada-debt-sweep` worktree，其未完成改动未纳入本次交付。

本地通过不等于GitHub或线上通过：本轮最终审计时，另一任务报告 `1b7112a1` 的 [GitHub x64 CI](https://github.com/Naastek/Trada/actions/runs/39760170560) 在Stoka `ResizeObserver` 测试夹具失败，正由其独立工作树处理。当前交付没有触发或完成自己的远端CI；真实OAuth、后端RBAC、Richer PostgreSQL、真实触屏/读屏和其余App完整业务任务仍未验证。M1全范围及M4/M5继续按上表保留未完成边界。

原始浏览器验收的服务与最后一轮14项资源已关闭并核验PID退出、端口释放；68个context和浏览器关闭，清理错误为0。合成SQLite、首轮失败、截图、录屏和日志继续保存在本worktree私有证据目录；便携重放默认没有生成媒体。验收时地址已失效，安全重启入口见[浏览器说明](../../trada/design-system/test/browser/README.md)。实施分支和worktree保留用于下一增量及证据回溯；本轮未push、未部署、未创建PR、未删除分支。

五个初始冻结提交已各存一份外部format-patch。最终全部提交另以带基线前提的Git bundle和SHA清单补充备份；恢复前提为仓库已有 `03fa65ad`，外部目录为本任务的 `design-system-freeze` 目录，具体文件和校验结果随最终交付报告给出。

## 本轮已授权增量与顺序

| 候选 | 范围 | 验收条件 | 风险与前提 |
|---|---|---|---|
| A：M1最小机器基线 | 补齐10 App页面/状态/入口/owner的最小清单；优先细化PassAuth与FormDesk的未验状态 | URL与源码入口可校验，每项标明已验/未验/不适用及证据；不将静态盘点或合成夹具提升为真实业务验收 | 需保留真实登录、文档导出和设备测试的证据缺口；不批量晋升stable |
| B：M4单一表单任务 | 仅选FormDesk“编辑草稿→预览→返回继续编辑”，冻结3–5条文档版式/状态例外后再迁移外围共享控件 | 保留原文、空白、金额、双A4、返回位置与焦点；覆盖正常、空/错误和窄屏任务 | 与并行技术债拆分的DraftWorkbench/DocumentPreview存在文件交集，须先确定归属；不迁移金额、权限或文档业务规则 |

两项已获顺序实施授权：A验收并提交后才开始B，最后完成全量验证和报告。全程不新增依赖、不手改构建产物、不批量上移业务规则；满足任务终止条件即停止扩张。main保持原状，成功后仅发一次快进确认。
