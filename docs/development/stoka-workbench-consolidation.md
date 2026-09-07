# Stoka 工作台合并验收

本轮仅交付本地工作区改动，未提交、push 或生产部署。

## 页面与边界

- 全盘透视包含总览、矩阵、供需明细表、补货处理。原 `view=shortage_worklist` 进入补货处理，原 `subview=warehouse_pool` 进入总览；刷新与下钻上下文继续保留。
- 总览默认本月，周期选择靠右。仓库库存与需求收进总览，移除重复产品池风险摘要、默认展开的处理建议和独立 90 天查询条件。库存历史、客户需求与有权限的 SKU 时间线保留。
- 库存预测窗口从今天或所选未来起点开始，到所选周期结束；已结束周期不以当前库存回算历史。切换周期立即屏蔽旧结果，晚到响应不能覆盖新查询。
- 补货读写权限保持原键。只有队列权限不开放其它视角，也不加载全盘透视专属数据；只有全盘透视权限不请求队列。读取错误不显示无风险或无待补结论。
- 工具条仍使用共享浮动组件，仅在 Stoka 调用处采用较轻的阴影 token，不改变共享层级或其它应用的阴影。

## 本地环境

沿用 [供需明细表的隔离进程内环境](stoka-supply-demand-table.md#隔离本地环境)，不连接生产、预发或现有业务数据库。分别启动：

```bash
env -u DATABASE_URL NODE_ENV=development node --import tsx backend/apps/stoka/scripts/preview-supply-demand-table.ts
STOKA_DEV_SERVER_URL=http://127.0.0.1:3294 PASSAUTH_DEV_SERVER_URL=http://127.0.0.1:3294 VITE_API_BASE_PATH=/api npm --workspace ./frontend/apps/stoka run dev -- --config vite.supply-demand-preview.config.ts --port 5294 --strictPort
```

首次生成总览及补货示例计算结果（只允许固定本地地址，核对 TABLE-DEMO 身份，已有有效结果时不重算）：

```bash
node --input-type=module <<'JS'
const base = 'http://127.0.0.1:3294';
const login = await fetch(`${base}/api/supply-demand-demo/login`, { redirect: 'manual' });
const cookie = login.headers.get('set-cookie')?.split(';')[0];
if (login.status !== 302 || !cookie?.startsWith('stoka_supply_demand_table_demo=')) throw new Error('不是隔离示例环境');
const headers = { Cookie: cookie, 'Content-Type': 'application/json' };
const me = await (await fetch(`${base}/api/auth/me`, { headers })).json();
if (me.account?.id !== 'TABLE-DEMO-AUTH-ADMIN') throw new Error('示例身份不匹配');
const overview = await fetch(`${base}/api/coverage/overview?lens=warehouse_product&planModel=iso_week_linear`, { headers });
if (overview.status === 409) {
  const result = await fetch(`${base}/api/calculation/run`, { method: 'POST', headers, body: '{}' });
  if (!result.ok) throw new Error(`示例计算失败：${result.status}`);
} else if (!overview.ok) throw new Error(`示例读取失败：${overview.status}`);
console.log('TABLE-DEMO 总览与补货示例已就绪');
JS
```

- [管理员入口](http://127.0.0.1:5294/api/supply-demand-demo/login)，无需密码，登录后选“总览”或“补货处理”。
- [受限只读入口](http://127.0.0.1:5294/api/supply-demand-demo/login?role=readonly)，只显示获准客户数据。
- [总览](http://127.0.0.1:5294/?view=full_matrix&subview=overview)、[补货处理](http://127.0.0.1:5294/?view=full_matrix&subview=shortage_processing)。
- 示例标识为 `TABLE-DEMO-`。示例包含可用库存、冻结/分配、零库存、资料缺失、未来需求与到货；资料缺失仍显示待确认。
- 重置：仅停止本次 API 并重新执行启动及准备命令。清理：停止本次两个服务进程；全部示例数据随 API 退出释放，不删除任何业务文件或容器。

## 验证与文案

聚焦回归覆盖总览月份、日期联动、权限隔离、旧链接、首帧旧数据隐藏、异步历史与阴影级联。浏览器检查月份切换及刷新、库存历史、补货页签、旧链接与五档宽度；这不是生产环境验证。

2026-09-07 本地验收：Stoka 前端完整测试 82 个文件、717 项通过，lint 无错误（另有两处已有未使用变量警告），构建、严格目录边界和文案护栏通过。浏览器实际检查了补货负责人/状态保存及刷新、下钻后刷新与返回、受限账号的数据和编辑权限、退出登录，以及 320/390/768/1024/1440px 页面无横向溢出。前端与 API 健康检查正常，任务专用浏览器验收会话关闭后保留两个服务供验收。

“补货处理”“仓库库存与需求”属于当前操作入口和表格标题，直接显示；具体预测窗口及读取错误属于当前事实，直接显示。库存与替代关系解释放在表头帮助中；重复产品池摘要及独立查询说明删除。完整操作说明留在使用帮助。
