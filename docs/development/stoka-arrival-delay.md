# 周度到港延迟验收

## 行为与范围

周度到港表按当前快照行调整非负整数延迟天数，要求船期读写权限。0 天表示不调整；保存按钮以草稿是否不同于已保存值启用，故允许将已保存延迟改回 0。保存时以旧值检测并发冲突，只允许修改当前飞书来源快照。

原始 `available_date`、到港周、产品、仓库及数量保持不变；统一供给适配器使用原日期加 `delay_days`。延迟、审计和自动计算在同一事务内完成，提交后发布不含业务数据的更新事件；全盘透视、供需明细缓存和基础数据读取均使用新指纹。每次成功同步新快照后，新增行的延迟默认 0；历史快照保留当时调整，失败同步不重置。

迁移 `0057_youthful_silver_centurion.sql` 只新增默认 0 的非负整数列，须先迁移再运行新版 API。正式迁移函数通过 `schema_migrations` 跳过已应用迁移；回滚代码不删除新列或回写历史。旧版代码不使用延迟列，回滚后计算会恢复未调整口径，必须重新核对计算结果。

## 自动化证据

2026-09-22 本地未提交工作区：

- `shipmentDelay.test.ts` 5 项通过：保存/归零、跨年、并发与权限、真实飞书确认编排后新快照归零、历史保留；通过正式 `applySchema` 从迁移 56 升到 57，断言所有原字段保持不变、已有行默认 0，再重复迁移和 seed 验证人工延迟不被覆盖。
- `actualPickupService.test.ts` 10 项通过，补齐新增来源指纹查询的隔离 mock。
- `shipmentWeeklySchedule.test.ts`、`dynamicInventoryService.test.ts`、`supplyDemandDataset.test.ts` 36 项通过。
- 前端控件、周度表格、库存/船期入口、SSE、数据刷新和日志展示共 8 个文件 40 项通过。
- 两端 `lint`、`build:workspace`、`git diff --check` 与 `progressive-help.test.mjs` 通过。
- 独立 Terra high 只读审查未发现阻塞问题；建议的真实同步归零回归已补齐。

迁移/数据测试使用隔离 pg-mem；不构成真实 PostgreSQL 或生产验证。全仓发布检查由统一发布任务负责。初次 API 测试遇到沙箱 `listen EPERM`，获准本机监听后重跑通过。

2026-09-23 发布前兼容性门禁拒绝对既有表单独 `ADD CONSTRAINT`，当时 0057 尚未应用，生产仍无 `delay_days` 列。待发布 SQL 随后沿用 0042 的列内命名约束形式，将同一非负 CHECK 与默认 0 一并放入 `ADD COLUMN`，数据库规则与生成的 schema snapshot 不变；未修改或放宽发布门禁。正式兼容性检查对线上源码基线通过，5 项延迟回归通过并新增数据库直接拒绝负值的断言。另在真实 PostgreSQL 的独立连接中，仅以 `pg_temp` 临时表执行该 SQL，验证默认 0、负值拒绝、合法值可写及原日期/数量保留后整体回滚；未操作正式业务表。

## 本地复现

在仓库根目录分别运行：

```bash
NODE_ENV=development STOKA_FEISHU_SOURCE_DEMO_API_PORT=3268 STOKA_FEISHU_SOURCE_DEMO_WEB_PORT=5269 env -u DATABASE_URL node --import tsx backend/apps/stoka/scripts/preview-feishu-inventory-sheets.ts
STOKA_DEV_SERVER_URL=http://127.0.0.1:3268 PASSAUTH_DEV_SERVER_URL=http://127.0.0.1:3268 VITE_PASSAUTH_WEB_ORIGIN=http://127.0.0.1:3268 VITE_API_BASE_PATH=/api npm --workspace ./frontend/apps/stoka run dev -- --port 5269 --strictPort
```

启动后打开 <http://127.0.0.1:5269/api/feishu-inventory-demo/login>，示例管理员 `feishu-inventory-demo` 通过开发专用入口登录，无需输入密码。点击“同步飞书”准备固定 `FI-DEMO-` 示例数据；关闭同步结果弹窗后操作周度到港表。只使用临时内存数据库和模拟飞书源，重启即恢复初始状态。

本次真实浏览器检查：

1. 初始每行 0 天，保存/减号禁用。
2. 紫色油第 39 周增加 8 天并保存，日期由 9 月 27 日改为 10 月 5 日，表格自动按日期重新排序，合计保持 48 吨，保存恢复禁用。
3. 页面刷新保留 8 天；390px 视口聚焦加号后按 Enter 增到 9 天并保存。表格横向滚动后四个控件可操作。
4. 再次点击真实本地“同步飞书”，新快照三行全部归零。
5. 将原周日 8 吨到货延迟 1 天，全盘透视本周 `inboundQtyTon` 与 `projectedBalanceQtyTon` 均从 `8.000` 变为 `0.000`。

本地截图与矩阵前后响应保存在不提交的 `.private/stoka-arrival-delay-acceptance/`。示例没有启动 Folio，资料变更通知请求返回 502；本次到港与矩阵流程均正常，这不是 Folio 集成验收。

验收后已关闭本任务浏览器会话 `stoka-delay-0922`，停止 API/Vite；上述 URL 是验收时地址。清理方式为在两个终端分别 Ctrl+C，内存数据随 API 退出消失，无需删除业务数据或备份。

## 文案分类

“延迟天数”“可入仓日期”和四个操作元素是完成当前任务必需的字段/控件，直接显示；默认周日及新快照归零规则放入已有面板 `titleHint`；保存失败和并发冲突直接显示；完整步骤进入操作说明书。未修改共享组件。
