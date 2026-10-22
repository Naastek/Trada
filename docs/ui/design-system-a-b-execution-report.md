# Trada A+B 执行报告（2026-10-22）

## 状态

- 报告冻结时终态：**SUCCESS-PENDING-FF**。A、B及C规定验证已完成；main快进等待用户一次确认。
- 分支：`codex/design-system-a-b-20261022`；完整C验证绑定HEAD：`b4de33e89f56c858e4f3049a851c78dd5fc6c5d7`，tree：`756b9a91a32f2f818be0bb912afc343e6a206a9a`。
- 本报告及最终文档/JSON收据作为第8个提交；前7个提交已完成。报告提交SHA由Git历史和最终回复给出，避免在文件内伪造自身提交哈希。
- 最后提交仅包含报告、账本、索引、契约和C收据，运行代码与上述验证HEAD一致；新文档另做链接/锚点与文档门禁检查。
- A：10/10运行App、70条页面/入口机器基线与负向门禁完成。B：FormDesk现有编辑→放大预览→返回流程完成；20项聚焦回归及16个浏览器场景通过。
- 全部70行仍为运行未验证；本轮完成不等于M1–M5全范围完成。本报告记录提交前冻结状态，后续获准快进的结果另由两处HEAD回读确认。

起点核实为main `aa430ac26e248366ba2821097036aa8bd33b28fe`、干净、领先origin/main 10；证据目录当时实际有8个JSON，并非输入中的6个。A三提交和干净检查发生于12:20 UTC，随后才开始B；B三提交和干净检查发生于13:12 UTC，另用一个纯文档提交封存已发生的检查点。当前实际集成范围为 `aa430ac2..HEAD`；输入D5中的 `a983...HEAD` 不作为main的快进起点。未访问并行债务工作树。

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

原34个入口、53个模块和10条App基线字段均保留。70行包括主页面、URL下钻与弹窗入口，不能解释为70个独立屏幕。PassAuth完整3个管理view加登录/详情/飞书入口共6行；FormDesk完整10个hash页面加飞书入口共11行。7类states是待核验维度，未逐一证明适用性，不用n/a掩盖缺口。

[门禁](../../trada/design-system/test/app-baseline-catalog.test.mjs)精确比较runtime manifest集合、entry/owner归属、页面审计集合和URL proof；PassAuth/FormDesk主枚举由TypeScript AST提取，其他URL以绑定的源码片段和AST字面量验证。动态ID/JSON只证明读写入口与已注明的解析边界，不证明业务可达或有效参数全集。新增路由仍须人工补齐审计集合。

删除owner、错误entry、虚构URL、伪造哈希、删除App五类负向探针均实际触发错误；每页、状态、evidence、proof的删项回归保持红。独立评审的2,431个删项fixture无漏拒；原architecture-catalog门禁保持通过。234项证据对应79个源码/测试文件，SHA仅证明输入内容，不是运行成功声明。

## 2. B迁移与冻结例外

保留现有提货/送货单的放大预览入口。App本地返回上下文保存编辑控件、选区、控件内及祖先滚动，关闭后恢复；没有既有编辑上下文时仍回到放大按钮。路由/会话拆卸不恢复旧目标。弹层复用共享焦点生命周期、Button和动效，加载呈现复用LoadingState；只读放大视图不再呈现无法保存的快速编辑框。实际运行实现只在FormDesk前端5个文件，共享API/行为、后端、领域计算、识别、签署、模板和导出均未改动。

下表摘录[唯一例外登记](../../trada/docs/ui/trada-ui-design-system.md#例外治理)，固定3条：

| 例外 | 文件/选择器 | 原因 | 退出条件 |
|---|---|---|---|
| 横版A4与双纸张缩放 | `DocumentPreview.tsx`的`FORMAL_SHEET_WIDTH_PX/HEIGHT_PX`；`App.css`的`.paper-sheet`、`.dual-sheet-stage`、`.document-frame__stage/__scale` | 1080px、297:210比例及按车辆分页须保持 | 两个长期消费者证明相同几何不变量，并通过宽窄屏/分页/真实导出后重新评估 |
| 纸内快速编辑 | `DocumentPreview.tsx`的`EditablePreviewValue`；`.paper-field-input`、`--multiline`、`.paper-field-select/control` | 固定纸张单元格中的输入尺寸；选择与日期继续走共享控件 | 共享显式尺寸能力能在两个长期纸张消费者保持版式、原格式、键盘和只读行为 |
| 放大预览surface | `DocumentPreview.tsx`的`ExpandedSheetDialog`、`DocumentPreviewDialog.tsx`；`.document-preview-modal__dialog/__body/__sheet-shell` | 自然纸张宽度、内部滚动和窄屏审阅 | 共享Modal已有显式扩展满足相同表面，且两个消费者完成焦点/滚动回归；不改共享API绕过范围 |

用户明确将B2的“金额”核验校正为现有件数、吨数原格式。初次14项为8失败、6通过，5组均含失败的返回场景；已有数字、原文、分页及错误边界不变量原先通过，没有伪称它们全部曾损坏。后续补足Escape、遮罩、无编辑上下文、快速填写及两种滚动回归；两种滚动问题各有先红后绿证据，最终20项通过。旧导入护栏随弹层提取精确更新，未删减断言；lint修复仅提取等价DOM恢复命令，未关闭规则。

浏览器为1366×900/390×900 × normal/reduced-motion × 编辑返回/只读/401/403，共16场景。12次空白/非空提货及送货往返全部恢复焦点，滚动与编辑框位置误差0px（原容差2px）；`0012.00`、`0.1200`及原文空白保留。双A4内容、1080px横版比例和单页放大正确。展开反馈21.6–70.3ms、关闭20.8–33.5ms；字体/动效/稳定帧等待单列，不能当作真实用户性能。

前6次未通过记录、第7次通过及最终等价DOM函数提取后的第8次16/16通过均保留。修正过fixture路径、UTF-8、刺激和可见/离屏前置条件；未放宽黄金值或断言。真实前端200、真实后端未登录bootstrap401已探测；角色与数据边界为显式合成响应。

体量仅收紧：DraftWorkbench 2314→2313、DocumentPreview 1821→1799；App.css 3189、App.test 5151保持；新增文件均低于1000行，无新依赖。

## 3. 验证证据

C按规定顺序执行，全部绑定同一干净HEAD及输入指纹 `6f4045f5f5b3846fb67faca93316bef08534b4fecb4da9510158d93ff0ea6b8d`；逐命令原始日志哈希、cwd、时间和首败记录见[最终门禁收据](design-system-evidence/a-b-final-gates-receipt.json)。cwd `.`代表本任务worktree根，UI测试在包目录运行。没有重跑上一批68场景。

| 命令 | cwd | 退出码 | 关键数字 | 耗时 |
|---|---|---:|---|---:|
| `node --test test/*.test.mjs` | `trada/design-system` | 0 | 214通过，0跳过；新增门禁13组 | 20.624s |
| `npm run check:file-size` | `.` | 0 | 1326文件；58个既有例外；仅收紧2项 | 0.408s |
| `npm run verify:architecture` | `.` | 0 | 669源码、27个package manifest | 166.884s |
| `npm run check:boundaries` | `.` | 0 | strict边界通过 | 0.576s |
| `npm run lint` | `.` | 0 | 全部共享包与App通过 | 67.968s |
| `npm run build` | `.` | 0 | 10前端及10后端构建通过 | 390.067s |
| `npm run verify:app -- formdesk` | `.` | 0 | 前端367、后端329通过，含lint/build | 144.681s |
| `npm run verify:affected -- --base 03fa65adcb68870c4deb1fe32089548763fc5d9f --dry-run` | `.` | 0 | 确认full + ops/tooling + user-guide；无--full绕过 | 0.387s |
| `npm run verify:affected -- --base 03fa65adcb68870c4deb1fe32089548763fc5d9f` | `.` | 0 | 10前端2335、10后端2867通过；31 PG及3 ops条件跳过 | 2267.169s |
| `node --test trada/tooling/scripts/docs-app-inventory.test.mjs` | `.` | 0 | 新增文档入口检查通过 | 0.146s |

第9项首次退出1：Richer窄屏地图用例在`App.test.tsx:904`等待“客户集团列表”超时，该轮220通过、1失败。其测试和业务组件在`03fa65ad`、`aa430ac2`和本轮HEAD的blob一致；但不能据此宣称这三个版本的全部依赖相同。未改代码、超时、断言或skip，依次复查单例1/1、同文件120/120、Richer全套221/221，再重跑实际全量通过。单例的119项是`-t`过滤，完整套件未跳过它们。可能存在resize监听注册时序窗口，**根因尚未确认，也未声称已修复**；首次失败与诊断被完整保留。

最终全量中的31项PostgreSQL条件跳过与3项运维条件跳过均为既有条件，源文件相对历史基线不变，没有新skip。31项来自Stoka 6、Richer 25；运维3项要求Docker静态挂载、固定镜像全容器或Linux特权fixture，不计入通过。

## 4. 未覆盖与风险

- 真实OAuth、PassAuth/RBAC及业务后端权限没有被合成浏览器验收覆盖；只读呈现修复不是授权模型变更。
- 未验证真实PostgreSQL、真实导出/打印、触屏与读屏；本地macOS arm64/Node22结论不替代Linux CI或线上证明。
- Richer首败未稳定复现，根因仍未知；未来再次失败应先取证监听与resize顺序，不能增加timeout或skip制造通过。
- 全部70条目录行保持unverified，其他App新增路由及复杂动态参数仍须补盘点和真实任务证据。
- 根据现有发布分类，catalog路径使A数据及B实现两提交被归为10 App patch，两者均含Release-Note-Zh；实际运行代码只改FormDesk，且本轮没有发布。

## 5. 终止判定

满足T9：A、B及规定全量验证完成，停止代码扩张。未触发T1–T8：没有同一失败连续3次无进展修复；B不需要共享API/行为或业务规则上移；固定3条例外；main未变且未修改其他任务工作；两次本地服务都成功启动；无放宽断言、新skip或删测试。开始11:55:38 UTC，6小时时点17:55:38 UTC；完成时间以C收据和最终提交为准。

报告冻结时为SUCCESS-PENDING-FF。只在文件清单、实际Git范围与ff命令提供给用户并获一次确认后快进main；拒绝或未回复保持本状态。未push、未部署、未建PR、未删除分支。

## 6. 证据清单

| 文件 | SHA-256 |
|---|---|
| [docs/ui/design-system-evidence/m1-baseline-receipt.json](design-system-evidence/m1-baseline-receipt.json) | `f35e05d1c20d6f28698f5d5ba18c3b1f18b5fc4053c7cef6197fa6f6691dde17` |
| [docs/ui/design-system-evidence/formdesk-preview-gates-receipt.json](design-system-evidence/formdesk-preview-gates-receipt.json) | `f10587effdf226e4e7002744a61cf0f488e67a1938e9f135fe26e71f6134a828` |
| [docs/ui/design-system-evidence/formdesk-preview-browser-receipt.json](design-system-evidence/formdesk-preview-browser-receipt.json) | `76a11c15e27833c220b1f4802241ac2b2ed1df076b036f804970026ce5fa0212` |
| [docs/ui/design-system-evidence/a-b-final-gates-receipt.json](design-system-evidence/a-b-final-gates-receipt.json) | `1680fe7d26f7d902cc0a370b44bed7f074f7f9bdbcb03eba5f5fbcfe3de4d9a5` |
| [trada/design-system/catalog.json](../../trada/design-system/catalog.json) | `af3e8b29e8631fe1c7dbbb9b28f4f7aeef940b16503cf47965e1ecf893ded127` |
| [trada/design-system/test/app-baseline-catalog.test.mjs](../../trada/design-system/test/app-baseline-catalog.test.mjs) | `b4e4b42aa0d27fe4d7f36f529ca61fb4e002e019eb835212fc4fb4a79a794cef` |

原始首败、诊断、门禁日志、服务PID/工作目录/端口清理收据及两份合成SQLite保留在本worktree私有`.codex-local/design-system-a-b-20261022/`。没有提交日志、数据库、截图或录屏。两组本任务服务均已停止、5174/8791已核验释放，浏览器context和进程已关闭；独立worktree和分支保留供审阅及待确认集成。

前7个提交如下，本报告提交为第8个：

```text
42f93dbc chore(ui): extend catalog with app page baselines
ded8f6d2 test(ui): gate app baseline catalog against runtime manifest
db3eba60 docs(ui): record M1 baseline coverage and gaps
1ffce0cd test(formdesk): reproduce draft preview return regressions
aa6f751d refactor(formdesk): align draft preview flow with shared UI contracts
e165779c docs(ui): record FormDesk pilot evidence and frozen exceptions
b4de33e8 docs(ui): seal the B commit checkpoint
```

## 7. 回滚与下一步

无需改动main或生产即可保留本分支供审阅。若随后获授权撤回B并保留A，仅在本任务分支、干净工作区内操作；先从最终回复或Git历史填写本报告提交的完整SHA，固定回退范围，保持测试、目录哈希及实现成套：

```sh
ab_report_commit='填写最终回复中的报告提交完整SHA'
git revert --no-commit "db3eba6003f5289ba9dd75bb3d6eb481320c0823..${ab_report_commit}"
# 审核差异并重新验证后，再提交回退；本轮未执行。
```

下一步建议的M4范围仅为一个独立普通编辑表单的“编辑→校验→保存失败→重试→返回”任务，先确定App自有adapter和状态证据，避免涉及金额/权限/复杂纸张；需要后续单独授权，本轮不开始。当前唯一可执行后续为用户审阅后确认是否快进main。
