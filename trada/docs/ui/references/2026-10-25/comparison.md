# Arc、Ant Design、IBM Carbon 与当前 Trada 的比较

日期：2026 年 10 月 25 日。状态：研究判断，未授权或实施组件替换。

后续状态：用户已授权本地实施；2026-10-26 的实际采用、代码和验证见[融合实施记录](../2026-10-26-implementation.md)。本文保留研究时点判断，不代表当前实现状态。

## 结论

**对于 Trada 的通用后台组件，Ant Design 是目前更值得优先验证的底座候选；对于设计系统的组织、可访问性与质量治理，Carbon 是更强的参考；对于连续形变、细腻反馈和文档证据联动，Arc 有值得采用的具体优势。当前 Trada 的优势集中在业务适配与产品集成，不能据此认定其基础组件整体优于三家。**

如果今天从零为 Trada 选择一套主要通用 React 组件库，本次基于官方资料与源码的判断偏向 Ant Design。理由是表单、表格、中文后台任务和主题定制的能力完整性，不是迁移方便。如果讨论“以谁的体系方法组织自有设计系统”，答案偏向 Carbon。两者解决的问题不同。

已有 Trada 不享有默认优先权。应先比较用户任务的完成质量，再比较采用方式、维护和迁移成本。也不能把“引入 Ant Design”理解为所有页面变成蓝色、把“参考 Arc”理解为必须使用大圆角；品牌样式和组件行为可以分别选择。

这是一轮有来源的能力比较，不是已经完成的同条件用户测试。本文没有虚构性能、任务耗时或百分制评分，也没有证明某个外部库在 Trada 全部页面已兼容。

## Trada 目前实际吸收了什么

当前项目契约明确写的是：Carbon 的体系组织与组件治理为主要参考，Ant Design 的企业任务模式和 Token 分层为补充，继续维护 Trada 实现。它没有宣称直接采用两家的组件库。

本次检查根依赖、锁文件、前端 App 依赖及共享 UI 包，没有找到 `antd`、`@carbon/react` 或 `@carbon/styles` 的直接采用记录。`@trada/ui` 当前主要依赖 React、lucide-react 与本项目共享包。因此，本次比较必须区分外部规范、外部代码实现、Trada 对原则的转译，以及转译后的实际完成程度。

证据：`docs/ui/TRADA_DESIGN_SYSTEM_TARGET_ARCHITECTURE_AND_MIGRATION_CONTRACT.md` 第 1、4、6 节；`trada/design-system/package.json`；根 `package.json` 与 `package-lock.json`。

采用了 Carbon 的原则，不会自动获得 Carbon 的屏幕阅读器验证；采用了 Ant 的任务模式，也不会自动获得 Ant 的表单数据管理能力。

## 三套系统与 Trada 的能力比较

以下“优先”是针对 Trada 任务的研究判断，不是通用排行榜。

| 比较维度 | Ant Design | IBM Carbon | Arc UI | 当前 Trada | 本次判断 |
| --- | --- | --- | --- | --- | --- |
| 复杂业务表单 | 有 Form 数据域、依赖、动态数组、校验、错误定位等完整 API | 表单行为、布局、输入状态与可访问性规范细致；不应与表单数据引擎混为一谈 | 单控件状态和小型表单体验完整，整页 block 需接业务状态 | 有共享输入、选择、布局；共享层不是完整表单引擎 | 通用表单实现优先 Ant；行为规范参考 Carbon |
| 普通业务表格 | 排序、筛选、分页、固定列、展开、行选择和虚拟滚动有现成接口 | 对工具条、行、批量操作、尺寸、展开和可访问性划分清楚 | 免费排序表适合相对简单清单；Pro DataGrid 是另一类更复杂能力 | 共享 table 只统一列几何和空态，复杂实现分布在 App | 通用列表底座优先验证 Ant；任务规则参考 Carbon |
| 主题能力 | Seed/Map/Alias、组件 token、亮暗和紧凑算法、动态与嵌套主题 | 语义角色和分层模型，提供两套亮色与两套暗色主题 | 语义变量、亮暗模式及强调色，源码易改 | 四套品牌预设，主要改变品牌和侧栏派生角色 | 通用能力 Ant/Carbon 强于当前 Trada；Arc 亮暗能力也比当前范围更广 |
| 浮层与可访问性 | 组件能力丰富，但默认与配置需逐项检查 | 公布自动、键盘及人工读屏测试状态，证据透明 | Dialog 等基于 Radix，说明键盘、焦点和减少动态行为 | 自有 Modal、FloatingPopover、HelpTip，有真实 DOM 与浏览器样例 | 可访问性治理优先 Carbon；具体组件仍需实测 |
| 动效 | 高频业务反馈有现成基础，支持全局关闭 | 明确 productive/expressive 与距离、尺寸、时长关系 | 连续形变、共享高亮、宽高过渡和可打断反馈更鲜明 | CSS token 与共享包装齐备，连续布局变化表达较基础 | 局部动效完成度 Arc 有优势；高频业务节奏参考 Carbon/Ant |
| 组件使用说明 | API、示例、FAQ、主题和语义 DOM，资料较深 | 使用、样式、实现、可访问性和成熟度，结构完整 | 适用/不适用、API、键盘、性能与 AI 提示集中在单页 | 目录强在职责、导出、adapter 和证据登记，面向使用者的材料较分散 | Arc 胜在简洁连贯，Carbon 胜在状态与质量说明，Ant 胜在 API 深度 |
| AI 开发工具接入 | 官方 CLI/MCP、LLMs、design.md、版本/语义 DOM/token 查询 | 官方 MCP 可读取组件、token、图标、指导和代码 | 按意图搜索、单项 Markdown、registry、MCP 和 skills 集成紧凑 | 本地目录与规则，尚非同等产品化检索服务 | Arc 没有独占优势；Ant 的官方查询范围很完整 |
| 产品专用能力 | 通用控件，不定义 Trada 的会话和业务契约 | 同左 | 同左，示例不代替真实后端 | App 身份、会话门禁、业务证据、PDF/打印及跨 App 集成已具体实现 | 保留并验证产品适配；它们可承接另一套通用组件 |
| 源码与升级责任 | 包依赖及版本升级，需适配已发布 API | 同类包维护方式，另有明确贡献与成熟度流程 | 复制源码后由使用方维护；Pro 还有独立许可边界 | 自有源码的兼容与质量由 Trada 承担 | 按实际长期责任选择；不凭组件数量或所有权判优 |

表单和表格的功能事实来自 [Ant Form](https://ant.design/components/form-cn/)、[Ant Table](https://ant.design/components/table-cn/)、[Carbon Forms](https://www.carbondesignsystem.com/building-blocks/core/patterns/forms)、[Carbon Data table](https://www.carbondesignsystem.com/building-blocks/core/components/data-table/guidelines)。主题事实来自 [Ant 主题](https://ant.design/docs/react/customize-theme/)、[Carbon 颜色与主题](https://www.carbondesignsystem.com/building-blocks/foundations/color/overview)、[Arc 主题](https://uiarc.dev/docs/theming)。

## 对“已经统一的七部分”，分别怎么判断

| 当前部分 | 评价 | 可替换与可保留的边界 |
| --- | --- | --- |
| 壳层 | Trada 的 App 切换、会话和身份适配更具体；不能因此推断导航控件最好 | 产品控制器可保留，侧栏、菜单、布局组件可以比较后替换 |
| 主题 | 当前品牌控制清楚，但能力范围小于外部成熟系统 | 可以保留品牌设计，同时采用更完整的 token/亮暗主题实现 |
| 表单 | 当前通用组件层明显有补强空间，Ant 更完整 | 优先比较 Ant 的表单组织及统一错误反馈；后端规则和金额语义归 App |
| 浮层 | 当前已有嵌套、焦点与会话门禁适配，不能凭截图判胜负 | 用相同键盘、嵌套和快速重开场景比较；通用浮层并非必须自研 |
| 状态反馈 | 已有统一组件，但部分调用方仍负责拼接操作状态 | 按字段错误、保存中、失败重试和读屏反馈比较，Arc/Ant 的控件接线有优势 |
| 动效 | 当前较克制；Arc 的连续变化更细腻 | 克制程度和运动质量分开评价；不影响频繁操作时，Arc 的实现值得采用 |
| 业务摘要 | Trada 的真实风险、未知/过期、权限及用户偏好是产品能力 | 保留这些业务与呈现契约，摘要卡片和展开动效的实现可以更换 |

这里的“产品适配”不等于“永久保留当前 JSX/CSS”。同一个业务控制器可以向更好的 UI 组件传入状态；重新实现控件也不必改动后端流程。

## 目前已有的具体证据

### 共享按钮的加载状态能力较薄

`trada/design-system/src/controls.tsx` 的 Button 主要提供样式变体、图标、默认 type 和原生属性透传，公开接口没有统一 loading 或异步动作状态。调用方可以自行完成这些能力，不能据此说整个 Trada 没有加载反馈；但这会把相同交互分散到各页面。

Arc Button 的文档则明确列出 loading、aria-busy、阻止重复点击且保持焦点。Ant Button 有 loading 接口与示例。就通用按钮契约而言，外部两者更完整。这是支持补强或替换的实质依据。[Arc Button](https://uiarc.dev/components/button)、[Ant Button](https://ant.design/components/button/)

### 共享 Field 不是完整的字段错误契约

`trada/design-system/src/form.tsx` 的 Field 公开接口包含 label、value、onChange、required、highlight 等，但没有 error 或 description 参数，也没有由该组件统一把错误信息接到 aria-describedby。FieldFrame 虽有 error/hint 等槽位，常用 Field 并未直接暴露这些能力。

Arc Input 的公开接口包含 description/error，并说明了 aria-invalid、aria-describedby 和错误播报。Ant Form 进一步提供字段依赖、动态数组、校验状态和错误定位。因此可以认为 Arc 的单字段交互契约优于当前 Field，而复杂表单组织优先考虑 Ant。[Arc Input](https://uiarc.dev/components/input)、[Ant Form](https://ant.design/components/form-cn/)

### 四个品牌主题不能等同于完整主题引擎

Trada 的四个值是 turquoise、indigo、terracotta、graphite。规范和实现明确主要改变品牌及侧栏派生角色，表面和状态语义保持原有含义。它们不是四套亮暗系统主题。

Ant 可组合暗色和紧凑算法、覆盖组件 token；Carbon 的主题有明确定义的表面分层；Arc 也有亮暗模式。若需求包含暗色、深层表面和组件级调整，外部方案更完整。当前没有这些需求时，Trada 的受控预设有简洁性，但不能将简洁性直接称为能力更强。

### Trada 也有做得更明确的地方

HelpTip 在源码中已显式处理 hover、focus 和 click。Ant 官方说明 Tooltip/Popover 默认 hover，需配置 focus 触发才能覆盖键盘路径。因此，这个具体交互上，Trada 当前默认比 Ant 的未配置默认更符合项目要求；引入 Ant 后也需要保持该要求。[Ant Popover 键盘说明](https://ant.design/components/popover/)

同样，Carbon 清晰公布可访问性测试状态，并不意味着它的每个组件每个状态均已完成人工验证。Ant 默认主题的官方设计说明还提示部分品牌色组合需要进一步调整以满足小字对比度目标。品牌名与规范完备性都不能代替最终配置的验收。[Carbon 测试状态](https://www.carbondesignsystem.com/building-blocks/core/components/overview/accessibility-status)、[Ant 设计语言](https://ant.design/design.md)

## Arc 使用说明与另外两套体系的冲突

### 通用原则大体一致，写法各有优势

三者都强调语义 token、状态清楚、键盘可操作、任务上下文和有目的的动效。Arc 的“什么时候不用”很适合快速选组件，Carbon 的使用/行为/可访问性与测试状态有利于质量判断，Ant 的接口、示例、FAQ 和版本信息有利于实现。

可合并的是这些信息结构。没有必要因为增加一种说明格式就切换整个设计系统。

### 供应商优先规则会直接冲突

Arc 的 INSTRUCTIONS 写明优先使用已有 Arc 组件，并指定其 token、字体、字重、动效和接入路径。原样安装为 Trada 常驻规则，会与当前“从 @trada/ui 统一取组件”的规则竞争，也会使 Ant/Carbon 的候选失去比较机会。

应在完成选型后明确唯一组件来源，再编写项目自己的使用说明。厂商文档可以是资料，不能同时成为三份互相竞争的最高规则。[Arc agent 规则](https://uiarc.dev/r/skills/arc/INSTRUCTIONS.md)

### 默认视觉语言不同，但可以配置

Arc 偏大圆角、轻字重和连续形变；Ant 默认更接近常见中文后台；Carbon 的生产力界面强调网格、边界和信息层级。Trada 当前采用暖色表面与紧凑密度。

这属于默认视觉方向的差别，不直接说明谁的组件质量较差。Ant 与 Arc 都支持修改样式变量；不能因为 Arc 默认圆角较大就将其淘汰，也不需要因为选 Ant 就放弃 Trada 的品牌。

### 操作与数据行为需要作单一决定

Arc 普通排序表会在窄屏改成堆叠记录，Trada 当前要求保留表格结构。Ant 表格也提供响应式列配置，真正采用哪些行为仍由任务决定。Arc 免费排序表没有行虚拟化，其 Pro DataGrid 则有；不能以免费表格的限制否定所有 Arc 数据组件，也不能把 Pro 的文档承诺当成本次实测结果。

表单校验时机也并非不可调和：Carbon 指导倾向失焦校验，Ant 默认可配置触发，Arc 指南也讨论失焦与提交时校验。需要确定的是 Trada 的中文输入、错误恢复和保存规则，而不是同时照搬不同默认值。

### 浮层、焦点和主题不能各自运行

Arc 的 data-theme light/dark 与 Trada 当前同名属性中的品牌 ID 含义不同，混用会产生实现冲突。浮层 portal、层级、Escape、焦点归还也需要一个一致契约。问题可以通过统一底座或明确适配解决；它说明采用方式要设计，不说明现有实现天然更优秀。

## 对 AI 友好能力的重新评价

上一轮把 Arc 的机器文档与 MCP 作为主要优势，需要补充比较：Ant 官方目前有 MCP、CLI、LLMs 和 design.md。MCP 文档列出组件枚举、属性、完整文档、示例、token、设计语言、语义 DOM 和变更记录查询；还可指定目标版本。Carbon 官方 MCP 提供组件、token、图标、指导和代码读取。

Arc 的优势在于每项资料集中、适用/不适用说明清楚、源码安装路径统一。Ant 的查询范围和版本上下文很完整，Carbon 连接的是其自身较完整的规范资料。因此，不能据 AI 开发工具接入这一点判定 Arc 全面领先。[Ant MCP](https://ant.design/docs/react/mcp/)、[Ant CLI](https://ant.design/docs/react/cli/)、[Carbon MCP](https://www.carbondesignsystem.com/getting-started/carbon-mcp/overview)、[Arc AI](https://uiarc.dev/docs/ai)

本次核对了官方说明，没有安装或实际调用三家的 MCP，也未验证每个工具的线上返回质量。Carbon 文档中部分模式与迁移能力仍列为后续计划，不能计入已完成能力。

## 建议的选型顺序

先明确“选什么层”。产品身份、权限、审计、会话和业务规则继续由 Trada 拥有；通用组件底座可以换。Carbon 的规范组织方式可以保留，即使底层使用 Ant；Arc 的某种证据联动方式也可以用选定底座实现，不要求同时安装三套基础控件。

当前候选顺序如下：

1. **Ant Design 作为通用组件底座的首选验证候选**，尤其是复杂表单、普通业务表格、按钮状态和主题。不是已经决定安装，而是研究比较后的优先级。
2. **Carbon 作为交互规范、可访问性与成熟度治理的主要参照**，必要时在某个通用组件明显占优时纳入实现候选。
3. **Arc 作为具体交互与局部组件的竞争候选**，尤其是原位状态、连续过渡、文档字段与证据关联；它若在同任务对照中胜出，也可以替换当前对应实现。
4. **Trada 现有实现逐项保留或替换**。保留需要证明任务完成度、兼容或独特价值；替换则需证明收益与行为等价，不能仅凭“用了很久”或“做过统一化”决定。

## 尚需验证，才能正式决定的三项任务

| 对照任务 | 让各方案完成同一件事 | 判定依据 |
| --- | --- | --- |
| 业务清单 | 同一组含长中文、日期、金额、空值和状态的数据，完成筛选、排序、翻页和返回定位 | 查找是否准确；作用范围是否清楚；密度是否可读；键盘和窄屏能否完成 |
| 复杂表单 | 同样的字段联动、动态明细、字段错误、服务端失败、未保存离开和重试 | 错误能否定位修正；是否丢草稿或重复保存；行为是否清楚；通用实现是否减少重复代码 |
| 文档复核 | 同一份安全样例、相同提取字段与证据，完成定位、修正和确认 | 复核操作、上下文、无证据及失败状态是否更清楚；原文和业务值是否保持一致 |

同一视觉品牌、相同数据、相同后端契约下比较，先排除功能和可达性失败，再看操作步骤、耗时、可读性与主观偏好。用默认营销演示对比密集业务页面是不公平的。迁移成本和升级责任放在这些结果之后评估，但仍是最终采用决策的一部分。

本轮未运行这些对照，不宣称已有用户任务测试结果，也不把后续验证当成本次研究中的阻塞。当前已经可以确定：全盘认定 Trada 最好依据不足；把 Arc 整体排在 Ant/Carbon 之上也依据不足。通用组件优先验证 Ant，体系规范以 Carbon 为主要参照，Arc 在具体交互上参与竞争，是更有依据的下一步。

## 证据与交付范围

本次保存了 Ant/Carbon 的 17 份有效官方资料，并复用上一轮的 Arc 官方归档。Carbon 颜色文档的一个旧地址返回 404，已根据当前官网找到 overview 并补齐；最初沙箱网络失败与后续直接抓取结果分别留在 evidence 目录。

静态源码检查覆盖 Trada 的依赖、目标架构契约、UI 规范、Button、Field、FieldFrame、table、theme、Modal、HelpTip、motion 和组件目录。当前目录的 existing-unverified 表示不能仅凭源码采用声明稳定；它不意味着项目没有测试或所有组件都未验收。

未修改产品源码、依赖、项目规则或业务数据，未安装 MCP，未启动服务或浏览器，未提交、推送或部署。本报告及来源保存在原隔离研究工作区。


## 美观与交互的后续补充

基于已阅读的实现、官方样例和当前 Trada 源码，Arc 在连续形变、局部反馈和视觉精细度上是更有价值的目标；Ant 在复杂后台任务能力上更完整；Carbon 的结构、状态和可访问性治理更系统。Trada 的品牌和业务适配已经具体，但不能据此推断当前视觉和交互优于三家。这里的美观判断具有主观性，也尚无四方同条件用户测试证明。

当前建议为：**以 Arc 的视觉与微交互完成度作为主要目标，以 Ant、Carbon 的复杂任务组织方式检验实际可用性。** 这不要求采用 Arc 默认大圆角、弱化表格或堆叠装饰动效；品牌、密度、行为和底层实现分别比较后统一。

后续执行以[融合计划](../../plans/2026-10-25-design-system-synthesis.md)为提案入口。本文仍是研究时点的证据与判断，不是组件选型已获确认的记录。
