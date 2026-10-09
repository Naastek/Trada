# Stoka 冗余清理与性能专项

记录日期：2026-09-29。本文是本轮执行证据和后续建议；当前领域规则以 [Stoka 规则](../domain/stoka-rules.md)为准。

## 交付状态

| 范围 | 状态 |
|---|---|
| Stoka 无调用模块清理、测试备份隔离、精确 SKU 分配优化 | 独立工作区实现、本地验证和独立复核完成；未提交、推送或部署 |
| 共享主机备份维护工具 | 已获得单独授权，安装并完成一次真实 v3 日备份；不包含 Stoka 业务代码发布 |
| FormDesk 证据去重、批量写入、时间索引、字体共用分发、依赖替换 | 评估建议，未实施 |
| 历史 Stoka 测试备份及服务器 Trada 历史备份 | 保留；没有把扫描结果直接变成删除动作 |

源码基线：`ebb8df5fbbaf72dabe5e11128bef2540596a7ecd`。验证针对该基线加本轮工作区修改，不代表该提交本身已包含修复。其它任务的 Label 草稿保持原样。

## 已实现范围

- 删除只由自身测试引用的 `substitutionPlanner` 及测试，正式分配仍走 [exactSkuAllocation.ts](../../backend/apps/stoka/server/modules/calculation/exactSkuAllocation.ts)。同仓同 SKU 约束保持不变。
- 删除无调用的 `customerPlanTemplateService`、`bulkInput` 和旧 `FeishuInventorySyncModal`（含 CSS/测试）。当前浮动同步入口继续使用。
- seed 停止生成退役分摊模板；已有表、历史行和迁移标记保留，旧模板及手工录入接口继续返回 410。
- 测试实例注入独立系统临时备份目录，在服务关闭后清理；生产备份目录和业务备份策略不变。失败清理会报告实际目录。
- 精确 SKU 算法改为组内追加、一次稳定排序和耗尽供给游标，避免反复复制、筛选和排序。日期/来源顺序、6 位数量精度、阈值与输入不变性保留。

删除的 7 个文件合计约 1,288 行，属于维护成本下降；代码行数本身不作为运行时提速证据。

## 单函数基准

Node 26.8.2，合成输入，两次预热、六次计时取中位数；每组比较旧函数与新函数的完整输出，另有 200 组确定性随机对照。原始脚本与输入构造保存在仓库外私有审计归档。

| 供给 / 需求 / 仓库-SKU 分组 | 原版本 | 新版本 | 倍率 |
|---|---:|---:|---:|
| 100 / 100 / 1 | 0.46 ms | 0.17 ms | 2.71 |
| 250 / 250 / 1 | 2.04 ms | 0.32 ms | 6.38 |
| 500 / 500 / 1 | 8.54 ms | 0.64 ms | 13.34 |
| 1,000 / 1,000 / 1 | 34.79 ms | 1.27 ms | 27.39 |
| 1,000 / 1,000 / 10 | 3.81 ms | 1.27 ms | 3.00 |

测量不含数据库读取、鉴权、完整计算和网络传输，不是线上请求或页面提速倍率。复核语义可运行：

```bash
npm --workspace ./backend/apps/stoka run test:run -- server/modules/calculation/exactSkuAllocation.test.ts server/modules/calculation/calculationEngine.test.ts server/modules/calculation/effectiveInventoryBaseline.test.ts
npm --workspace ./backend/apps/stoka run test:run -- tests/integration/seed.test.ts tests/integration/backup.test.ts tests/integration/planAnalysisBackup.test.ts
```

## 验证与验收

- 备份集成 93 项、seed 20 项、计划分析备份 1 项、计算相关 23 项、前端浮动同步与导航 24 项通过。
- Stoka 前后端 lint/build、共享包构建、边界检查、3 项渐进帮助护栏和 diff 空白检查通过；独立代码复核无阻断项。
- 合成 pg-mem 与飞书 fixture 的 HTTP/浏览器验收通过：匿名 401、模拟登录、计划订单同步、重新计算、旧入口 410、更新后再次同步和计划订单页面。
- 真实飞书、真实 PostgreSQL 性能与 Folio 联动未验收。隔离环境没有 Folio 服务，其 deletion-notices 请求 502 是已记录缺口。
- 当时自建 API、前端和浏览器会话已关闭；没有写真实业务数据库。以下是复现方式，地址不表示当前服务仍运行。

在仓库根目录安装依赖并运行 `npm run build:packages` 后，分别在两个终端执行：

```bash
env -u DATABASE_URL NODE_ENV=development BACKUP_DIR="$PWD/.codex-local/acceptance/backups" node --import tsx backend/apps/stoka/scripts/preview-feishu-order-identity.ts
```

```bash
STOKA_DEV_SERVER_URL=http://127.0.0.1:3198 npm --workspace ./frontend/apps/stoka run dev -- --port 5198 --strictPort
```

打开 `http://127.0.0.1:5198/api/order-identity-demo/login`，使用脚本内置模拟身份，无需真实密码。合成数据由 fixture 自动准备；停止两个进程即释放内存数据。清理只针对本次启动的进程和专属测试目录，保留其它任务资源。

## 后续优化的验收条件

| 建议 | 先取得的证据 | 必须保留的条件 |
|---|---|---|
| FormDesk 按内容哈希保存签章资产引用 | 新写入体积、读取耗时、重复率与迁移成本 | 旧证据可读、身份/权限/审计、原始字节及 PDF 哈希；历史迁移另行计划 |
| coverage cell 有界批量写入 | 每次真实刷新行数、SQL 次数、事务耗时 | ID、外层事务、错误回滚；历史总行数不代表单次写入量 |
| 事件日期及需求 ID 索引 | 代表性本地数据的整次计算 profile | 输出完整等价与确定性 |
| 共享版本化字体资源 | 内容重复、首次/跨应用实际请求和缓存命中 | 全部 manifest 运行应用与切换器视觉、CSP、缓存和回滚 |
| 依赖裁剪或替换 | 浏览器传输、镜像层和实际热点 | 不用 node_modules 目录大小推断用户性能；已有 ECharts 按需导入、多阶段构建和 omit=dev 保留 |

当前没有证据支持通过更换数据库、ORM 或引入新的预测模型获得稳定收益。先优化已测量的重复计算、数据存储和往返次数。

共享备份覆盖、保留和维护入口见[备份运维说明](../../trada/docs/ops/backup-maintenance.md)。完整安装哈希、服务器资源清单和原始回执只保存在共享服务器信息目录，不进入本仓库。

## 文档核对发现的发布限制

补齐文档时发现 Label 后端的按应用维护门禁尚未接入，当前 CLI 接受技术键并不证明整条 `app` 发布链路可用；Label 前端仍可按 `frontend` 模式判定。此次只修正文档，未修改发布工具。具体限制以[按范围发布](../../trada/docs/ops/scoped-release.md)为准。

后续同轮补齐：Label 维护适配及 manifest 驱动的覆盖门禁已在本地实现，新增应用缺项、每日覆盖声明与已安装工具版本不匹配均会阻止发布。此记录不表示工具已发布；当前规则见[备份维护与保留](../../trada/docs/ops/backup-maintenance.md)。
