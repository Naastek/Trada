# Stoka 供需明细表与本地验收

供需明细表位于全盘透视的 `subview=supply_demand_table`。以下描述当前工作区实现，不代表已提交或生产已发布。

## 查询与业务口径

- 启用仓库 × 启用 SKU 为稳定身份；默认包含有库存、需求、入仓或预警的组合，可显式包含无记录组合。按授权客户限制需求及预警；物理库存不变成客户专属库存。
- 实盘可用库存 = 账面在库 − 已分配 − 冻结。实盘可撑天数 =（账面在库 − 冻结）/ 回看日均消耗；实际提货与分配量估算分别展示，回看无消耗不等于未来无断货。
- 库存事实日期与读取时间分别展示。有效日表示该日结束盘点。单一旧日期按各仓库 × SKU 从次日起逐日加船期可入仓、减订单与未接管计划，先推演到业务日期初；实盘量与推演量分列。当天实盘是日终基线，期初未知，当天需求/入仓不再重复计入，次日开始预测。缺失、未来、混合、超过 366 天的有效日期或缺少当前在途快照时关闭相应预测并说明原因；实盘事实仍保留，不宣称正常。
- 服务端以 Asia/Shanghai 业务日为基准，拒绝历史预测与客户端指定 today；观察结束不晚于业务日 + 364 天。未来观察起点之前的需求与入仓参与期初推演；来源明细将期初形成过程与观察期事件分开。推演可用量可撑天数 = 推演期初可用量 / 日均消耗，不与实盘口径混用。
- 近中远期默认第 7 / 30 / 90 天结束，另支持日、自然周、自然月、自定义连续区间。区间裁切到观察范围。周线性保持周段起点记需求的模型，观察结束仅筛选周需求点，不截短已纳入的整段周需求；日线性逐日记需求。两者不伪装成同一日内出货节奏。
- 期末 = 期初 + 预计入仓 − 订单 − 未接管计划。期间最低与期末分开；中途断货、期末恢复仍算风险。订单接管及单次放大复用原领域实现，不按同日同仓合并独立订单。
- 无日期预警只属于仓库 × SKU 行级桶，不塞入任意日期段。未处理数量仅统计 open，预警 ID 去重。读取和导出不重算预警、不同步飞书、不改变业务状态。

## API 与表格

正式路由前缀为 `/trada/stoka/api/inspection/supply-demand-table`：

- `POST /query`：完整结果先筛选、分组、汇总、排序，再按游标分页；无旧 300 行截断。
- `GET /detail`：同一快照内的组合/日期段来源与预警。
- `POST /export`：同一筛选快照导出全部匹配或当前页，选可见/全部列；Excel 有口径说明和预警清单，CSV 按日期扁平展开。数值 0、负数、缺失不混同，文本防公式注入。

各接口独立要求认证与 `workbench.full_matrix.read`，重验用户、实际权限、会话和客户范围。首次读取使用 PostgreSQL repeatable-read read-only 事务；结果在内存保留至 5 分钟或业务日午夜。修改展示条件复用同一数据快照；修改数据范围、刷新或业务数据变更需新快照。过期明确返回 410。容量保护返回 413 并提示缩小范围或改用周/月，不静默截断。

宽表支持完整日期指标；日期明细布局支持按日期跨组合排序。表格组件提供列设置、固定列、键盘/拖动列宽、分组折叠与虚拟化，纯展示扩展只在 Stoka 内使用。个人视图仅保存结构和偏好，按账号隔离在当前浏览器；不保存业务结果或令牌。时间线与补货入口分别遵守各自权限。

## 隔离本地环境

在仓库根目录两个终端分别运行：

```bash
env -u DATABASE_URL NODE_ENV=development node --import tsx backend/apps/stoka/scripts/preview-supply-demand-table.ts
STOKA_DEV_SERVER_URL=http://127.0.0.1:3294 PASSAUTH_DEV_SERVER_URL=http://127.0.0.1:3294 VITE_API_BASE_PATH=/api npm --workspace ./frontend/apps/stoka run dev -- --config vite.supply-demand-preview.config.ts --port 5294 --strictPort
```

- 管理员入口：<http://127.0.0.1:5294/api/supply-demand-demo/login>
- 受限只读入口：<http://127.0.0.1:5294/api/supply-demand-demo/login?role=readonly>
- 健康检查：<http://127.0.0.1:3294/api/health>

账号通过本地 fixture 登录，不需要密码；使用随机 httpOnly cookie。只读账号只访问客户甲。`TABLE-DEMO-` 数据覆盖分配/冻结、零库存、缺少库存资料、未来订单/计划、周度到货、断货后恢复、日期待确认及已处理预警。fixture 只使用进程内数据库，拒绝其他环境及已有 DATABASE_URL，不连接真实飞书或业务数据库。

重置：停止并重新运行 API 命令。清理：在各自终端 Ctrl+C 停止这两个任务进程，所有示例数据随 API 退出释放。不要清理其他开发任务的端口或容器。仅验证数据、不启动监听可运行：

```bash
env -u DATABASE_URL NODE_ENV=test node --import tsx backend/apps/stoka/scripts/preview-supply-demand-table.ts --verify-fixture
```

## PostgreSQL 与容量证据

从仓库根目录执行：

```bash
NODE_ENV=test node --import tsx backend/apps/stoka/scripts/supply-demand-postgres-check.ts
```

脚本要求 Docker，创建随机名称与所有权标签的 PostgreSQL 17 临时容器，使用 tmpfs，验证后按标签精确清理。拒绝非 test/development 环境及已有 DATABASE_URL；不会访问既有数据库。两连接实测证明快照建立后的并发写入不会混入快照；事务结束后新查询可见。另验证真实 SQL、客户范围、预警状态、供需来源与超过 300 组合的筛选分页。

2026-09-07 本机 Mac15,9 arm64、Node 26.7.0、PostgreSQL 17 Alpine 最终 DATE 与周窗口修复后以 TZ=Asia/Shanghai 实测（毫秒；合成输入，非生产耗时承诺）：

| 组合 × 天数 | 数据集读取 | 全量筛选/分组与首屏分页 |
| --- | ---: | ---: |
| 1,000 × 90 | 440 | 393 |
| 1,000 × 365 | 1,549 | 1,120 |
| 10,000 × 90 | 4,275 | 3,292 |

测试临时容器已清理，无任务 Docker 卷残留。业务浏览器验收使用上述独立进程内示例环境，不能把该环境称为 PostgreSQL 快照证据。

## 验证入口

先 `npm run verify:affected -- --dry-run`，当前范围为 Stoka；再 `npm run verify:app -- stoka`。新增聚焦回归位于后端 inspection 的 `supplyDemand*.test.ts`、库存消耗/计划/订单测试，以及前端 SupplyDemandTablePage、TableSystem、TableColumnSettings、inspectionContext、navigation 测试。

浏览器验收检查两种布局、日期/筛选/分组/排序、列配置、个人视图、下钻返回、下载、刷新/后退、受限账号和退出，并测 1440/1024/768/390/320 像素页面溢出。实际通过项见下方本次验收记录。

## 本次验收记录（2026-09-07）

- 真浏览器：横向/日期明细布局、仓库分组及折叠、搜索和库存 >= 0 筛选、日期风险条件的任意期/所有期/指定期（分别 2/1/近期组合）、列隐藏/固定/键盘调宽/重置、命名视图重命名/默认恢复/删除、时间线下钻后刷新和返回均通过。日期明细 365 天筛选匹配 730 条，翻至第 2/8 页；DOM 约 27 行。
- 导出：上述查询在第 2 页导出全部 CSV/Excel 均为 730 条。Excel 另含 23 行口径说明与 3 条预警，数值 0、负数和空单元格分别保留。网络延迟中取消后恢复下载操作；401 后弹出不可绕过的会话失效门禁。
- 五档视口 1440/1024/768/390/320px 均为文档宽度等于视口宽度；详情能滚动，负库存保留文字提示及预警色。实盘当天期初未知；示例 A 两笔独立订单合计 30 吨，期间最低 -6 吨，后续入仓 80 吨，近期末 74 吨。
- 受限只读账号只提供客户甲选项。退出调用本地会话注销后落入示例登录页，重新登录可回供需表；应用切换菜单链接可见。专用预览配置仅代理隔离登录/退出/launcher，其他六个应用未启动，不作为跨应用端到端证据。
- 预览数据和会话仅在进程内；临时 PostgreSQL 使用独立所有权标签，测试后已清理。

自动化记录：范围判定为 Stoka；build:packages、严格边界检查和 diff 检查通过。供需表页面与 App 集成最近一轮 97 项通过；周窗口修复后的 query/routes/dataset/customerPlan/跨入口集成共 58 项通过。独立复核最后重跑页面 16 项与后端 33 项均通过。全前端合并套件 80 文件中 78 文件、663 项通过；库存模板任务的两个失败由其 owner 修复后，TableSystemUsage 与 InventoryTemplateManager 两文件 10 项复验全部通过。此前全后端未变部分 79 文件 758 项通过，变更中的库存相关失败已在后续聚焦测试复验。最终 Stoka 前后端 lint 与构建均通过；前端仅保留 FeishuBitablePanel、PlanEntrySection 两项既有 Hook 警告。

库存有效日任务另完成最终统一真实 PostgreSQL 16.13、TZ=Asia/Shanghai 验算：动态库存/供需表/时间线/矩阵日模型均为期初 80 → 期末 70，ISO 周模型均为 80 → 10；正式库存事实未被回写。复用脚本 `backend/apps/stoka/scripts/inventory-projection-postgres-check.ts`，说明见 [库存有效日验收](stoka-inventory-effective-date.md)。这与本表 PostgreSQL 17 的快照隔离/容量脚本是独立证据。

交付保留 Stoka 前端 5294 与隔离 API 3294；任务浏览器会话已关闭并确认没有守护进程残留，临时 PostgreSQL 容器已清理。没有提交、push 或生产部署。

## UI 回归验收（2026-09-07）

本轮仅修改 Stoka 前端，未提交、push 或部署。按真实样式加载顺序复现并修复：固定表头被 `position: relative` 覆盖、自动列宽与冻结偏移不一致、虚拟分组行 61px 与估算 40px 不一致、640px 虚拟容器被通用高度覆盖，以及日期/列宽输入缺少标准字段外观。列设置使用表格的实际默认宽度，恢复默认或个人视图时不再被旧调宽缓存覆盖；窄屏不足以容纳固定列时临时取消冻结，不改保存的偏好。

- 本地隔离 API 3294 与前端 5294 保持运行。账号、`TABLE-DEMO-` 数据、启动/重置/清理命令仍使用上方「隔离本地环境」，无需密码或业务数据库。
- 真浏览器验证：日期日历、清空后修正、固定表头与单元格横坐标一致、横向滚动 720px、键盘及设置框调宽/重置、分组折叠/恢复、270 条日期明细滚动 2000px 与翻至第 2 页。分组与数据行均为 40px、滚动容器为 640px；1440/1024/768/390/320px 控件均未横向溢出，320px 日历保持在视口内。库存表、已保存计划、客户订单记录表仍为原来的自动布局。
- 自动化：Stoka 前端完整套件 80 文件 681 项通过；后续增量通过最终 4 文件 41 项聚焦回归（包括新增真实 CSS 级联测试）。最终前端 lint、build、文案护栏和严格边界检查通过；lint 仅有 FeishuBitablePanel 与 PlanEntrySection 两项既有 Hook 警告。独立审阅未发现阻断问题。未修改后端或跨应用 UI 包，未重新运行无关应用和后端业务套件。
- 文案分类：观察起止日期、自定义段结束、条件日期属于当前输入的必要标签，直接显示；日期范围错误继续直接显示。未分组时移除无效折叠动作，没有新增常驻解释。

本轮聚焦回归命令：

```bash
npm --workspace ./frontend/apps/stoka run test:run -- src/components/TableSystemStyles.test.tsx src/components/TableSystem.test.tsx src/components/TableColumnSettings.test.tsx src/pages/workbench/SupplyDemandTablePage.test.tsx
```
