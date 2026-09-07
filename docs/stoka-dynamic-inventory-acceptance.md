# Stoka 动态库存本地验收

此验收环境只使用新的 pg-mem 内存数据库和 Mock 飞书客户端。它拒绝 `development` / `test` 以外的环境，也会在 `DATABASE_URL` 已设置时拒绝启动；不会读取真实库存、计划、订单、到货或飞书数据。

在仓库根目录以两个终端运行：

```bash
NODE_ENV=development env -u DATABASE_URL node --import tsx backend/apps/stoka/scripts/preview-dynamic-inventory.ts
STOKA_DEV_SERVER_URL=http://127.0.0.1:3237 PASSAUTH_DEV_SERVER_URL=http://127.0.0.1:3237 VITE_API_BASE_PATH=/api npm --workspace ./frontend/apps/stoka run dev -- --port 5237 --strictPort
```

API 健康检查是 <http://127.0.0.1:3237/api/health>。动态库存接口为 `GET /api/inspection/dynamic-inventory?productId=DYNAMIC-SKU-001&days=30&planModel=daily_linear`。

打开下列前端地址登录；所有登录入口都只在此 fixture 进程中签发 httpOnly cookie，无密码。

| 身份 | 地址 | 预期 |
| --- | --- | --- |
| 管理员 | <http://127.0.0.1:5237/api/dynamic-inventory-demo/login> | 可查看完整三仓、30/60/90 天及两个计划模型。 |
| 受限客户查看者 | <http://127.0.0.1:5237/api/dynamic-inventory-demo/login?role=reader> | 只见客户甲相关的需求；接口返回范围受限提示，不能把结果当作整仓完整库存。 |
| 仅库存权限账号 | <http://127.0.0.1:5237/api/dynamic-inventory-demo/login?role=inventory-only> | 有库存录入权限但没有 SKU 时间线权限，动态库存接口应返回 403。 |

演示数据全部以 `DYNAMIC-` 前缀标识：一个 SKU、三个港口仓、四笔未来和一笔已过日期的 `posted` 订单、三条计划拆分和当前周到货快照。华东仓库存有效日期为今天，日终盘点可用基准为 24 吨（实盘总量 34 吨减已分配 6 吨、冻结 4 吨）；今天不再计算需求，次日起订单和计划会造成周中缺货，当前周快照中的周日 40 吨入仓使余额恢复；华北仓的库存有效日期为两天前，可用基准 16 吨，减去昨天的 1.6 吨订单后，今天预计期初为 14.4 吨；页面将解释这段估算；华南仓刻意没有库存事实，必须显示“待确认”，而不是零库存。到货只来自当前周度快照的周日行。

无需监听端口即可检查 fixture 基线：

```bash
NODE_ENV=development env -u DATABASE_URL node --import tsx backend/apps/stoka/scripts/preview-dynamic-inventory.ts --verify-fixture
```

该验证不启动 HTTP 监听器。验收结束后分别在 API 和前端终端按 Ctrl+C；API 进程退出时 pg-mem 内存数据库随之销毁，重启恢复同一基线，不会累积或修改任何用户数据。

## 页面验收入口

管理员登录后默认打开“库存与在途 → 动态库存”。先核对华东仓今天显示“日终盘点可用基准”，当日期初留空、当天需求不重复扣减，预测起算日为明天。拖动日期或通过日历选日，检查各仓表、曲线游标和来源明细同时更新；切换日表/周表，再刷新页面验证定位。周日到货后华东余量恢复，但周表仍显示周内缺口。选择华北仓，核对旧库存有效日到今天的估算解释；选择华南仓，核对未知库存没有被当作零。

30/60/90 天均从服务器北京时间业务日开始。使用同一份当前输入推演，改变显示日期不会重新起算；计划保持当前已保存的周线性或日线性设置。截图与浏览器日志为本地验证产物，不进入提交。

## 本次验证记录（2026-09-07）

- 动态库存服务测试 15 项通过，权限路由测试 3 项通过；前端动态库存、库存页面与控制器测试 30 项通过。Stoka 前后端构建及 lint 通过；前端 lint 存在本功能之外的既有警告。
- 独立复审检查日终盘点、D+1 起算、各仓不同基准、缺失在途、订单接管计划与周内缺口，无阻塞。
- 本地浏览器验证管理员登录、受限客户不泄漏客户乙、仅库存账号无动态入口且 API 返回 403、退出和重新登录。
- 实际检查日期滑轨无重复请求、日历选日、日/周表、30/90 天切换、刷新定位、日终基准 24 吨、旧日期回放 16−1.6=14.4 吨、周日恢复 34 吨但保留周中缺口、缺库存显示待确认；1440/768/390/320px 下页面无横向溢出。
- 验收数据为 pg-mem 中的合成数据；未连接生产数据库或执行生产部署。
- DATE 读取在 SQL 中固定为 `YYYY-MM-DD` 文本，回归模拟上海午夜被驱动解码为前一 UTC 日的情况，锁定库存日、快照日和入仓日不偏移；已被订单完全接管的计划不再因裁剪观察区间而重新产生计划需求，日线性与周线性均有回归。
- 独立 PostgreSQL 16.13、`TZ=Asia/Shanghai` 的完整跨入口复验已通过：9 月 1 日有效日期保持原值；动态库存、供需表、趋势与矩阵在 9 月 7 日日线性模型下均为期初 80 吨、日末 70 吨，周线性模型下均为期初 80 吨、日末 10 吨；仓库分配与正式计算口径一致，原始实盘数据保持不变。此前其它入口的查询参数阻塞已解决，临时容器与数据库已清理。可重复脚本为 `backend/apps/stoka/scripts/inventory-projection-postgres-check.ts`：

  ```bash
  TZ=Asia/Shanghai NODE_ENV=test env -u DATABASE_URL node --import tsx backend/apps/stoka/scripts/inventory-projection-postgres-check.ts
  ```
