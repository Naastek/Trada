# Stoka 矩阵紧急排序与卡片验收

## 行为

- 全盘透视 → 矩阵新增「按紧急程度排序」，再次点击「恢复默认排序」恢复原顺序。排序状态保存在 `matrixSort` URL 参数中，刷新保留，不改动其他筛选和 hash。
- 紧急排序先比较最靠前周期：断供 → 高风险 → 风险 → 待确认 → 没问题；同级继续比较后续周期，全部相同则保留原顺序。后端 warning/risk 使用同一「风险」档。
- 仓库以其中最紧急的 SKU 为准，同仓产品连续展示并使用相同排序规则。缺少预测或在途资料维持待确认，不使用失效的旧风险状态。
- `sort=urgency` 在服务器完整筛选结果上排序后再执行既有 300 行容量限制；发生截断时页面显示数量及筛选入口说明。默认排序和业务预测计算不变。
- 卡片使用每行共享的六条布局轨道：期初、订单、计划、入仓、提示、期末。提示换行或数量为空时，同一行各周期的元素仍对齐。期初增加下方间距，期末靠底；提示优先显示断货，否则显示可撑天数，无圆点。订单/计划减为琥珀色，入仓为无边线的绿色背景。

排序口径说明：如果取整个观察范围的最严重等级，当前高风险/风险的 SKU 也会因后续周期断供统一进入「断供」。本次默认采用从近到远逐周期比较，让当前的紧急差异可以区分。

## 安全本地验收

复用 [供需明细表隔离环境](stoka-supply-demand-table.md#隔离本地环境)，无需密码，只使用进程内 `TABLE-DEMO-` 示例数据，不连接真实数据库或飞书。两个终端分别运行：

```bash
env -u DATABASE_URL NODE_ENV=development node --import tsx backend/apps/stoka/scripts/preview-supply-demand-table.ts
```

```bash
STOKA_DEV_SERVER_URL=http://127.0.0.1:3294 PASSAUTH_DEV_SERVER_URL=http://127.0.0.1:3294 VITE_API_BASE_PATH=/api npm --workspace ./frontend/apps/stoka run dev -- --config vite.supply-demand-preview.config.ts --port 5294 --strictPort
```

- [管理员示例登录](http://127.0.0.1:5294/api/supply-demand-demo/login)；登录后选择「矩阵」。
- [只读示例登录](http://127.0.0.1:5294/api/supply-demand-demo/login?role=readonly)；仅显示其授权客户。
- [矩阵](http://127.0.0.1:5294/?view=full_matrix&subview=matrix)；[API 健康](http://127.0.0.1:3294/api/health)。
- 示例覆盖零库存、断货后恢复、无库存资料、空流量及预计入仓。数据准备随 API 启动执行；重新启动 API 即重置，不产生重复业务记录。
- 清理：在上述两个终端分别 Ctrl+C。API 退出即清除本次内存数据，不删除其他环境数据。

## 本次验证边界

本次共享工作区存在其他任务进行中的飞书 SQL 和录入页面改动，曾导致整个 Stoka 的 lint、类型检查及 inspection 测试失败。因此使用 `/private/tmp/trada-matrix-urgency-isolated`，由当前 HEAD 的归档仅叠加本次矩阵前后端修改完成隔离验证及运行；依赖包来自本机已安装依赖。交付保留该隔离 Stoka 前端 5294 与内存 API 3294。

在隔离目录运行前端构建或开发服务时，加上只读版本查询环境变量，确保页面显示「开发」且不伪造发布版本：

```bash
export GIT_DIR=/Users/junyu/DevProjects/Trada/.git
export GIT_WORK_TREE=/private/tmp/trada-matrix-urgency-isolated
```

这些变量仅用于隔离目录的本次命令，不写入 shell 配置。没有 commit、push 或生产部署；隔离验证不证明其他任务合并后的整工作区已经通过。

聚焦回归：

```bash
npm --workspace ./frontend/apps/stoka run test:run -- src/pages/workbench/FullMatrixPage.test.tsx src/inspectionContext.test.ts src/navigation.test.ts
npm --workspace ./backend/apps/stoka run test:run -- server/modules/inspection/inspectionService.test.ts
node --test frontend/packages/ui/test/progressive-help.test.mjs
```

卡片布局在 1440、1024、768、390、320px 实测同一行高度、提示和期末纵坐标差为 0，文档宽度等于视口宽度；表头和卡片列宽一致，矩阵横向滚动及卡片明细保持可用。前后端 lint/build 和上述聚焦回归按本次隔离范围验证。

最终聚焦回归为前端与导航 75 项、后端 35 项全部通过，文案护栏 3 项通过。真实日矩阵中，首日同为高风险的两仓按后续首次断供先后从「华南、华东」变为「华东、华南」，同仓产品保持连续；刷新保留排序，恢复默认还原原序。只读示例仍只显示授权客户的两个组合，管理员显示三个组合。没有改动权限或业务数据。

文案分类：「按紧急程度排序／恢复默认排序」是当前动作，直接显示；截断数量和范围是影响判断的当前状态，仅截断时显示；风险/可撑提示为当前业务状态，保留在卡片；详细排序规则进入本验收说明，不新增常驻教学段落。
