# Arc、Ant、Carbon 融合实施记录

日期：2026-10-26。状态：**本轮本地实施与分阶段验证完成**，见[最终收据](2026-10-26-local-receipt.json)。用户已授权按[六批计划](../plans/2026-10-25-design-system-synthesis.md)本地实施及验证。独立工作区为 `uiarc-research/Trada`，基线 `f51ed3f6f3bd0fe57a37d26d3d036872f953158d`；本轮没有提交、推送、合并主工作区或部署生产。

## 实施结论

形成一套由 Trada 自己维护的接口和采用规则。Arc 的局部状态、视觉反馈和来源关联，Ant 的校验、提交与复杂任务模式，Carbon 的语义、可访问性检查和成熟度证据，分别进入共享组件、试点页面与说明。产品没有新增三套并行规范，也没有直接依赖三家整套组件包。

这不是“三家和现有实现已有统一胜负”的结论。原生 Ant 的简单编辑任务已建立比较基准；它在复杂表单、虚拟表格的功能深度仍是优先候选。本轮普通清单和字段反馈所需行为已在自有接口实现并验证，但没有由此证明自有实现全面优于 Ant。Arc、Carbon 的视觉方向样例不是它们原生组件的功能验收；未经运行的能力继续按资料证据登记。

## 十类能力的采用结果

| 能力 | 采用与实现 | 质量依据与边界 |
| --- | --- | --- |
| 视觉、排版、层级 | 保留紧凑工作区、中文密度及现行几何；增加一致的控件反馈和错误呈现，提供五方向比较样例 | 同内容宽窄屏观察；美观是设计判断，尚无产品负责人偏好投票或用户任务计时 |
| 主题与 token | 语义状态色、焦点和按压 token；四品牌分别提供亮暗基础角色 | 八组语义前景/背景对比度自动验证；暗色为受控组件能力，产品未新增持久化入口，不能称全部页面暗色认证 |
| 表单 | Button loading；Field、TextArea、Select、File 错误关联；Folio 元数据必填、Richer 集团/名称首错定位及原生 Enter 提交 | 校验依照已有业务契约，不改金额/空值语义。Ant 保留原生基准；动态依赖、字段数组不是本次新增需求，未假造实现 |
| 表格与筛选 | 共享受控 TableToolbar，Folio 与 Richer 两个独立适配，结果读数、清除筛选和 URL 原子更新 | 保留原排序、分组及服务端范围。普通表格没有新增虚拟化、分页或批量业务动作；大数据比较不外推至复杂矩阵 |
| 浮层与详情 | 复用已有 Modal / FloatingPopover 和层级；新表单走其焦点生命周期，外部保存按钮关联 form | 没有发现本轮任务需要替换整个浮层内核；会话硬门禁仍优先，浮层既有专项测试保留 |
| 动效 | CSS 局部按压、加载反馈及共享时长，保留可打断浮层和 reduced-motion | 本轮没有复杂跨组件形变，未引入 Motion 依赖；减少动态时保留状态与焦点 |
| 加载、空、错、成功 | 在控件、字段、区域与通知原职责内统一反馈，保存期间保留焦点/宽度，失败保留草稿 | 原有 states / toast 未被替换；没有把演示成功当作实际后端成功 |
| 业务摘要与原件核对 | 新 EvidenceMarker；Expenses PDF 字段双向定位、Buttercheck 原件按钮适配；原摘要继续接收真实 App 状态 | 共享层不制造置信度、OCR 或财务结论；修复税额 9.00 误匹配总额 109.00 的数字边界，保留坐标计算 |
| 无障碍与成熟度 | 标签与说明分离、真实焦点目标 ARIA、键盘激活、首错定位、对比度、减少动态逐项验证 | 自动化和 Chromium 证据可追溯；人工读屏及所有业务页全部状态认证未完成，catalog 不升级为虚假 stable/verified |
| 使用说明与 AI 查询 | 唯一 UI 规范、组件说明、catalog、34 个许可明确的上游原件、339 项私有研究双副本 | 原件按版本和哈希读取；上游 AI 提示不自动执行，Pro 源码未取得 |

不整库引入 Ant 的依据是：本轮已实施的任务行为有可重复验证，尚无证据表明整库替换会进一步改善这些任务。不是因为现有组件拥有优先保留权。对未来需要复杂依赖、字段数组或固定列/虚拟表格的任务，应继续用原生 Ant 进行同条件比较，若质量更优则通过 `@trada/ui` 替换底层。

## 六批交付与文件入口

| 批次 | 本轮交付 | 状态边界 |
| --- | --- | --- |
| 1 参考库 | [原件快照](upstream/README.md)、版本/许可/哈希；本机完整研究与压缩副本 | 本地已保存，可进 Git 的文件尚未提交；两份本地副本不等于异地备份 |
| 2 同任务比较 | `trada/design-system/test/browser/synthesis.*`、原生 `ant-comparison.*`、PDF 和状态 fixture | 合成内容，不接生产；五方向仅外观，原生 Ant 另页运行 |
| 3 基础 | `controls.tsx`、`form.tsx`、`fieldFeedback.tsx`、`choiceSelect.tsx`、tokens / inputs / theme | 公开可选属性兼容旧调用；没有新增生产运行时依赖 |
| 4 完整任务 | Folio 清单/编辑、Richer 合同工具条和主档编辑、利润保存反馈 | 真实本地 Folio 服务验收；Richer 组件流程与既有 App/API 回归，未称真实 Postgres 新流程验收 |
| 5 原件与摘要 | `evidence.tsx`、Expenses PDF/核对编辑、Buttercheck 证据图 | 两页真实合成 PDF 在实际渲染器双向定位；不是新增识别引擎 |
| 6 收口 | [组件说明](../component-feedback-and-evidence.md)、唯一规范、catalog、实施账本、自动门禁、独立复查及资源收据 | 每项按证据层级记录；人工读屏、生产、主工作区集成另有边界 |

## 比较样例与复现

样例文件位于 `trada/design-system/test/browser/`。`synthesis.html` 的当前、Arc、Ant、Carbon、融合方向共用同一真实 Folio 清单组件和合成数据，适合比较外观密度，不能用于证明供应商功能差异。`ant-comparison.html` 使用隔离安装的 **antd 6.6.7** 原生 Form / Table / Modal，与 Trada 使用同一 `fixtures/catalog.ts` 数据。`?rows=3|100|1000` 控制数据量。`evidence.html` 使用实际 InvoicePdfReview 与两页合成 PDF，`feedback.html` 展示实际字段、选择、上传和忙碌状态。

Ant 安装及 Vite alias 只在 `.codex-local/uiarc-execution/ant-benchmark/` 和本任务配置中，不写入根生产依赖。该目录的锁文件、配置、构建日志保留以供复现。使用 Node 22、React 19；Linux Node 22.16.0 容器内离线 `npm ci` 已验证该隔离比较包可安装。未增加用户日常开发的必需安装步骤。合成 PDF 可用 `create-evidence-fixture.mjs` 重新生成，需要开发机已有 pdf-lib 与 pdftoppm。

此比较构建包含 Folio 组件、各 App CSS 和 PDF 运行器，不能把单个 Ant chunk 大小与 Trada 全部产品包体比较。没有用户任务耗时测量，也没有宣称节省比例。比较记录将观察、设计判断、自动化结果分开；某一方向好看不构成业务替换的充分依据。

## 验证与证据

完整原始日志、截图、录屏和运行清单位于本工作区 `.codex-local/uiarc-execution/`；不含真实生产业务数据。[最终收据](2026-10-26-local-receipt.json)保存 38 个最终源码/测试/目录文件的哈希、分阶段退出结果、日志哈希和浏览器结果。

`verify:affected -- --dry-run` 判定 full。全量入口依次完成体量、包构建、lint、架构、十 App 前端/后端回归及全部运维核心测试，在 Folio 构建时被新增测试误用的 Testing Library 查询参数类型拦截，原入口退出码为 1。修正为等价的名称正则后，完整重跑全部 Web 构建、全部 API 构建及 user-guide，均退出 0；最终 Folio 117 项、lint、catalog 32 项和使用指南补验通过。没有把原入口改记为退出 0，也没有重复执行输入未变的后端和故障测试。

最后的 Folio 保存反馈修复发生在首轮前端测试之后，因此额外重跑了最终 Folio 全套测试、lint、目录、体量、边界、架构和实际离线/在线验收。全部 App 构建使用修正后的源码。共享 UI 259 项通过，其余运行源码未变，指纹在收口时再次核对。条件跳过的 PostgreSQL / 容器场景保留在收据中，不计为真实环境通过。

- 静态与目录：完整 AST 列标签、表格容器及顺序未改变，目录仅按真实源码更新位置和哈希；32 项正反向 catalog 门禁通过。
- 组件与业务：覆盖 busy 重复提交/焦点/宽度、字段名称/错误说明、选择/上传真实焦点目标、原件 marker、金额数字边界；相关 App 回归与全量结果以末次日志为准。
- 真实本地流程：新建私有 PassAuth / Folio SQLite；真实登录、Folio 与 PassAuth 往返切换、退出撤销后的 401、无模块 grant 普通账号的 403、必填无写请求、首错聚焦、Enter 恰好一次创建、刷新恢复、筛选 URL 保留、原子清除筛选。示例集团只有验收标记，无真实业务资料；未配置飞书或其他 App 的写入投影。
- 浏览器样例：桌面 1440px / 窄屏 375px，10 App CSS × 亮暗矩阵；这证明共享组件和 App 样式共存，不代表登录过全部十个 App 或走完全部业务。PDF 使用真实合成两页原件，验证字段到跨页高亮、标记到字段焦点及窄屏几何。
- 比较补验：原生 Ant 必填聚焦和有效保存通过；Trada 与 Ant 分别渲染 100 / 1000 条同源合成记录，数量正确、末行可达。列结构不同，未用作速度排名。四品牌 × 亮暗共八组窄屏无溢出；选择错误清除、上传格式拒绝的 ARIA 说明、有效文件清错、只读/禁用通过。
- 失败恢复：Folio 新增回归先复现“重试成功仍留旧错误”，修复后 App / CatalogTable 81 项通过。另以真实浏览器断网造成请求失败，再恢复网络向本地 API 保存，核对错误清除、草稿保留及刷新后的真实持久化，未伪造接口响应。
- 独立评审：分别复核共享反馈、原件/主题、表单流程。发现并修复 URL reset 旧闭包、标签误含错误文本、暗色 strong 对比度、金额后缀误匹配、多输入表单 Enter 无提交等具体问题；末次定向复查无遗留 P1/P2。

历史失败保留：Node 26 实验性 Web Storage 与测试 JSDOM 环境冲突；Node 22 沙箱内 HTTP 测试被 listen EPERM 阻止；一次编辑中重复声明 Folio 状态被编译拦截；新增测试误用 Playwright 的 `exact` 参数被 TypeScript 拒绝。均分别纠正运行环境或实现，不删除断言、不缩小测试来换取通过。验收脚本还曾使用错误 API 路径或旧按钮名称；修正后重跑，不把脚本首败归因于产品。任务网关最初改写 Host，导致 PassAuth 的 Origin 校验拒绝退出；修正本地转发后，真实退出/权限复验通过，产品校验未削弱。

## 放行边界与资源

本轮范围是已授权的本地实现和验证。没有修改数据库 schema、后端接口、生产配置、业务权限或真实财务数据。品牌偏好协议、会话 token 存储和硬门禁沿用原契约。

人工读屏、真实业务用户的美观偏好和任务计时、线上环境、所有业务页完整暗色认证不在本次自动通过范围。它们不是用组件测试可以代替的证据；本轮不开放新的产品暗色偏好，不发布生产。旧 M1 至 M5 的未完成项和 70 页目录未验证状态继续保留。

工作区及未集成成果保留供审阅。任务自建服务、命名浏览器和临时容器已停止；7186 至 7192 无监听，Ant 临时容器不存在。保留示例数据库、源码原件、比较依赖、构建、配置和私有日志，不删除恢复材料。后续合入并发主工作区后，必须按合并后的输入重新验证；提交、主工作区集成、push、生产部署分别按后续实际授权执行。

以下为**验收时地址，当前已停止**。在本工作区根目录重启：

```bash
# 真实 PassAuth / Folio，私有样例库保留；网关为 http://127.0.0.1:7192
python3 .codex-local/uiarc-execution/run-local-acceptance.py

# 比较样例开发入口：http://127.0.0.1:7186/trada/design-system/test/browser/synthesis.html
PATH=/opt/homebrew/opt/node@22/bin:$PATH node node_modules/vite/bin/vite.js --config .codex-local/uiarc-execution/vite.config.mjs

# 已构建比较页：http://127.0.0.1:7187/trada/design-system/test/browser/synthesis.html
PATH=/opt/homebrew/opt/node@22/bin:$PATH node node_modules/vite/bin/vite.js preview --config .codex-local/uiarc-execution/vite.config.mjs --host 127.0.0.1 --port 7187 --strictPort
```

每条命令按需单独启动；本地验收启动器退出时回收自己的子服务，数据库不会删除。重启前仍须按资源规则确认端口和目录归属。
