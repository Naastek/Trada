# Stoka 计划与订单表格验收

范围为 Stoka 已保存计划、历史计划和客户订单记录。页面复用现有 `TableSystem`、列筛选及多排序组件；本次不修改共享组件、数据库结构或生产 seed。计划达成率使用已获授权的完整订单列表，只做展示计算，不修改库存、计划、订单及审计记录。

## 隔离运行

在仓库根目录用两个终端分别运行：

```bash
NODE_ENV=development env -u DATABASE_URL node --import tsx backend/apps/stoka/scripts/preview-plan-scenario.ts --plan-order-tables
STOKA_DEV_SERVER_URL=http://127.0.0.1:3186 PASSAUTH_DEV_SERVER_URL=http://127.0.0.1:3186 npm --workspace ./frontend/apps/stoka run dev -- --port 5186 --strictPort
```

脚本显式限制 development/test，使用每次启动新建的内存数据库与 Mock 飞书，不访问真实数据库或飞书。端口被占用时先确认进程归属，不停止其它任务服务。退出 API 进程即清理全部示例数据；重启恢复初始记录，不累积重复数据。前端单独 Ctrl+C 关闭。

访问入口：

- 管理员：<http://127.0.0.1:5186/api/scenario-demo/login>，`scenario-demo`。
- 计划和订单只读：<http://127.0.0.1:5186/api/scenario-demo/login?role=reader>，`scenario-reader`。
- 仅计划查看：<http://127.0.0.1:5186/api/scenario-demo/login?role=plans>，`scenario-plans`。

这些入口只存在于显式启动的本地示例脚本，通过临时 httpOnly cookie 登录，无需密码；令牌只驻内存，不输出或写入浏览器持久存储。

## 可重复数据与检查

- `SCENARIO-` 为示例客户、SKU 与大仓标识；日期相对于启动时的当月和上月生成。当前月含多仓计划和不同日期的订单；上月客户甲原始计划为 150 吨，两个仓库分别为 100 吨、50 吨。
- 上月 `TABLES-HISTORY-A1`、`TABLES-HISTORY-A2` 是同日同仓的独立 Mock 飞书订单，各 46 吨，合计 92 吨；另一仓订单 60 吨。各仓达成率应为 92%、120%，整体 152/150 = 101.3%。筛选第二仓后为 60/50 = 120%。
- 客户乙的 `TABLES-ZERO-PLAN` 为原始数量 0 的上月计划，应显示“无计划基数”。
- 打开历史计划，验证月份、产品、大仓及数值筛选，改变排序后各行客户/计划归属仍清楚；刷新保留条件，清除条件不影响客户范围和其它 URL 状态。
- 订单记录验证日期、SKU、大仓、状态及数字筛选，多列排序和表底合计；同日同仓的两笔订单必须保持两行。
- 进入批量操作，筛选仓库后仅选择当前可见记录；计划按唯一计划 ID 选择，不按拆分行重复。订单编辑中先保存或取消，再调整筛选排序。
- 只读账号可筛选排序但没有编辑/批量写入；仅计划账号不请求订单接口，达成率显示需要订单查看权限。订单覆盖未知不能显示成正常或零缺口。
- 桌面和窄屏验证列头浮层不被表格裁切、条件可操作、表格在自己的视口横向滚动。

## 自动验证

```bash
npm --workspace ./frontend/apps/stoka run test:run -- src/pages/entry/planAchievement.test.ts src/planTableControls.test.ts src/orderTableControls.test.ts src/hooks/useAppData.test.tsx src/pages/entry/DemandPage.test.tsx src/pages/entry/DemandOrderPage.test.tsx src/pages/entry/OutboundRegistrationPage.test.tsx src/pages/entry/OrderEntrySection.test.tsx
npm --workspace ./frontend/apps/stoka run lint
npm --workspace ./frontend/apps/stoka run build
```

API 示例来自实际 `createApp` 与应用服务，数据库适配器为 `pg-mem`；该验收不能替代生产 PostgreSQL 或线上发布证明。本次没有生产数据修改或数据库迁移。
