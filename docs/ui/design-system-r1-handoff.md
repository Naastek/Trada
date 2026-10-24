# Trada 设计系统 R1 开发交接（本地实施与验收完成）

- 交接对象：下一位执行 agent（Codex / Claude / DSH 均可）
- 生成时间：2026-10-23（Asia/Shanghai）
- 评估修订时间：2026-10-23（Asia/Shanghai）
- 当前状态：P0–P6 本地实施与验收完成，限 R1 七项范围。完整门禁和浏览器矩阵通过；证据、条件跳过及未覆盖边界见 [执行报告](design-system-r1-execution-report.md) 与 [最终收据](design-system-evidence/design-system-r1-final-gates-receipt.json)。尚未提交、push、合并或部署。
- 适用基座：`main` = `4c61a25442e1bf84bef9ed99c2fd5a2fd76243b0`（A+B 已快进）
- 集成分支：`codex/design-system-r1-20261023`（从 `4c61a254` 开始，当前工作分支）
- 用户已确认：① A+B 快进 main；② 主题采用方案 B（受控预设主题 + 账号偏好）
- 用户后续已授权按本文实现并验证至完成；提交、合并、push 和生产部署仍未授权。

> 目标：把本轮 7 项呈现与交互问题收口为**规范条款 + 共享组件 + App 修复 + 机器门禁 + 验证证据**。最终结论限定为“R1 七项问题闭环”，不代表 M1–M5 或整个设计系统完成。本次评估基于本地源码和仓库配置，未核验线上状态。

**授权边界**：当前授权覆盖本 R1 的实现（含共享组件）和验证。提交标题、合并与生产回滚命令仍是后续计划；未取得对应授权时不执行。以下初始状态保留为 2026-10-23 开工基线，当前实现状态以账本和最终证据收据为准。

---

## 0. 怎么用这份文件

### 0.1 开工提示词（直接复制给执行 agent）

```text
读取 /Users/junyu/DevProjects/Trada/docs/ui/design-system-r1-handoff.md，在用户已明确授权的阶段内按 P0→P6 顺序执行。
规则：
1) 先做「0.2 开始前检查」；基线或文件归属变化时先核对受影响范围，保护其他任务的工作。
2) 每批同步维护目录证据、运行该批门禁；失败则保留证据并修复根因，通过后才进入依赖该批的下一批。
3) 遵守仓库 AGENTS.md；不 push、不部署、不建 PR、不删除分支/工作树。
4) 按本文修订契约落地；仅在未决问题会改变业务规则、范围或授权时提问，继续不受影响的工作。
5) 全部完成后按 P6 出证据收据与合并建议；未取得对应授权时保持未提交或未合并状态，不代执行后续阶段。
```

用户明确要求逐批停下时，在每批完成后汇报已授权动作及门禁结果；否则在既有授权范围内继续。

### 0.2 开始前检查（逐条执行）

```sh
cd /Users/junyu/DevProjects/Trada
git rev-parse HEAD main codex/design-system-r1-20261023
git status --short --branch
git diff --stat main...codex/design-system-r1-20261023
git worktree list                                   # A+B 工作树保留，不要动
```

开工时核查三处提交均为 `4c61a25442e1bf84bef9ed99c2fd5a2fd76243b0`，当时仅本文件未跟踪。后续执行须重新核对；若已有 R1 提交则接续现有候选，不重做、不重置。main 推进时先审查净差异和归属，更新验证基线。仅在有真实并发文件冲突且不能协调时，按 AGENTS.md 登记负责人、冲突、集成目标与清理条件后使用额外 worktree。

取得实现授权并确认主工作区可安全复用后，进入现有分支：

```sh
cd /Users/junyu/DevProjects/Trada
git switch codex/design-system-r1-20261023
```

开始浏览器或临时数据库验收前，读取当前 agent 指令目录中的 browser/local-test-resources 规则；本机位置为 `/Users/junyu/.codex/instructions/browser.md`、`/Users/junyu/.codex/instructions/local-test-resources.md`，不在仓库根目录。运行大范围验证前检查已有验证进程和机器负载。只使用任务专属 development/test 数据，不连接生产或预发。

### 0.3 完成定义（DoD）

全部满足才算完成：

1. 7 个验收口径（第 2 节）逐条通过，且有证据。
2. 规范文档与 `catalog.json` 已更新；新增规则都有测试或视觉证据对应。
3. 共享组件与全部 runtime-enabled App 的适用修复完成；主题视觉由共享层拥有，状态标记使用共享控件。PassAuth 专有壳层保留已有精确例外，不要求本轮迁入 AppShell；不得新增未登记壳层。
4. 第 5 节命令矩阵全部通过（既有 skip 除外，不得新增 skip）。
5. 浏览器验收覆盖管理员/普通账号、桌面/窄屏、键盘、401、未保存守卫。
6. 证据绑定实际候选输入，提交/合并状态如实记录。获提交授权后整理提交与干净分支；获合并授权后才集成。未提交、未合并不写成已完成该动作。

第 5 节验证完成才能称“R1 已验收”。仅完成文档、机器目录或部分样板时，明确标记阶段完成；不把已有 A+B 证据复用为 R1 行为证明，也不批量将 70 条页面记录改成 `verified`。

---

## 1. 已锁定的基线与决策（不要再问）

### 1.1 基线

| 项 | 值 |
|---|---|
| `main` | 本次核查为 `4c61a254`（A+B 已 ff）；本地 `origin/main` 引用为 `49981a70`，ahead 9；本次未 fetch 核查远端 |
| A+B 工作树 | `/Users/junyu/.codex/worktrees/design-system-a-b-20261022`，分支保留，本轮不要操作 |
| `codex/design-system-m1-batch1` | 已是 main 祖先，历史任务，不要改 |
| 运行环境 | Node >= 22.16、npm；macOS arm64；无真实 OAuth/RBAC/生产数据 |
| 现行规范 | `trada/docs/ui/trada-ui-design-system.md`（114KB） |
| 目标契约 | `docs/ui/TRADA_DESIGN_SYSTEM_TARGET_ARCHITECTURE_AND_MIGRATION_CONTRACT.md` |
| 实施账本 | `docs/ui/DESIGN_SYSTEM_IMPLEMENTATION_LEDGER.md` |
| 机器目录 | `trada/design-system/catalog.json`：v1，34 个公开入口、10 App / 70 页面；新原型字段均未实现，70 行 `runtimeEvidence` 均为 `unverified` |

本次只读评估在 Node `22.23.3` 下运行文档入口、设计系统文档、App 基线目录、架构目录四组测试：29 通过、0 失败、0 跳过。`verify:affected --dry-run` 仅识别本交接文件为文档变化。这是修订前基线检查，不是 R1 全量验证或浏览器验收。

### 1.2 决策记录（用户已确认，执行时不得反转）

- **D1** A+B `4c61a254` 已快进 main（不 push）。
- **D2** 主题采用**方案 B**：受控预设主题（4 套品牌色预设），入口在左下角用户菜单，保存到账号偏好；不开放自由选色；表面/文字/状态语义色不随主题变化。
- **D3** 身份区内容 = 显示名 + 有效角色（可含用户名、可含“备注”）；**禁止**运行模式、数据范围、权限细节、会话生命周期。
- **D4** UI 主语言中文；产品名用英文品牌名（Buttercheck 等）；中文名只作副标题/说明/文档；菜单分组标题用中文。
- **D5** 同一层级清单页必须表格同构（列语义白名单），差异必须登记。
- **D6** 用户菜单不重复身份，只放动作；主题入口放用户菜单。
- **D7** PassAuth 访问管理 = 账号列表 → 账号详情（基本信息 / App 开通 / 业务权限）三段式。
- **D8** 本轮范围为设计系统、共享组件和 App 呈现/IA，以及实现 D2 所需的 PassAuth 本人主题偏好列/API/迁移。保留权限判定、业务规则、金额/数量计算、业务数据与各 App 权限归属；不做 M2–M5 全量迁移。

### 1.3 本轮明确不做

- 不重写 `@trada/ui` 公开 API；只做增量（新导出、可选 props、内部实现）。
- 不引入 Storybook / CSS-in-JS / 新样式框架 / 新依赖。
- 不迁移 Stoka `DataTable`、不合并 Stoka 与 Folio 表格系统、不改 PassAuth 权限代理边界。
- 不碰生产数据、不跑生产部署、不改 Nginx；主题通过现有代理及 assets 路径接入，见 3.6。仓库配置判断不能代替后续独立线上核验。
- 不删除历史审计文档 `docs/ui/ui-package-boundary-audit.md`（它记录的是旧三主题已退役的历史）。

---

## 2. 七个问题的验收口径

| # | 期望结果（验收会按这个查） | 验证方式 |
|---|---|---|
| 1 | 「切换软件」菜单：分组标题为中文（效率工具/流程办理/业务管理/基础服务）；产品名一律英文品牌名；Buttercheck 在账号表头、我的账号「平台开通状态」、权限矩阵中均为 `Buttercheck`；`为了黄油！` 只出现在副标题/说明/Buttercheck 自身页面 | UI 断言 + `node --test` 命名门禁 + 浏览器抽查 |
| 2 | Folio 左下角只显示 `junyu` + `管理员`（或 `普通用户`）；不出现“主档只读/可维护/只读”；Buttercheck 不出现“退出后清除”；所有 App 身份区结构一致 | 共享组件测试 + 各 App 快照/文案扫描 + 浏览器 |
| 3 | PassAuth 所有勾选视觉一致：同一共享控件、同一 token、同一尺寸；无字符 `✓`；`--accent` 别名移除；管理员禁用态可辨且不过度灰 | 代码扫描 + 组件测试 + 视觉检查 |
| 4 | 三个任务阶段：选择账号 → 在同一详情配置开通/业务权限 → 核对保存结果；新开通初始化及账号类型切换按 3.7 分阶段保存。分别记录点击次数与任务阶段，不承诺“三次点击”；普通账号无管理入口，URL 与草稿守卫成立 | Folio 开通、Stoka 角色两条任务 + 保存失败/部分成功 + URL 恢复测试 |
| 5 | 70 条既有页面均声明 `archetype/surface/columns`；真实清单按业务分组审查同构，非清单明确不适用；表格语义与源代码相符，例外有依据 | catalog 正反向门禁 + 4 个 App 清单样板验收 + 其余真实清单声明核查 |
| 6 | 4 套主题即时预览、服务器确认后持久化；换 App/重登/换设备恢复；按 3.6 定义验证首屏、换账号隔离、并发失败和实际计算色值；外部脚本路径可达且 CSP 合规 | API/迁移/竞态/组件/构建产物测试 + 10 App 浏览器矩阵 |
| 7 | 展开用户菜单不再重复用户名/角色；菜单只含动作；身份只在触发按钮出现一次 | 共享组件测试 + 各 App 浏览器 |

---

## 3. 契约（先写进规范，再写代码）

以下为本次补齐后的实施契约。P0 将其整合进现行规范与目标契约，明确“R1 目标，待实现”和现行行为的过渡关系；完成对应批次后再更新实现状态，避免把计划写成当前事实。

### 3.1 产品名与语言契约

- 产品名（切换到某 App、权限矩阵产品列、账号表头、模块网格）**只允许**英文品牌名：`PassAuth / FormDesk / Stoka / Seal / Expenses / Richer / Calculator / Folio / Buttercheck / Label`。
- 中文名（`为了黄油！ / 资料中心 / 制单 …`）只允许出现在：App 内品牌副标题、切换菜单第二行短动作、说明文案、文档标题。
- UI 主语言中文；切换菜单分组标题只显示中文，不再渲染 `englishLabel`。
- `app-manifest.json` 的 `label` 是**产品名/技术名**，必须是 ASCII；UI 不得把本地硬编码中文当产品名。
- 覆盖共享切换菜单、PassAuth 账号表/开通网格/业务权限标题，以及独立软件选择页 `frontend/apps/platform/static/index.html`。Folio、Richer 的模块标题同样使用品牌名；说明文字保留其业务含义。
- 门禁：manifest 运行 App 的 `label` 与允许品牌表逐项一致、唯一且为 ASCII；`appSwitch` 分组标题取中文 `label`；静态选择页与共享分类同源核对。只扫描产品名位置，不误删中文副标题或说明；保留静态页已有 CSP 哈希保护脚本的字节内容。

### 3.2 身份区契约

```ts
export interface SidebarUserIdentity {
  displayName: string      // 主行
  role: string             // 有效角色中文名（管理员/普通用户/业务角色）
  username?: string        // 可选，PassAuth 需要
  note?: string            // 可选，只允许“备注”辅助说明
}
```

- 渲染规则：`<strong>{displayName}</strong>`；第二行 `[username + ' · '] + role [+ ' · 备注：' + note]`。
- 禁止出现：`主档只读/可维护/只读/退出后清除/预览/模拟/数据范围/权限 key/角色键` 等运行态信息。
- `note` 与角色重复时不显示（沿用 `displayRemark()`）。
- 弹层内不再渲染身份（见 3.5）。
- 兼容 API：保留 `identity: ReactNode` 旧调用签名，增量提供结构化 `userIdentity: SidebarUserIdentity`（两者互斥）。共享组件统一渲染新结构，旧调用也去掉弹层重复身份；P2 将 10 个 App 全部迁移到新 prop。旧 prop 标记 deprecated，但本轮不删除；登记剩余调用数与退出条件。
- 门禁：共享组件测试同时覆盖旧/新签名及只出现一次的身份；禁止词扫描限定身份 prop/身份 DOM。Folio 页面的只读状态、Buttercheck 移动菜单的退出清除说明仍可保留，不能全文件禁词。

### 3.3 勾选与状态色契约

- 勾选/完成态只允许用共享 `Checkbox`（只读场景 `readOnly`）或共享状态组件；**禁止**用文本字符 `✓/✔/✗` 手写状态标记。
- 只允许语义 token：`--color-brand*`、`--color-success*`、`--color-warning*`、`--color-danger*`；**禁止** App 自定义 `--accent` 等别名或原始色值。
- 禁用态由共享控件 `:disabled` 统一处理，不允许 App 另写颜色。
- 门禁：PassAuth CSS/TSX 扫描 `--accent`、`.module-check`、字符勾；token 合同测试。

### 3.4 页面原型与表格同构契约

`catalog.json` 在 P3 升到 `schemaVersion: 2`；完整保留现有 owner、URL proof、哈希证据、状态和 unknowns，70 条既有页面全部增加以下字段。示例仅说明字段形状，不能直接套用于所有页面：

```json
{
  "archetype": "list",
  "surface": "table",
  "columns": ["identity", "status", "updatedAt", "actions"],
  "listGroup": "account-directory"
}
```

- `archetype` 枚举为 `list/detail/form/workspace/canvas`；`surface` 枚举为 `table/cards/form/canvas`。按真实主要任务分类；组合工作区另列实际清单入口，不为满足计数虚构 URL 或把编辑器改称清单。
- `archetype=list` 默认 `surface=table`；保留卡片等现状须有可核查例外，记录页面 ID、现状、理由、owner、退出条件和源码证据。单写 unknowns 不构成豁免。非清单页面也填写字段；没有表格列时 `columns=[]`，`listGroup=null`。
- `appBaselines[].listApplicability` 声明 `present/none` 与依据。Calculator、Buttercheck、Label 当前以工作区/编辑器登记，须检查内部实际清单再判定，允许无清单；不要求每个 App 至少一个 list 页，不新增业务页面来满足门禁。
- 列语义初始白名单：`identity, code, type, status, updatedAt, businessDate, actions, amount, quantity, unit, owner, location, note, tags`。金额与数量分开，业务日期与更新时间分开。新增语义必须由真实列支持并同步 schema/正反向测试，不用 `amount` 代替数量或无界字符串兜底。
- 每个真实表格在 `columnBindings` 中逐列绑定实际 column key、显示含义、语义枚举与源码证据；允许多个列归入 identity/date 等同类角色，但不得漏列。`columns` 是这些绑定的去重语义集合；非表格 `columnBindings=[]`。现有表格内嵌于 workspace 时也登记其绑定，不伪造整页 list。
- 同构比较在有相同任务的 `listGroup` 内进行：例如账号目录、主档目录、业务台账分别审查。统一存在的身份/状态/日期/动作列的含义和呈现，不为整齐制造业务中不存在的状态或更新时间；业务差异逐项登记并验证。
- P3 全量完成声明及源码核对，UI 调整限定 Folio/Stoka/Richer/PassAuth 的明确清单样板；其余真实清单若尚不符目标，登记精确待迁移范围并保留未验证状态。样板结果不等于全部清单 UI 已迁移。
- 门禁拒绝缺字段、非法枚举、虚构清单、漏列、语义与源码不符、无依据例外及哈希过期；负向 fixture 覆盖这些失败。非清单 `none` 必须有依据，不能变成绕过真实清单的开关。

### 3.5 用户菜单契约

- 触发按钮是身份唯一出现处。
- 弹层内容顺序：主题区（4 个预设，带选中态）→ 业务/系统动作（飞书设置等）→ 通用动作（退出登录）。
- 弹层不得出现身份 heading、角色摘要、模式说明。
- 主题区用 `role="menuitemradio"` + `aria-checked`；共享浮层的焦点查询与方向键导航覆盖该角色。菜单无 ThemeProvider 的旧调用保持可用、不显示主题区；P5 为全部 App 注入后再启用。
- 明确选择后关闭菜单并把焦点还给触发按钮；Tab/方向键/Enter/Space/Escape 与只读、保存中状态均测试。移动端在现有移动用户动作区增加同一共享主题选择器，不依赖仅桌面存在的左下角入口。
- 门禁：共享组件测试断言 identity 文本只出现一次；菜单项 role 合法。

### 3.6 主题 B 契约（受控预设 + 账号偏好）

**预设**（只覆盖品牌角色；表面/文字/状态色不变）：

| id | 名称 | brand | brand-strong | brand-soft | brand-contrast |
|---|---|---|---|---|---|
| `turquoise`（默认） | 松石绿 | `#1c4a3f` | `#15241f` | `#e6efe9` | `#f7f7ef` |
| `indigo` | 靛蓝 | `#2b4b6f` | `#1a2f47` | `#e4ebf4` | `#f7f7ef` |
| `terracotta` | 赭石 | `#8a4a2f` | `#5b2e1c` | `#f3e5db` | `#fff7ee` |
| `graphite` | 石墨 | `#3b423d` | `#262b27` | `#e8ece8` | `#f7f7ef` |

上述为计划色值，不是最终样式验收证据。P5 用可重算测试验证真实前景/背景组合：普通文本至少 4.5:1，适用的大字、控件边界和焦点指示至少 3:1；覆盖默认、hover、selected、focus、disabled/readOnly 的实际组合，注明不适用项。侧栏背景及活动标记可以由品牌色派生，表面、正文和成功/警告/错误语义保持不变。

#### 3.6.1 本人偏好 API 与数据库

- 新列：`shared_accounts.theme_preference text not null default 'turquoise'` 和 `theme_revision integer not null default 0`；`migrate.ts` 用幂等 `ensureColumn`，`schema.ts` 的 CREATE TABLE 同步。升级旧库只补缺列/默认值；重跑保留用户选择和版本，禁止把已有值重置为默认。
- 后端路由使用 **`GET/PUT /api/auth/preferences/theme`**；浏览器规范路径为 **`${TRADA_API_BASE_PATHS.passauth}/auth/preferences/theme`**。这复用当前 Nginx `/trada/passauth/api/auth/` 代理，不新增根 `/api/*` 对外入口，也不改 Nginx。
- GET/PUT 必须携带 `X-Trada-Expected-Account`，值来自当前工作区的可信 `authUserId`；服务端只将其作为会话身份前置条件，不据此选择账号。缺失/格式非法为 400；与当前 cookie 账号不符为 401 `SESSION_IDENTITY_CHANGED`，不返回新账号信息或写入偏好，前端进入硬门禁。
- GET 和成功 PUT 返回 `{ theme, revision }`；PUT 仅接受 `{ theme }` 的四值枚举，并要求 `X-Trada-Theme-Revision` 携带最近成功读取/保存的非负安全整数版本。非法值/对象形状返回 400。数据库以当前版本为条件原子更新并递增版本；陈旧写入返回 409 `THEME_REVISION_CONFLICT` 且不修改数据。只读写会话所属账号，拒绝客户端指定 accountId；普通账号可改本人偏好，不需平台管理员权限，不能改其他账号。
- 沿用既有认证、账号状态、强制改密、会话及 mutation origin 校验；主题路由不创建 profile，响应 `Cache-Control: no-store`。现有全局认证 middleware 会刷新有效会话，主题请求沿用该行为，不虚称 GET 已有“不续活”例外；控制器不新增后台轮询或主题 keepalive，保留各 App 的空闲硬门禁。认证失败不能被“主题加载降级”吞掉。
- repository 使用显式字段映射；新增列不得经 `SELECT *` 意外扩散到管理列表、业务 DTO 或敏感响应。该 UI 偏好归 PassAuth；不把权限、业务数据或凭据上移。同步 auth 边界文档及 AGENTS 中允许的 UI 偏好范围。
- 回归包括旧库升级、新库默认、反复迁移保持用户偏好、两个账号隔离、非法输入、401/账号不可用/改密门禁、Origin 拒绝及无越权写入。测试数据库必须为任务私有 fixture。

#### 3.6.2 共享 UI 与产品接入职责

- 新增 `@trada/ui/theme`，提供预设 ID/展示元数据、受控 `ThemeProvider`、`useTheme` 与共享选择器；仅拥有渲染、ARIA、token 应用和交互。通过 props/callback 接收当前值、保存状态及变更请求，**不在 `@trada/ui` 发网络请求或导入账号 API**。
- 产品控制器建议放新增 `frontend/integrations/themePreference/`：负责本人 API、账号作用域缓存、异步顺序、失败反馈和 App 会话事件。由各 App 认证 composition root 提供可信 `authUserId` 及对应 sessionGuard/Toast 接口；不要从显示名、缓存或 URL 推断身份，也不要给 AppShell 增加认证职责。
- `useTheme` 无提供者时返回默认只读值并保持旧菜单可用；P5 在 10 个 App 已认证工作区接入 ThemeProvider，保留各自 Feishu/Toast/Preview/会话边界。只读模拟（含 FormDesk 的本地 `previewUser` 入口）统一使用默认主题，不执行本人主题 GET/PUT、不读写账号主题缓存；预览结束后重新按真实登录账号初始化。`auth/me` 在模拟态可返回目标账号，不能把 preview target ID 当作真实 cookie 操作者的缓存键。
- 新入口、导出成员、内部模块及真实 adapters 同批登记 `catalog.json` 和包 README；保留 `ui.no-network` 等门禁，不通过新增 debt/allowlist 放行 API。至少以 PassAuth 与一个独立 App 证明共享不变量及删除任一 adapter 后的独立性。

#### 3.6.3 缓存、首屏、换账号与请求顺序

- 服务端是真相；浏览器只缓存非敏感主题 ID 与版本，键按认证后的稳定 `authUserId` 隔离（例如 `trada.theme.v1:<authUserId>`）。不保存令牌、业务权限或任意 JSON。忽略旧全局 `trada.theme`，不将其迁移到任意账号；缓存损坏/存储被禁用时可回退。
- 身份未知时使用默认主题的登录/共享启动状态，不应用“最后登录用户”的缓存。本地兼容模式已由 App 自身认证但没有 PassAuth ID 时只读使用默认主题，且不访问账号缓存或主题 API；未知身份仍由 App 认证壳阻断。确认 PassAuth 身份后先读取本人偏好，再首次展示已认证工作区；等待读取期间使用共享启动状态，并采用现有有界超时。普通网络失败可用该账号缓存或默认值继续并提示重试；401/会话撤销先触发硬门禁。
- **首屏无闪烁的验收口径**：认证工作区首次可见帧不得出现其他账号主题；读取成功时直接使用本人的服务端主题。登录/启动态使用默认色不算工作区主题闪烁；失败降级及其后主动重试产生的变化单独记录，不宣称所有离线/新设备场景都能提前知道服务端偏好。
- 同一控制器串行发送 PUT，可合并尚未发送的中间选择；界面可乐观预览最新选择。只有匹配当前身份 epoch、请求序号的成功结果才能更新已确认基线；旧 GET/旧失败不能覆盖新选择。明确拒绝时回退到该账号最后已确认值，保留错误和重试入口。连接中断、5xx 或坏成功响应属于提交结果未知：停止排队及新写入，保留当前预览并标明结果待核对；重试先 GET，不重发未知写入。GET 使用有界超时，PUT 不由前端主动超时取消。客户端不承诺证明断连请求最终提交时间。
- 同账号跨标签/App 通知只作刷新信号，不把 storage 消息当服务端确认；聚焦/进入 App 时回读。409 停止排队并回读实际值；未知写入后重试 GET 得到的版本能防止迟到旧请求覆盖后续成功选择。独立设备并发按服务端版本冲突处理，不引入分布式“最后点击”排序承诺。
- 登出成功、401、账号切换和跨标签撤销时使旧读取/回调失效，清理当前内存主题并重置默认；不在未知身份时复用缓存。可以取消读取，不能把取消已经发出的 PUT 当作业务回滚；新账号不得接收旧账号响应。测试慢 GET→切换、连续选择、失败/重试、卸载、A→B 换账号和重登。

#### 3.6.4 启动资源、部署路径与样式收敛

- 使用一份共享启动逻辑，由构建工具为 10 个前端生成内容哈希文件 `assets/theme-boot.<hash>.js`，以经典外部脚本在 `<head>` 样式和应用渲染前同步引用。建议在新增 `trada/tooling/config-presets/theme-boot.ts` 中封装构建/开发服务接入；只改前端构建接入，不修改发布脚本或 Nginx。
- 通过 manifest 的 publicBasePath 生成生产 URL，兼容现有 `base: './'` 和深链接；开发服务器提供对应 URL。产物走现有 `/trada/<app>/assets/`，禁止输出 App 根路径的 `theme-boot.js`，该路径会命中 HTML 回退。脚本只初始化默认主题/启动状态，不在身份未知时读取账号缓存，也不内联 fetch。
- 启动脚本不可包含内联脚本、eval 或新 CSP 白名单。测试生成产物字节一致、HTML 引用先后顺序、内容哈希更新、MIME、深链接和路由匹配；使用与仓库配置一致的本地静态验收 fixture 证明取到 JS 而非 HTML，Vite 成功不能代替该检查。生产可达性仍属于日后获授权发布的独立线上验证。
- 四套主题仅在共享 `tokens.css` 中定义。逐 App 清理共享 CSS 之后的品牌/侧栏重复定义，包含 PassAuth `styles.css`、FormDesk `App.css`、Stoka 样式闭包及其余 App/静态页；允许真正的业务布局 token，不新增高优先级覆盖来掩盖旧定义。
- 盘点品牌使用的原始色值、别名及侧栏派生色，统一到共享语义角色；验证切换后真实 computed style 和图表重绘。静态软件选择页属于身份尚未确认入口，保留默认主题，仍参与命名、默认 token 和 CSP 回归，不额外宣称已恢复账号主题。
- 将所有现存“退役主题/禁止主题”的断言逐项分类：P0 记录待替换位置，P5 同批替换为“只允许共享受控预设/账号隔离/产品接入层网络”。保留防 App 本地主题覆盖和历史审计，禁止靠删除测试或宽泛放行通过。

### 3.7 PassAuth 访问管理任务模式

- 侧栏：`我的账号` / `用户与权限`（`权限调试` 保持 admin-only，放最后或“系统”分组）。
- `用户与权限` 页：账号列表（搜索/状态/类型/新增）→ 选中账号 → 详情（`基本信息` / `App 开通` / `业务权限`）→ 保存/放弃。
- 账号列表列语义：`显示名 / 用户名 / 状态 / 账号类型 / 更新时间 / 操作`；删除 10 个模块勾选列。
- `App 开通`：按类别分组，每行品牌名 + 共享勾选；只列 manifest 中可授权 App，PassAuth 本身不构造 grant。平台管理员显示“始终开通全部”只读说明，禁用批量操作。普通目标账号的全选/清空只改本地草稿，点击保存才提交；清空仍需撤权确认。
- `业务权限`：沿用 `BusinessPermissionPanel`，只对已确认开通且已读到有效 profile 的 FormDesk/Stoka/Seal/Richer开放角色编辑。Folio/Expenses/Calculator/Buttercheck/Label 只展示派生角色和进入状态，不新增独立角色存储。
- URL：`view=permissions&account=<id>&section=profile|modules|business`；刷新/前进后退恢复；关闭详情清除 `account`。
- 未保存守卫覆盖切换账号/详情 Tab/顶层视图、关闭、浏览器前进后退及刷新/离开页面；取消保持 URL、焦点和草稿。内部跳转用共享确认，浏览器卸载用适用的原生 beforeunload 机制；保存中避免重复提交。关闭详情同时清除 `account/section`，非法 section 或不可访问账号回退合法位置。
- “三步”按选择账号、配置、核对结果三个任务阶段验收，同时记录真实点击数与必要确认。新开通初始化、账号降级属于明确的分阶段写入，不用隐式保存或省略安全确认凑三次点击。

#### 3.7.1 保存顺序与部分失败

1. 详情中的开通、资料和业务权限分别维护草稿/已保存基线。冻结当前账号 ID 与保存计划，沿用目标用户名确认；前端没有权限时不构建管理请求，服务端仍独立鉴权。
2. 新开通先调用现有 grant API。后端拥有 profile 初始化、grant 提交及最终同步；前端回读并确认 grant 已 enabled、profile 可读取且关联同一 authUserId 后开放角色编辑。另行显示可进入状态及阻断原因，`canOpen=false` 不能单独阻止管理员修正本地角色/启停状态。尚未初始化时显示待开通，不提供可以提交的角色草稿。需要新开通后配角色时，用明确的“保存开通并配置权限”步骤，告知该步已持久化；后续放弃不会撤销已保存的开通。
3. 对已开通 App 按现有 FormDesk → Stoka → Seal → Richer 顺序保存业务权限；成功仅更新该 App 基线。若同一 App 有未保存角色又被清空/撤权，先让用户明确保留开通或放弃该 App 草稿，避免隐藏修改后继续保存。随后提交其他已确认的 grant 收回，保留目标用户名确认。
4. 账号类型/状态变更与 grant/业务权限编辑分开提交，保留当前混合脏状态阻断及提示。普通账号升级平台管理员前先保存/放弃业务草稿；平台管理员降为普通账号须先确认类型变更并回读，再在第二阶段配置普通角色。不能为了统一按钮修改服务端“平台管理员角色不可编辑”、自降级、自停用等保护。
5. 任一步失败即停止后续写入；逐项显示“已保存并核对 / 结果待核对 / 尚未执行”。单 App 内也可能有多个 API，不承诺原子回滚。明确 `committed: true`/`retryable: false` 或普通回读失败时，保留草稿并经现有核对路径确认实际状态，不自动重发；SQLite COMMIT 结果未知则保持后端既有隔离/人工核对边界，不自动读取、补偿或重试。只有明确未提交且可重试的剩余步骤才允许重试。
6. grant 变化不得触发所有业务草稿重置：改造 `BusinessPermissionPanel` 当前 grant fingerprint 重载逻辑，按账号/App 合并已确认基线并保留其他 App 脏字段。角色请求失败、profile 不可用、刷新及切换后均不得假成功或清空无关草稿。

#### 3.7.2 必测任务

- 普通目标账号：开通 Folio并回读 grant/进入条件；使用 active、已完成首次改密的示例账号验证实际进入，不出现虚构的 Folio 角色选择。新建账号默认待改密的场景另测，不能将 grant 成功误报为可直接进入。
- 普通目标账号：新开通 Stoka → 回读 profile → 选择实际角色并确认保存 → 刷新还原；另测已开通账号的直接角色修改。
- 多 App 修改第二步失败、grant 已提交但最终同步/回读失败、未知提交结果、撤权与脏角色冲突、全选/清空、升级/降级、同账号其他草稿保留。
- 普通操作者无管理入口；直接 API 权限拒绝、401、账号不可用、改密门禁保持。URL 刷新/前进后退、窄屏与仅键盘完成同一任务。

---

## 4. 实施批次

> 顺序为 P0→P6。每批形成可核查检查点；只有已取得提交授权才按建议标题提交，影响 App 版本时附 `Release-Note-Zh:`。未提交候选用输入哈希绑定证据，不能用干净 HEAD 代替实际工作区。

**每批共同步骤**：

1. 核对本批文件归属及改动，先运行 `npm run verify:affected -- --base 4c61a25442e1bf84bef9ed99c2fd5a2fd76243b0 --dry-run`；基线发生已审查调整时使用实际基线。
2. 同批维护 `catalog.json` 的源码/测试证据哈希、导出/模块/adapter、URL proof 与当前断言。先核对语义，再更新映射；P1/P2 不等待 P3，P4 新增 section 与 P5 新增 theme 入口也不等待 P6。
3. 修改被机器目录引用的源码后，重跑两组目录门禁。已有 70 页最小集合与负向用例继续保留；新 URL、状态和拆分文件补证据，不删除旧约束来掩盖缺口，不把静态哈希更新当成运行验收。
4. 以下命令均从仓库根目录执行；DS 测试使用括号子 shell，返回后仍在根目录。批次内聚焦检查与浏览器范围按改动选择，最终覆盖按第 5 节核对；通过且输入未变的结果可按项目规范复用。

```sh
node --test trada/design-system/test/app-baseline-catalog.test.mjs trada/design-system/test/architecture-catalog.test.mjs
```

### P0 规范与目录演进计划（docs only）

**改文件**

- `docs/ui/design-system-r1-handoff.md`（本文件，首个提交）
- `trada/docs/ui/trada-ui-design-system.md`
  - `## 模块和导航规则`：产品名/语言规则（3.1）
  - `## Shell 与侧边栏`：身份区契约（3.2）、用户菜单（3.5）
  - `### 主题`：加入方案 B 的目标契约、适用批次与旧实现退出条件；P5 完成后才标记为当前已实现
  - `### 色彩 Token`：补预设表与禁止 App 覆盖
  - `### 表格系统`：补页面原型/表格同构（3.4）
  - `## 权限展示规则`：补 PassAuth 访问管理流程（3.7）
  - `## 已知问题清单`：登记本次 7 项（待实施/实施中/已验收），附对应证据
  - `## 验收清单`：加入 R1 身份/命名/表格/受控主题目标；明确旧固定主题约束在 P5 被替换，避免两套规范同时声称当前有效
- `docs/ui/TRADA_DESIGN_SYSTEM_TARGET_ARCHITECTURE_AND_MIGRATION_CONTRACT.md`：新增“产品呈现与语言”“身份显示”“基础主题”“页面原型与表面”四节，并更新状态
- `docs/ui/DESIGN_SYSTEM_IMPLEMENTATION_LEDGER.md`：新增 R1 行（P0–P6 状态）
- `docs/ui/README.md`：加 R1 入口
- 记录 3.4 的 v2 schema、3.6 的产品接入职责及 P1–P5 逐批目录维护清单；此批不把 catalog 提前改成代码尚未满足的 v2，不把实现状态标完成。

**门禁**

```sh
node --test trada/tooling/scripts/docs-app-inventory.test.mjs
node --test trada/design-system/test/design-system-docs.test.mjs
npm run verify:affected -- --base 4c61a25442e1bf84bef9ed99c2fd5a2fd76243b0 --dry-run
```

**完成标准**：现有引用可达，计划新文件显式标注；目标与现行状态可区分；旧主题断言替换批次明确；两组 docs 门禁通过。仅改本交接文件不算 P0 全部完成。

**提交**：`docs(ui): define R1 naming, identity, table and theme contracts` + `Release-Note-Zh: 补充设计系统 R1 契约…`

### P1 命名与菜单去重（低风险，先出可见成果）

**改文件**

- `trada/foundation/shared/src/app-manifest.json`：`buttercheck.label` 改为 `Buttercheck`；`node trada/foundation/shared/scripts/generate-app-manifest.mjs --regenerate` 重生成（含 `dist`）
- `trada/design-system/src/appSwitch.ts`：删除 buttercheck 的 `label` 覆盖（单一来源）；保留 `description: '为了黄油！'`
- `trada/design-system/src/shell.tsx:141`：分组标题只渲染 `group.label`，删除 `englishLabel` 渲染（`lang="en"` 一并移除）
- `frontend/apps/platform/src/routes/BusinessPermissionPanel.tsx`：Buttercheck、Folio、Richer 等产品标题统一使用 manifest 品牌名；保留说明的业务语义
- `frontend/apps/platform/static/index.html` 与 `index.test.mjs`：中文分类、英文品牌及分类顺序同源；只改呈现模板，保持已有 CSP 哈希脚本字节
- `trada/design-system/src/userMenu.tsx`：
  - 删除弹层 heading（`sidebar-user-menu__heading`）
  - 增量提供 `userIdentity`，保留旧 `identity` 兼容，渲染规则见 3.2；App 全量迁移在 P2
- `trada/design-system/src/styles/shell.css`：清理 heading 样式；主题选择器样式留到 P5
- `trada/design-system/catalog.json`：同步本批公共成员、真实消费与受影响证据哈希

**测试**

- 新增 `trada/design-system/test/app-presentation.test.mjs`：manifest label 全 ASCII；无重复产品名；分组标题中文；`appSwitch` 无本地 label 覆盖
- 新增 `trada/design-system/test/user-menu-contract.test.mjs`：旧/新调用兼容、身份只出现一次、无 heading；P2 再补 App 身份禁止词扫描
- 更新 `frontend/apps/platform/src/SidebarUserMenu.test.tsx`、`App.designSystem.test.tsx` 中相关断言

**门禁**

```sh
(cd trada/design-system && node --test test/*.test.mjs)
node --test frontend/apps/platform/static/index.test.mjs
npm run lint
npm run verify:app -- passauth
```

**完成标准**：#1、#7 通过；10 个 App 菜单及静态选择页适用位置抽验/断言齐全；身份内容收敛留到 P2，不提前声称 #2 完成。

**提交**：`fix(ui): dedupe user identity and unify product naming`

### P2 Folio/Buttercheck 身份与 PassAuth 勾选

**改文件**

- `frontend/apps/folio/src/App.tsx:292`：改用结构化 `userIdentity`，role=`管理员/普通用户`；仅从身份区移除 `主档只读/可维护/只读`
- `frontend/apps/buttercheck/src/App.tsx:225`：移除 `· 退出后清除`；如需提示保留在移动菜单/退出说明
- `frontend/apps/seal/src/App.tsx`、`frontend/apps/stoka/src/App.tsx`、`frontend/apps/formdesk/src/App.tsx`、`frontend/apps/richer/src/App.tsx`、`frontend/apps/expenses/src/App.tsx`、`frontend/apps/calculator/src/App.tsx`、`frontend/apps/label/src/App.tsx`、`frontend/apps/platform/src/App.tsx`：全部改用 `userIdentity`（保留各自有效角色/备注，映射见附录 E）
- `frontend/apps/platform/src/App.tsx:158-172`：`module-check` 改为共享 `Checkbox checked readOnly`（或 disabled 语义），删除字符勾
- `frontend/apps/platform/src/styles.account-permissions.css:403-420`：删除 `.module-check*`
- `frontend/apps/platform/src/styles.css:25`、`styles.permission-mobile.css`：移除 `--accent` 别名，改用 `--color-brand`

**测试**

- 更新平台 `App.test.tsx` 模块网格断言；新增身份禁止词测试
- 浏览器覆盖 10 个 App 的管理员/普通身份入口；重点核对 Folio/Buttercheck 和 PassAuth「我的账号」勾选。移动端没有桌面触发器时核对现有身份入口，不为验收添加重复身份。

**门禁**

```sh
npm run test:web
npm run lint
npm run verify:app -- folio
npm run verify:app -- buttercheck
npm run verify:app -- passauth
npm run verify:architecture
npm run check:boundaries
```

**完成标准**：#2、#3 通过。

**提交**：`fix(ui): align app identity and PassAuth status marks`

### P3 表格同构与 catalog 门禁

**改文件**

- `trada/design-system/catalog.json`：升到 v2，70 行全部填写原型/表面/列绑定/业务分组及 App 清单适用性；按 3.4 保留既有证据
- `trada/design-system/test/app-baseline-catalog.test.mjs`：新增字段、语义、源码绑定、精确例外与非清单不适用的正反向校验
- `trada/design-system/test/architecture-catalog.test.mjs`：同批适配 v2；当前硬编码 v1，不是可选修改
- 各 App 清单页按列语义调整（先 Folio/Stoka/Richer/PassAuth 四个；其余 App 只补声明，列差异登记）
- `trada/docs/ui/trada-ui-design-system.md`：表格规则与 catalog 字段同步

**门禁**

```sh
(cd trada/design-system && node --test test/*.test.mjs)
npm run verify:architecture
npm run check:file-size
```

四个样板有实际 UI 改动时，再运行对应 App 的聚焦测试/lint/build及浏览器验收，不能仅以 catalog 静态门禁代替运行验证。

**完成标准**：#5 按声明范围通过；70 行元数据完整，真实清单及例外可追溯，四个样板有运行证据。其余页面保持实际未覆盖状态，不冒充全部表格已收敛。

**提交**：`test(ui): gate page archetypes and table column semantics`

### P4 PassAuth 访问管理改造（最大批次）

**改文件**

- `frontend/apps/platform/src/App.tsx`：侧栏导航/视图参数（`view` 兼容旧值，新增 `section`）；身份由共享组件承接，主题接入在 P5
- `frontend/apps/platform/src/routes/IdManager.tsx`：拆出账号列表与详情；`AccountDetailPanel` 独立文件（建议 `routes/AccountDetail.tsx`）
- 新增 `frontend/apps/platform/src/routes/AccountDetail.tsx`、`routes/AccountAccessSections.tsx`（App 开通分组、业务权限分段）
- `frontend/apps/platform/src/components/AccountTable.tsx`：去模块列，列语义按 3.4
- `frontend/apps/platform/src/styles.account-permissions.css`、`styles.permission-mobile.css`：新布局/窄屏
- `frontend/apps/platform/src/routes/BusinessPermissionPanel.tsx` 与 `modulePermissionSavePlan.ts`：按 3.7 实现草稿/保存计划，保留各 App 独立权限与失败边界，修正 grant 变化导致其他草稿清空的问题
- URL：`view=permissions&account=<id>&section=…`；刷新恢复；关闭清除
- 测试更新：`App.test.tsx`（模块勾选列相关断言整体重写）、`App.businessPermissions.test.tsx`、`App.identity.test.tsx`、`App.designSystem.test.tsx`、`SidebarUserMenu.test.tsx`
- `catalog.json` 与目录门禁：增补 section 的 URL 读写 proof、实际列绑定、拆分文件及证据哈希；保留旧 view/account 兼容。服务端权限实现不变，必要时补原接口的拒绝/部分提交回归。

**浏览器验收（必做）**

1. 管理员：选择普通目标账号 → 开通 Folio并保存 → 刷新回读开通/可进入；Folio 无独立角色编辑。
2. 管理员：新开通 Stoka并确认初始化 → 配置真实角色并确认保存 → 刷新恢复 section/账号和已保存值。
3. 普通操作者无“用户与权限/权限调试”入口；API拒绝和会话门禁保持。
4. 按 3.7.2 完成部分成功、失败/未知提交、草稿守卫、账号类型切换和历史导航走查。
5. 窄屏（≤1023px）与键盘（Tab/Enter/Space/Escape）可用，记录实际点击数。

**门禁**

```sh
npm run verify:app -- passauth
npm run test:web
npm run lint
```

**完成标准**：#4 通过；账号列表不再铺开全部模块勾选列；三段详情、分阶段写入及失败回读可用，授权/确认条件未削弱。

**提交**：`refactor(passauth): restructure account access management`

### P5 主题 B（依赖 P1/P2 共享菜单与 P3 目录）

**后端**

- `backend/apps/platform/server/db/schema.ts`：`shared_accounts` 加 `theme_preference` 和 `theme_revision`
- `backend/apps/platform/server/db/migrate.ts`：`ensureColumn(...)`
- `backend/apps/platform/server/db/repositoryModels.ts` / `repository.ts`：账号读取/更新 theme
- `backend/apps/platform/server/createApp.ts`：本人 `GET/PUT /api/auth/preferences/theme`，校验要求见 3.6.1；若文件体量门禁要求拆分，使用平台自有路由模块，不抬高基线
- 新增 `backend/apps/platform/tests/integration/themePreference.test.ts`：本人隔离/枚举/认证/Origin；新增或扩展迁移 fixture 验证旧库与重跑保值

**前端**

- 新增 `trada/design-system/src/theme.tsx`（纯 UI）；`package.json` 加 `./theme` 导出，catalog/README 同批登记
- 新增 `frontend/integrations/themePreference/` 产品控制器和其测试，承担 API/身份作用域/异步竞态/失败反馈；共享 UI 无网络
- 新增 `trada/tooling/config-presets/theme-boot.ts` 及测试，10 个 App 的 `vite.config.ts` 接入同一生成器，输出有内容哈希的 assets 外部经典脚本；无需修改发布脚本/Nginx
- `trada/design-system/src/styles/tokens.css`：追加 4 个 `[data-theme='…']` 预设块（只品牌角色 + sidebar 派生）
- `trada/design-system/src/userMenu.tsx`：主题区（4 个 menuitemradio，选中态、键盘）
- `trada/design-system/src/styles/shell.css`：主题区样式
- 10 个 App：在实际认证 composition root 接入产品控制器与 ThemeProvider，不盲目包在 `main.tsx` 认证之外；`index.html` 的脚本引用由构建接入生成，所有启动状态可回退
- 全部 App 样式闭包及静态选择页：删除品牌/侧栏重复定义，保留业务布局；不能只清理 `--accent`。输出逐 App 清理清单并验证实际计算样式
- 测试：新增 `trada/design-system/test/theme.test.mjs`，覆盖共享预设/语义/键盘/颜色；产品控制器测试覆盖 3.6.3 全部竞态，构建测试覆盖 3.6.4。搜索并替换 PassAuth/FormDesk/Stoka 等所有过时固定主题断言，保留禁止 App 私有覆盖的守卫
- 文档：`trada/docs/architecture/auth-boundaries.md` 补“platform 保存 UI 主题偏好（非业务数据）”；`AGENTS.md` 数据规则补一句；`trada/docs/ui/trada-ui-design-system.md` 主题/验收清单同步；`docs/user/stoka-user-guide.md:435` 更新

**验收**

- 按 3.6 和 5.2 完成 10 个 App、四预设、桌面/窄屏及管理员/普通账号适用矩阵；包含重登、换设备、A→B换账号、慢响应、失败、只读模拟与401。
- 路径/CSP/JS MIME 在生产布局的本地 fixture 中成立；品牌/侧栏实际颜色、首帧和 `InventoryChart` 重绘均有证据；登录页/静态选择页默认主题的边界单列。

**门禁**

```sh
npm run verify:app -- passauth
npm run test:web
npm run test:api
npm run lint
npm run build
(cd trada/design-system && node --test test/*.test.mjs)
npm run check:boundaries
```

**完成标准**：#6 按完整矩阵通过；新增 product/tooling 测试已接入真实验证入口，迁移/旧版兼容 fixture 与主题回退证据齐全；不得仅凭颜色配置和测试退出码宣布体验通过。

**提交**：`feat(ui): add preset themes with account preference`
主题回退涉及运行代码、构建资源、目录、规范与缓存策略，按第 6 节处理；新增列不因 Git revert 自动消失。

### P6 收口与合并

1. 冻结 R1 候选文件/输入，完成第 5 节全量门禁与浏览器矩阵；前后输入一致后才写成功收据。
2. 独立评审（另一模型/子 agent）：按 AGENTS.md 与第 2 节验收口径逐条对照 diff。
3. 修复阻塞项后重跑受影响门禁。
4. 输出：七项目标逐项证据、实际提交/未提交状态、净差异文件、门禁表、剩余范围、风险及资源清理。只宣称 R1 完成，不推导 M1–M5 完成。
5. 合并（等用户确认）：
   ```sh
   git -C /Users/junyu/DevProjects/Trada switch main
   git -C /Users/junyu/DevProjects/Trada merge --ff-only codex/design-system-r1-20261023
   ```
   main 若已被其他任务推进，按第 6 节核对归属和历史后再整合；验证整合后候选，不自动重写共享历史。
6. 验收默认停止本任务启动的服务并核实端口释放，保留数据、备份和证据；不停止复用或归属不明的资源。额外 worktree 按已登记条件处理，分支/工作树删除仍需授权。

---

## 5. 验证矩阵

### 5.1 命令与最终覆盖

从仓库根目录执行；在最终候选上检查实际计划，R1 涉及共享 UI、认证偏好及构建接入，按当前规则应进入 full。若仅文档变更得到 docs，则该结果只验证文档，不能当成 R1 代码验证。Node 版本及工作区输入写入收据，不直接套用 A+B 的耗时或计数。

```sh
cd /Users/junyu/DevProjects/Trada
npm run verify:affected -- --base 4c61a25442e1bf84bef9ed99c2fd5a2fd76243b0 --dry-run
npm run verify:affected -- --base 4c61a25442e1bf84bef9ed99c2fd5a2fd76243b0
```

以下是最终必须具有证据的检查维度。完整 affected 日志已覆盖且输入未变的命令可引用原结果，不为进入 P6/提交机械重复；未被覆盖的项单独运行，任何新增修改均重跑受影响检查：

```sh
npm run check:file-size
npm run verify:architecture
npm run check:boundaries
npm run lint
npm run build
(cd trada/design-system && node --test test/*.test.mjs)
node --test trada/tooling/scripts/docs-app-inventory.test.mjs
```

- `verify:app -- <app-key>` 是 P1–P5 聚焦诊断；10 个 App 的最终 test/lint/build 覆盖应由实际完整日志证明，不以单 App 结果替代。根 `test` 的 web/api/ops/packages、构建接入新增测试均须确实执行。
- A+B 历史全量约 2281 秒，只作容量参考。每次大套验证先核查其他任务负载，按现有预算串行/分批；不终止其他任务，不用跳过缩短时间。
- 历史条件跳过为 31 项 PostgreSQL（Stoka 6 / Richer 25）、3 项 Node 运维，另有 5 个嵌套 PG fixture 未启用。最终必须从本次日志重算并核对每项 skip 原因/平台/环境；不得硬编码继承数量或新增 skip。未运行真实 PostgreSQL、容器或特权场景就明确未验证。
- 失败保留原始日志；修复新增行为后重跑相关红用例与必要范围。契约改变可有依据地更新旧断言，但不能降低权限、超时或验证标准来消除失败。

### 5.2 浏览器验收

| 场景/覆盖 | 账号 | 检查 |
|---|---|---|
| 10 App 切换菜单 + 独立选择页 | 管理员 + 普通 | 中文分类、所有产品品牌名、授权子集/禁用/当前项、静态页 CSP 脚本不变 |
| 10 App 身份/用户动作 | 管理员 + 普通 | 身份只出现一次，有效角色/备注正确；Folio 和 Buttercheck 不混运行状态；键盘焦点与移动入口 |
| PassAuth 勾选 | 管理员 + 普通 | 我的账号、开通配置和权限面板共享控件、尺寸/token、只读/禁用态可辨 |
| PassAuth 用户与权限 | 管理员操作普通目标账号 | 分别完成 Folio 开通、Stoka 新开通及角色修改；按 3.7.2 覆盖部分失败、确认、类型变化、草稿、URL 与历史导航 |
| 10 App 会话/权限 | 管理员 + 普通 | 401、403、退出失败重试、跨标签撤销；普通账号无管理入口，主题读取不能绕开硬门禁 |
| 10 App 主题基础矩阵 | 管理员 + 普通 | 每 App 四预设；桌面/窄屏实际品牌与侧栏 computed style、菜单选中态及键盘/触控入口；无私有覆盖 |
| 主题持久化及竞态 | 两个不同账号 | 刷新、跨 App、重登、新浏览器、A→B换账号、storage 不可用、旧 GET/连续 PUT/失败回滚、401、只读模拟；首帧按 3.6.3 判断 |
| 10 App 构建资源 | 不涉及业务账号 | 在本地生产布局 fixture 中取到正确 JS MIME/哈希资源；路径及深链接正确；无 CSP 报错，不把 Vite 开发代理成功当生产路由证明 |
| 四 App 清单样板 | 管理员 + 普通适用范围 | Folio/Stoka/Richer/PassAuth 的明确页面：真实列语义、筛选/详情返回、正常/空/错/重试/只读、窄屏；保留金额数量与权限边界 |

使用 manifest 生成 App 清单，当前为 PassAuth、FormDesk、Stoka、Seal、Expenses、Richer、Calculator、Folio、Buttercheck、Label；PassAuth 的实际 workspace 为 `platform`，不得用 app-key 直接拼源码目录。桌面 1366×900 与窄屏 390×900，normal/reduced-motion，键盘 Tab/方向键/Enter/Space/Escape；每个适用单元记录通过/失败/未覆盖及证据，不以“四个样板”代替全部共享入口覆盖。

正常登录/开通/保存/重登至少使用隔离本地 PassAuth 与相关业务后端、可重复示例账号实际走通；网络故障和竞态可以使用显式标注的注入 fixture。记录哪些 HTTP/数据库是真实本地、哪些响应为模拟；全模拟 UI 只能证明前端状态处理，不能关闭权限保存或持久化验收项。真实 OAuth、生产 RBAC/数据、线上 CSP 和真实设备未测时列为独立未覆盖。

截图/录屏、测试账号、数据库和原始日志存 `.codex-local/design-system-r1-20261023/`（不入库）。不得因为时间不足省略场景；手工执行同样需可重放步骤、预期/实测和输入版本，竞态及 Medium 以上修复仍须自动化回归。

### 5.3 证据收据

每次门禁先保留私有原始日志和运行元数据，结束后补结果。字段至少包含：

- `cwd/command/exitCode/durationMs/startedAt/finishedAt`、Node/npm/OS、命令范围与环境条件。
- `baseCommit/gitHead`、可解析的候选 `treeHash`，或包含已跟踪及有效未跟踪源文件的输入清单与 `inputSha256`；明确 clean/dirty，前后输入摘要及 `inputUnchanged`，不用 HEAD 冒称 dirty 候选。
- 原始日志路径/字节数/`logSha256`，从日志提取的 passed/failed/skipped/cancelled 数量及逐项 skip 来源；统计缺失时标未知，不填预计值。
- 浏览器场景清单、真实/模拟边界、截图/录屏引用及哈希、失败重跑关联、未覆盖项、独立评审发现及处理结果。
- 启动/复用服务的 PID/端口/cwd/停止方式，清理后的进程/端口核对；保留数据、备份和预览资源的理由及归属。

结构优先参考较新的 `docs/ui/design-system-evidence/a-b-integration-gates-receipt.json`；`a-b-final-gates-receipt.json` 属于更早输入，仅作历史格式参考，不复制其成功状态、哈希或计数。P6 汇总到计划新文件 `docs/ui/design-system-evidence/design-system-r1-final-gates-receipt.json`，只包含已审查脱敏数据；原始私有材料不入库。验证未完成或任何必测失败时只能保留 pending/failed 草稿，不生成 passed 收据。

---

## 6. 分支、提交、合并、回滚

- **分支**：复用 `codex/design-system-r1-20261023` 和主工作区。可并行只读评审；P4/P5 都触及 PassAuth 入口与目录，默认顺序编辑。额外工作树只用于已确认、无法协调的真实冲突。
- **提交序列**（建议 6–7 个）：P0 docs → P1 naming/menu → P2 identity/status marks → P3 catalog gate → P4 PassAuth IA → P5 theme → P6 evidence。
- **提交信息**：英文祈使句标题 + 正文 `Release-Note-Zh: …`（中文用户可读）；不混入无关文件。
- **合并**：取得授权后执行 P6 的 ff-only 命令并回读 HEAD/清洁状态。main 已推进时先审查上游与本任务净差异，在 R1 整合并验证最终候选；是否采用 merge 或重排未共享提交由归属与授权决定，不自动 rebase 其他任务/已共享历史。
- **撤回 R1**：先固定待撤回提交、父节点及相对基线的净差异，准备可恢复点，再按取得的授权执行针对性 revert。未 push 也不构成 reset main 的授权；不得把 main 整体退回硬编码基线而覆盖后续任务。
- **仅撤回主题**：先审查 P0–P5 的依赖。回退运行代码/构建资源时，同步恢复默认主题规范、目录与相关测试，保留命名/身份/IA 改动；新 SQLite 列保留，不删列、不重写用户偏好。用升级后的隔离库验证旧代码能运行，旧浏览器缓存不会激活残余主题，再生成兼容性证据。不能只说“revert P5 即完成”。
- **已部署版本**：数据库/缓存不会随 Git 回退自动恢复。生产回退另按当前发布 runbook、备份及独立线上验证执行，不在本开发交接的授权范围内。
- **授权边界**：以实际用户请求为准，本文件不授予分支操作、提交、合并、push、部署、PR、历史重写或删除权限。

---

## 7. 风险与阻塞处理

| 风险 | 处理 |
|---|---|
| 重新引入主题=反转旧决策 | P0 标目标/过渡，P5 同步实现及替换断言；回退按第 6 节处理，保留历史审计 |
| platform/auth 偏好边界、迁移和隔离 | 只存本人 UI 偏好，旧库重跑保值；同步规范，测权限/会话与旧代码兼容 |
| 共享 UI 发 API 或主题被本地 token 覆盖 | 产品控制器拥有网络；各 App 样式闭包清理并验证 computed style；不放宽架构门禁 |
| 首屏串用账号主题、请求乱序 | 按 3.6.3 认证身份隔离、有界启动状态、请求顺序和换账号失效验证 |
| API/脚本命中 HTML 回退、CSP 拒绝 | 现有 auth 代理 + 内容哈希 assets 外部脚本；生产布局本地 fixture 核查 MIME/路径，不改 Nginx |
| PassAuth 未走 AppShell | 保持现状并登记为例外；主题/身份仍走共享组件；IA 改造只做页面内 |
| 身份 prop 兼容与目录哈希过期 | P1 保留旧接口，P2 迁移 10 App；每批同步证据/URL/导出，不等 P3/P6 |
| 新开通未初始化、部分保存与其他草稿丢失 | 按 3.7 分阶段写入与逐 App 基线合并；未知提交禁止重试，后端权限语义保持 |
| 非清单被强制表格化 | 真实任务分类、列绑定、业务分组及精确例外；四样板之外不冒称 UI 已完成 |
| 本地真实后端/示例账号不可用 | 可以继续静态与模拟检查，但持久化/权限任务保持 blocked，不以全模拟冒充真实闭环 |
| 真实 OAuth/生产数据/线上状态不可用 | 明确单列未覆盖，本地结果不宣称线上验证 |
| 门禁失败 | 停在原地、保留红日志、修根因；不放宽断言、不加 skip、不用 `--full` 绕过范围 |

---

## 8. 执行检查单

- [x] 已核对本轮授权、实际基线、R1 候选、工作区/并发归属；未覆盖无关改动
- [x] 实现阶段在已授权条件下复用 `codex/design-system-r1-20261023`
- [x] 已读 AGENTS.md、`trada/docs/development.md`、现行 UI 规范相关章节
- [x] P0 规范与状态/目录演进计划完成，docs 门禁通过；提交状态单列
- [x] P1 命名/菜单去重完成，#1/#7 验收通过
- [x] P2 身份/勾选完成，#2/#3 验收通过
- [x] 每批 catalog 证据/URL/导出同步；P3 v2 全量声明、非清单适用性及四样板通过
- [x] P4 PassAuth IA 完成，#4 浏览器走查通过
- [x] P5 主题 B 的本人 API、迁移、控制器、assets 路径、样式清理、缓存与竞态完成
- [x] 10 App 主题/身份/会话矩阵完成，#6 验收通过；未知/不适用逐项注明
- [x] P6 全量门禁 + 独立评审 + 证据收据
- [x] 只宣称 R1 七项闭环；资源清理/数据保留有证据；按授权记录提交、合并状态

---

## 附录 A：代码证据映射（基座 4c61a254）

| 问题 | 证据 |
|---|---|
| #1 命名 | `trada/foundation/shared/src/app-manifest.json`；`trada/design-system/src/appSwitch.ts:35`；`trada/design-system/src/shell.tsx:141`；`frontend/apps/platform/src/components/AccountTable.tsx:55`；`frontend/apps/platform/src/routes/BusinessPermissionPanel.tsx:1448`、`:1560`；`frontend/apps/platform/static/index.html:24` |
| #2 身份 | `frontend/apps/folio/src/App.tsx:292`；`frontend/apps/buttercheck/src/App.tsx:225`；`trada/design-system/src/userMenu.tsx` |
| #3 勾选 | `frontend/apps/platform/src/App.tsx:158-172`；`frontend/apps/platform/src/styles.account-permissions.css:403-420`；`frontend/apps/platform/src/styles.css:25` |
| #4 IA/权限 | `trada/docs/architecture/auth-boundaries.md:15`、`:156`；`frontend/apps/platform/src/routes/IdManager.tsx:249`、`:1140`；`frontend/apps/platform/src/routes/BusinessPermissionPanel.tsx:589`；`frontend/apps/platform/src/routes/modulePermissionSavePlan.ts`；`backend/apps/platform/server/createApp.ts:2297`、`:2559` |
| #5 表格/目录 | `trada/design-system/catalog.json`；`trada/design-system/test/app-baseline-catalog.test.mjs:343`；`trada/design-system/test/architecture-catalog.test.mjs:102` |
| #6 主题/接入 | `trada/docs/ui/trada-ui-design-system.md:191`；`frontend/apps/platform/src/App.designSystem.test.tsx:99`；`frontend/apps/platform/src/styles.css:5`；`backend/apps/platform/server/db/schema.ts`；`trada/design-system/test/architecture-catalog.test.mjs:145`；`docs/ops/nginx-trada-dual-app.conf:193`、`:258`、`:284`；`trada/tooling/config-presets/vite.ts` |
| #7 菜单 | `trada/design-system/src/userMenu.tsx:20,26` |

## 附录 B：主题预设（CSS 变量覆盖）

```css
[data-theme='indigo'] {
  --color-brand: #2b4b6f;
  --color-brand-strong: #1a2f47;
  --color-brand-soft: #e4ebf4;
  --color-brand-contrast: #f7f7ef;
  --color-sidebar-bg: var(--color-brand-strong);
}
```

这仅是共享 token 示例，不是可直接粘贴到 App 的实现。`turquoise` 为默认；切回默认时必须移除/重置其他主题属性，并验证无残余覆盖。侧栏活动态等完整派生清单由 P5 盘点补齐，所有预设实际 computed style 与对比度验证通过后才算完成；不改变表面/正文/状态/圆角/密度。

## 附录 C：测试改动清单

**新增**

- `trada/design-system/test/app-presentation.test.mjs`
- `trada/design-system/test/user-menu-contract.test.mjs`
- `trada/design-system/test/theme.test.mjs`
- `backend/apps/platform/tests/integration/themePreference.test.ts`
- `frontend/integrations/themePreference/` 中的状态/网络/账号隔离回归（新目录，测试必须接入真实 runner）
- `trada/tooling/config-presets/theme-boot.test.ts`（计划新文件；生成资源、哈希、HTML、深链接/生产布局 fixture）
- 平台旧库升级/迁移重跑/旧代码兼容 fixture（新增或扩展平台现有迁移测试，不触碰用户数据库）
- 表格 schema 校验并入 `trada/design-system/test/app-baseline-catalog.test.mjs`

**修改**

- `frontend/apps/platform/src/SidebarUserMenu.test.tsx`
- `frontend/apps/platform/src/App.test.tsx`（模块列/导航）
- `frontend/apps/platform/src/App.businessPermissions.test.tsx`
- `frontend/apps/platform/src/App.identity.test.tsx`
- `frontend/apps/platform/src/App.designSystem.test.tsx`（主题/菜单）
- `frontend/apps/platform/src/App.cssClosure.test.tsx`（保留“App 本地无主题覆盖”，改写“无主题控件”）
- `frontend/apps/platform/static/index.test.mjs`（按实际改动）
- `trada/design-system/test/shell.test.mjs`、`app-entrypoints.test.mjs`（如受影响）
- `trada/design-system/test/architecture-catalog.test.mjs`（schema v2）
- 全部 App 的主题/身份断言和受影响目录哈希；FormDesk `App.cssClosure.test.ts`/`App.masterDataSigning.test.tsx`、Stoka `App.matrixSettings.test.tsx` 等逐项检查，不把 App CSS 禁止私有覆盖断言一并删除
- 根 `package.json` 的 tooling 测试入口按新增 runner 补齐；锁文件只在实际需要时由工具生成，不引入新依赖

**浏览器入口**：参考 `frontend/apps/formdesk/test/browser/previewReturn.mjs` 与 `trada/design-system/test/browser/acceptance/` 的 runner 风格，为主题/IA 新增可重放场景，具体新文件名在实施时登记。手工视觉验收补充自动化，不替代第 5.2 节必测矩阵或故障/竞态回归。

## 附录 D：开放项（不阻塞执行）

- 四套预设按 3.6 的计划色值开始；若用户后续调整，重新验证受影响色对与真实样式，不把变色视为免验收。
- PassAuth 是否把“权限调试”移出主导航，属产品取舍；默认保留 admin-only 入口。
- 本轮在 App 认证 composition root 接入主题；以后可讨论减少重复装配，但产品网络/身份/存储职责不进入 AppShell。

## 附录 E：各 App 身份区映射（P2 使用）

| App | displayName | role | username | note |
|---|---|---|---|---|
| passauth | `accountDisplayName(account)` | `accountRoleLabel(account)` | `account.username` | `displayRemark(...)` |
| formdesk | bootstrap 显示名 | 有效角色 | — | 无 |
| stoka | `user.displayName` | `stokaRoleLabel(...)` | — | `displayRemark(...)` |
| seal | 显示名 | `permissionSummary` 角色 | — | `displayRemark(...)` |
| expenses | `currentUserName` | 管理员/普通用户 | — | 无 |
| richer | `boot.actor.displayName` | `roleLabel` | — | 无 |
| calculator | `actorName` | 管理员/普通用户 | — | 无 |
| folio | `boot.actor.displayName` | 管理员/普通用户 | — | 无（模式移到页面状态，不入身份） |
| buttercheck | `actor` | 管理员/普通用户 | — | 无（退出清除提示放移动菜单/说明） |
| label | `actor` | 管理员/普通用户 | — | 无 |
