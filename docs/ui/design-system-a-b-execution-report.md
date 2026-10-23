# Trada A+B 执行报告（2026-10-23）

## 状态

- 终态：**SUCCESS-PENDING-FF**。A、B及合入最新main后的规定验证已完成，main快进待用户单独确认。
- 分支：`codex/design-system-a-b-20261022`。保留原8个A+B提交，本次合并与适配为第9个本任务提交；相对main `49981a7056b8c52e8e81de428e9136c98dbe1005`共9个提交。最终提交SHA由Git历史与交付回复给出。
- 本次测试的是待提交合并文件树：父HEAD `c07c9410dad070937c942b8a7479225a812373ef`，合入main `49981a7056b8c52e8e81de428e9136c98dbe1005`，测试树 `0fb4f5c8414ca693e562d6b031d1b54554bf9af1`，全量输入指纹 `74fcee81d24e1dab9727f7c6697b74b3b7df0b4342a51b332b5a6b03d0acf209`。不能把旧父HEAD说成已包含合并代码；最终补充的文档/收据另做门禁和链接检查，代码输入保持不变。
- A：10/10运行App、70条页面/入口机器基线及负向门禁通过；全部70行仍为`unverified`。B：22项预览回归、118项受影响测试、16个浏览器场景通过。完整C结果见第3节。
- 本轮在目标任务完成并超过用户要求的15分钟等待后，于2026-10-23 05:59 UTC恢复。用户已授权在本分支合入完成的main、必要适配、验证、评审及本地提交；没有授权main快进、push、部署或PR。本轮未访问并行债务工作树。

## 1. 覆盖矩阵（A）

| App | 页面/入口行 | verified | unverified | n/a | 缺口 |
|---|---:|---:|---:|---:|---|
| passauth | 6 | 0 | 6 | 0 | 真实身份、历史导航、next可达性 |
| formdesk | 11 | 0 | 11 | 0 | 本轮仅合成预览返回；真实角色及其他页面未验 |
| stoka | 13 | 0 | 13 | 0 | 复杂JSON、个人视图和库存筛选 |
| seal | 7 | 0 | 7 | 0 | 首次绑定、真实签章与导出 |
| expenses | 8 | 0 | 8 | 0 | 真实批次、外部连接及写入 |
| richer | 14 | 0 | 14 | 0 | 动态实体、合同版式及财务流程 |
| calculator | 1 | 0 | 1 | 0 | 真实记录及金额结果 |
| folio | 8 | 0 | 8 | 0 | 服务端catalog和单向读模型完整任务 |
| buttercheck | 1 | 0 | 1 | 0 | 会话内历史和批次恢复边界 |
| label | 1 | 0 | 1 | 0 | 实际打印、样品及打印几何 |

原34个入口、53个模块和10条App基线字段均保留。70行包括主页面、URL下钻与弹窗入口，不等于70个独立屏幕。PassAuth完整3个管理view加登录/详情/飞书入口共6行；FormDesk完整10个hash页面加飞书入口共11行。7类states是待核验维度，不用n/a掩盖缺口。

[机器门禁](../../trada/design-system/test/app-baseline-catalog.test.mjs)比较runtime manifest集合、entry/owner归属、页面审计集合和URL proof；PassAuth/FormDesk主枚举由TypeScript AST提取，其他URL绑定源码片段及AST字面量。动态ID/JSON只证明读写入口，不证明业务可达、授权或参数全集。五类负向探针及每页/状态/evidence/proof删项门禁保留；13组目录测试与原architecture-catalog门禁通过。

main拆分了原有大型测试和模型。逐页语义核对后更新50处旧证据哈希、补入33处对应的拆分测试引用；267项证据对应95个实际文件。没有降低最小证据数量、URL断言或删项护栏，没有把页面升级为verified。逐页映射和理由保存在[合并门禁收据](design-system-evidence/a-b-integration-gates-receipt.json)。历史234项/79文件的收据只描述原A时点。

## 2. B迁移与冻结例外

保留现有编辑→放大提货/送货单→关闭后继续编辑入口。App本地上下文保存编辑控件、选区、控件内部和祖先滚动；离开编辑区寻找预览入口时保留编辑位置，关闭后恢复。无编辑上下文时回到放大按钮，路由/会话拆卸不恢复旧目标。弹层使用现有共享焦点生命周期、Button和动效；加载使用LoadingState。

本轮把App本地`readOnly`属性放入main新拆出的`documentPreviewModel.ts`，保留上游模型/CSS/测试拆分。独立评审发现只读字段仍呈现84个无效果按钮，且切换只读后已有快速编辑框残留；两项回归先红后绿，修复只作用于App本地字段呈现。内联和放大纸张在只读时均使用原静态值。相对main未改共享UI API/行为、后端、权限规则、金额/数量计算、识别、签署、模板或导出。

[唯一例外登记](../../trada/docs/ui/trada-ui-design-system.md#例外治理)仍固定3条，路径随main拆分同步：

| 例外 | 文件/选择器 | 原因 | 退出条件 |
|---|---|---|---|
| 横版A4与双纸张缩放 | `documentPreviewModel.ts`的`FORMAL_SHEET_WIDTH_PX/HEIGHT_PX`；`App.workspace-paper.css`的`.paper-sheet`、`.dual-sheet-stage`、`.document-frame__stage`、`.document-frame__scale`及`App.mobile-folio.css`中的窄屏规则 | 1080px、297:210比例及按车辆分页须保持 | 两个长期消费者证明相同不变量，并完成宽窄屏、分页及真实导出后重新评估 |
| 纸内快速编辑 | `DocumentPreview.tsx`的`EditablePreviewValue`；`App.pickup-preview.css`的`.paper-field-input`、`.paper-field-input--multiline`、`.paper-field-select`、`.paper-field-select-control`及`App.mobile-folio.css`中的窄屏尺寸 | 固定纸张单元格尺寸，选择与日期继续用共享控件 | 共享显式尺寸能力在两个长期消费者保持版式、原格式、键盘与只读行为 |
| 放大预览surface | `DocumentPreview.tsx`、`DocumentPreviewDialog.tsx`；`App.pickup-preview.css`的`.document-preview-modal__dialog`、`.document-preview-modal__body`、`.document-preview-modal__sheet-shell`，以及`App.workspace-paper.css`中的宽屏/全屏规则和`App.mobile-folio.css`中的窄屏规则 | 纸张自然宽度、内部滚动与窄屏审阅 | 共享Modal显式扩展满足同等表面，且两个消费者通过焦点/滚动回归 |

用户此前已把B2的“金额”核验校正为现有件数、吨数原格式。初版14项为8红6绿，后补返回方式与滚动回归至20项；本次再补2项只读回归至22项。新增送货单断言曾误把分列数量和单位拼为`0012.00 箱`；按既有DOM纠正为精确`0012.00`，没有放宽格式、按钮数量或行为断言。

浏览器1366×900/390×900 × normal/reduced-motion × 编辑返回/只读/401/403，共16/16通过。12次空白/非空提货及送货往返保持焦点、原文空白、`0012.00`及`0.1200`；滚动与编辑框位置误差均0px（原容差2px）。双A4与所选单页放大几何通过。展开反馈22.5–68.8ms、关闭20.4–35.6ms；字体/动效/稳定帧等待单列，属于本机自动化测量。真实前端200及未登录后端401已探测，身份、角色和业务数据为明确合成边界。

main已有34个体量例外全部保留；仅把DocumentPreview从main的1610行收紧到1591，DraftWorkbench从2264到2263。采用main拆分后的文件基线，不恢复已移除的大文件例外、不放宽1000行新文件上限、无新依赖。

## 3. 验证证据

C按规定顺序重新执行；前后输入一致。旧A+B全量通过结果不作为本次合并证明。逐命令cwd、退出码、耗时及原始日志SHA见[本次门禁收据](design-system-evidence/a-b-integration-gates-receipt.json)；cwd `.`为本任务worktree根。

| 命令 | cwd | 退出码 | 关键数字 | 耗时 |
|---|---|---:|---|---:|
| `node --test test/*.test.mjs` | `trada/design-system` | 0 | 214通过，0跳过；目录门禁13组 | 18.462s |
| `npm run check:file-size` | `.` | 0 | 1502文件；34个既有例外；仅收紧2项 | 0.482s |
| `npm run verify:architecture` | `.` | 0 | 712源码、27个package manifest；架构门禁通过 | 142.099s |
| `npm run check:boundaries` | `.` | 0 | strict边界通过 | 0.56s |
| `npm run lint` | `.` | 0 | 全部共享包与App通过 | 54.414s |
| `npm run build` | `.` | 0 | 10前端及10后端构建通过 | 325.147s |
| `npm run verify:app -- formdesk` | `.` | 0 | 前端413、后端337、领域24通过；含lint/build | 134.683s |
| `npm run verify:affected -- --base 03fa65adcb68870c4deb1fe32089548763fc5d9f --dry-run` | `.` | 0 | full + ops/tooling + user-guide；未用--full绕过 | 0.347s |
| `npm run verify:affected -- --base 03fa65adcb68870c4deb1fe32089548763fc5d9f` | `.` | 0 | 10前端2445、10后端2914通过；31 PG及3 Node ops条件跳过 | 2281.505s |
| `node --test trada/tooling/scripts/docs-app-inventory.test.mjs` | `.` | 0 | 文档入口检查通过 | 0.149s |

本次合并前，目录门禁因上游拆分导致旧哈希过期而失败，语义核对并更新映射后通过。首次浏览器在Vite未就绪时未进入任何场景；就绪后16/16通过，随后因只读修复改变代码输入再次完整运行，仍16/16通过。第一次C前缀在独立评审发现问题后停止，未完成的build不计为通过；修改后从第1项重新运行。两项只读回归的红日志、一次编辑脚本语法错误和一次新增格式断言错误均保留，不冒充绿色结果。

本次第9项实际全量首轮通过；未因失败修改测试、timeout或skip，也未把任何诊断过滤当作完整通过。

本机实际31项PostgreSQL条件跳过（Stoka 6、Richer 25）及3项Node运维条件跳过均继承旧基线与main，没有新增skip。Linux会额外跳过darwin专属目录句柄用例，所以其他任务的4项不能直接套用本机。另有5个Python PostgreSQL协议fixture方法未启用，它们不计入Vitest的31或Node顶层skip；成功的Node包装用例不证明这些方法执行。Docker/特权fixture、真实PG均不能按已通过计。

## 4. 未覆盖与风险

- 真实OAuth、PassAuth/RBAC、真实PostgreSQL、导出/打印、触屏和读屏未验证。macOS arm64/Node22本地结果不替代Linux CI或线上证明。
- 全部70条目录行保持unverified；本轮合成预览任务不代表整个页面或M1–M5完成。
- 只读签章图层仍有无效果调整按钮，这是main原有行为；本轮未触及，签署属于用户明确排除范围。字段只读修复不包含签章验收。
- 2026-10-22旧全量曾有Richer窄屏测试超时，未改断言/timeout/skip，诊断后全量通过；旧根因仍未确认。本次结果单独记录，不据新的通过宣称旧问题已修复。
- catalog按现有发布分类会影响App版本归类；实际自有运行代码仅在FormDesk前端。本轮没有发布。

## 5. 终止判定

本次授权允许在自己的分支适配已完成main，原T5的并发停止点因此按新授权推进。完成后满足T9，停止扩张；固定3条例外，无共享API/业务上移、放宽断言或新增skip。06:24 UTC冻结测试输入；本次执行结束时间见收据。

终态SUCCESS-PENDING-FF。main保持`49981a70`，未快进；待提供文件清单、9个本任务提交和确切ff命令后由用户单独确认。未push、未部署、未建PR、未删除分支。

## 6. 证据清单与资源

| 文件 | SHA-256 |
|---|---|
| [a-b-integration-gates-receipt.json](design-system-evidence/a-b-integration-gates-receipt.json) | `18a11366e466fd2ede6f407fe6d2ea99baac430d77b8894dfa4bf1fbacf67bd4` |
| [a-b-integration-browser-receipt.json](design-system-evidence/a-b-integration-browser-receipt.json) | `b9bdb6ceb50ff4d9f862cb316fd9a46dc83121fe35cadcb328ce07d86956f810` |
| [m1-baseline-receipt.json](design-system-evidence/m1-baseline-receipt.json) | `f35e05d1c20d6f28698f5d5ba18c3b1f18b5fc4053c7cef6197fa6f6691dde17` |
| [formdesk-preview-gates-receipt.json](design-system-evidence/formdesk-preview-gates-receipt.json) | `f10587effdf226e4e7002744a61cf0f488e67a1938e9f135fe26e71f6134a828` |
| [formdesk-preview-browser-receipt.json](design-system-evidence/formdesk-preview-browser-receipt.json) | `76a11c15e27833c220b1f4802241ac2b2ed1df076b036f804970026ce5fa0212` |
| [a-b-final-gates-receipt.json](design-system-evidence/a-b-final-gates-receipt.json) | `1680fe7d26f7d902cc0a370b44bed7f074f7f9bdbcb03eba5f5fbcfe3de4d9a5` |
| [trada/design-system/catalog.json](../../trada/design-system/catalog.json) | `54e1280b1299ba2aa3cabf9d49c26b5f2cb2573e0878f6a75b14a9f83a352e7b` |
| [trada/design-system/test/app-baseline-catalog.test.mjs](../../trada/design-system/test/app-baseline-catalog.test.mjs) | `0c8f52f457f5fbebda4fca083afba44511393af5f7da4c7ab4a01679af31d39b` |

原四份A/B/C受控收据保留原字节，作为2026-10-22历史证据；本次另加两个小JSON，不覆盖旧结论。原始日志、失败记录、进程归属/清理收据及合成SQLite均留在本worktree私有`.codex-local/design-system-a-b-20261022/`，没有入库日志、数据库、截图或录屏。

本次两组服务均已停止，5174/8791已确认释放；浏览器context和进程均关闭。独立worktree与分支保留供审阅和待确认集成。触发本次恢复的重复监控已暂停，不再重复启动工作。

## 7. 回滚与下一步

main与生产未改变，无需对其回滚。本分支同时保留原8个A+B提交和合入的main历史；不能使用旧线性范围批量revert以免把上游改动一起撤回。若另行授权撤回整个A+B，在干净的本任务分支上先审核合并提交相对第二父提交main的净差异，再执行`git revert -m 2 <integration-commit>`并重新验证；这会撤回A+B净改动并保留上游main内容。只撤回B须另行确定精确文件和提交范围，不能直接套用整批回退。本轮未执行任何回退。

当前下一步仅为审阅并确认main快进。M4或第二个业务任务仍需后续单独授权，本轮不开始。
