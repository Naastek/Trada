# Stoka 库存有效日期本地验收

这套 fixture 只用于本地验收库存“实际有效日期”：它使用全新的 pg-mem 内存数据库，拒绝 `DATABASE_URL`，仅允许 `NODE_ENV=development` 或 `test`。停止 API 进程会丢弃全部 `DATE-DEMO` 业务数据；脚本同时删除自己创建的临时 Excel 目录。

在仓库根目录分别启动 API 和 Stoka 前端：

```bash
NODE_ENV=development env -u DATABASE_URL node --import tsx backend/apps/stoka/scripts/preview-inventory-effective-date.ts --projection
STOKA_DEV_SERVER_URL=http://127.0.0.1:3227 PASSAUTH_DEV_SERVER_URL=http://127.0.0.1:3227 VITE_API_BASE_PATH=/api npm --workspace ./frontend/apps/stoka run dev -- --port 5227 --strictPort
```

管理员从 <http://127.0.0.1:5227/api/inventory-date-demo/login> 进入，库存只读账号从 <http://127.0.0.1:5227/api/inventory-date-demo/readonly> 进入；两者都会跳转到 `?view=inventory`，不需要密码。健康检查为 <http://127.0.0.1:3227/api/health>。

预置数据为两个仓库的一种产品：华东仓 100 吨、华南仓 50 吨，库存有效日期都是 `2026-09-07`。另有 `DATE-DEMO-MISSING-SKU` 主数据但没有库存事实，用来检查缺失库存的占位展示。导入弹窗可读取默认的“DATE-DEMO 库存与在途导入模板”；API 启动日志会给出临时 Excel 路径。该文件的 C 列为库存吨数、D 列为第 38 周在途吨数；用它上传时，将库存有效日期设为 `2026-09-02`。

`--projection` 另加入独立的 `PROJECTION-SKU` 订单、计划与在途样例，管理员默认使用日线性模型。进入“库存与在途 → 动态库存”，选择该产品和 `PROJECTION 华东仓`：2026-09-01 日终实盘 100 吨，9 月 2 日订单 20 吨、9 月 3～6 日剩余计划 40 吨、9 月 6 日到货 40 吨，因此 9 月 7 日期初 80 吨，扣当天计划 10 吨后期末 70 吨。页面同时显示日终盘点基线、次日起算日和期间回放说明。华南仓使用自己的 9 月 6 日 50 吨实盘，9 月 7 日期末 40 吨；不会套用华东仓的盘点日。没有库存基线的组合显示“待确认”。

该样例固定观察日期为 2026-09-07，页面随真实业务日推进时结果会继续变化；固定日期回归由下方测试保证。先验收预测，再进行上传：确认新上传会轮换当前在途快照。重启 API 恢复所有样例；省略 `--projection` 可只验收日期上传与批量修改。

管理员选中两条已建库存后，把有效日期批量改为 `2026-09-02`，并填写原因。刷新后应保留数量 100/50 吨，仅日期改变；对应操作会通过实际的 `POST /api/inventories/bulk-effective-date` 处理。提交会携带列表读取时的每行 `update_time` 和 `balance_date`，若这段时间内有人更新库存，后端应拒绝陈旧弹窗的修改并要求刷新后重试。只读入口可查看库存但不得提交批量修改。上传库存与在途时，应确认该模板和有效日期都在弹窗中可见，预检后再确认导入。

不保留常驻服务的快速检查：

```bash
NODE_ENV=test env -u DATABASE_URL node --import tsx backend/apps/stoka/scripts/preview-inventory-effective-date.ts --verify-fixture
```

该检查会通过真实 `createApp` 请求模板和批量修改接口，确认只读账号被拒绝，并验证 pg-mem 的备份/恢复事务包装能够回滚写入。检查过程使用临时本机测试监听器，结束后关闭。按 `Ctrl+C` 停止两个开发进程即可清理，无需也不得连接、清理任何现有数据库。

## 2026-09-07 验收记录

- 已实际走通批量把 100/50 吨库存从 9 月 7 日更正为 9 月 2 日，刷新保留日期与数量；上传示例的库存 100/50 吨及第 38 周在途 20/10 吨也通过预检、确认与页面刷新。只读账号可查看且无日期修改入口。
- 前端相关 3 个测试文件 22 项通过；批量日期更正 11 项与统一导入 6 项通过；历史替代、期初计算、schema 迁移以及备份恢复兼容专项通过。
- 独立 PostgreSQL 16.13 临时数据库验证了从旧 schema 执行 0045 迁移、连续更正链、回滚、陈旧版本 409，以及两个真实事务竞争同一库存桶锁后第二个请求被版本校验拒绝。临时容器与数据已清理。
- Stoka 前后端构建通过；本次文件 ESLint 和目录边界检查通过。整 App 后端 ESLint 当时仍在其他任务的 `server/modules/inspection/supplyDemandExport.ts:15` 报 `no-control-regex`，该文件不属于本次日期修改。
- 未提交、推送或部署，未修改任何线上数据。此验收环境为内存示例，重启恢复初始 9 月 7 日数据。

### 日终口径补充核对

- 用户确认有效日期 D 表示 D 当天结束时的盘点余额，预测业务边界为 D+1。上传弹窗每次打开默认北京时间昨天；手动选择历史日期后重开，会恢复当时的默认昨天。跨上海午夜、跨年与闰日已覆盖测试。
- 本轮新增默认日期和日终说明后，3 个聚焦前端测试文件共 21 项通过；本轮文件 ESLint、diff 检查和目录边界通过。浏览器已确认 9 月 7 日打开上传弹窗默认 9 月 6 日，修改后重开恢复默认值。既有本地 API 与前端继续运行。
- 后续用户明确授权统一预测计算。计算器、动态库存、供需表、SKU 趋势、全盘矩阵和仓库概览均按各仓库 + SKU 自己的 D 日终基线衔接。D 及以前不再消耗或增加该基线；D+1 起，到货、订单和未接管计划按日期共同推进余额，缺口连续结转。日模型与 ISO 周模型分别回放，先按每个库存桶的 D+1 裁剪剩余计划再展开。
- 同一模型的历史回放与未来预测共用按日期展开的需求，观察日只决定事件属于过去还是未来。ISO 周模型不能在周中重算时再次展开、重复消耗已经计入的本周需求；输出区间只筛选需求发生日，单日查询不能截短整周需求量。
- 不修改真实库存或历史订单/计划。缺失、无效、未来或超过 366 天的库存日期停止给出确定预测；页面显示待确认，正式计算给出缺少基础资料的告警。当前已知计划和在途的历史回放仅是估算，不能当作实际历史收发记录。
- 当前日期相关和趋势/矩阵前端 5 文件 73 项测试通过；公共订单、计划、日期更正、Excel 与历史替代后端 5 文件 66 项测试通过；Stoka 后端构建通过。本次前端文件 ESLint 通过。全 App 验证仍需结合其他任务的在途改动判断，不能把单个任务通过当作整个工作区通过。
- 最终计算器 + 跨入口回归 6 文件 36 项、inspection 24 项、warehouse 11 项通过；独立 reviewer 对最终计算器和跨入口再次运行 4 文件 26 项通过，之前发现的日期、周内边界与负库存问题均已关闭。最终 Stoka 后端 lint/build 通过，前端构建由并行计划/模板任务在合并工作区验证通过。
- 真实 PostgreSQL 16.13 在 `TZ=Asia/Shanghai` 下通过六个入口的日/周模型、客户范围多仓查询、正式分配与原库存不变断言。日模型期初 80、期末 70；周模型期初 80、期末 10；仓库可分配 80、剩余缺口 160；从 9 月 2 日预测的计划可分配总量 120。检查脚本已完成并确认临时容器删除，无 volume 或 bind mount 残留。
- 浏览器已检查默认昨天上传、日终/次日起算/期间回放说明、动态库存与日矩阵 80→70、缺失库存待确认、页面导航和真实退出。最终本地 API 已重启加载修复并保留，所有示例可由上述命令重建；未提交、推送、部署或修改线上数据。
- 统一发布复核将正式计算语义升级为 `inventory-day-end-shared-supply-v3`。旧 `shared-plan-amplification-v2` 批次保留历史并标为过期，派生结果读取不会改写历史；需显式重算或正常业务变更触发新计算后恢复当前结果。`planBaseline.test.ts` 覆盖旧 v2 的读取门禁、审计不变及显式重算。

跨入口固定日期回归：

```bash
npm --workspace ./backend/apps/stoka run test:run -- tests/integration/inventoryProjectionBaseline.test.ts
```

该回归覆盖动态库存、供需表、SKU 趋势、全盘矩阵、仓库概览和正式分配计算；验证 80→70 吨以及未来供给只使用一次，并断言原始库存没有改变。

真实 PostgreSQL 日期和跨入口验证（需要本机 Docker）：

```bash
TZ=Asia/Shanghai NODE_ENV=test env -u DATABASE_URL node --import tsx backend/apps/stoka/scripts/inventory-projection-postgres-check.ts
```

脚本拒绝非 test 环境和已有数据库连接；创建带专属 ownership label 的随机命名 PostgreSQL 16 容器，数据仅用 tmpfs、随机本机端口，不挂载业务目录或 volume。异常和成功退出均按名称与 ownership 精确清理，并确认容器已不存在。除日模型 80→70 外，还验证 ISO 周模型 80→10，以及单日查询不会改变整周需求量。
