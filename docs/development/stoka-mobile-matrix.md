# Stoka 手机矩阵

手机宽度（≤767px）使用精简矩阵：仓库与产品固定在左侧 86px 列，去掉仓库图标与重复库存；筛选放在表格上方。周列默认 86px，可横向滚动。375/390px 常规数值可完整显示三周，320/360px 显示两周多；大数值会增加周列宽度，以保留完整精度和单行阅读。768px 起保留完整卡片。

手机日期筛选并排显示，周/日、只看风险、紧急优先组成第二行；紧急优先通过选中态表示开启，点击恢复默认排序。两行保留 44px 触控高度，日期字段保持 16px 字号。

格子显示期末余量、风险与可撑天数，点击沿用单元格收支明细抽屉。缺失预测继续显示待确认；已有日终实绩仍显示其数值，并明确预测待确认。筛选与刷新定位沿用现有 URL 状态。

文案分类：期末余量及吨是当前事实和单位，直接显示；风险与预测缺失是当前状态，直接显示；四档风险口径进入共享“状态说明”帮助入口，支持触屏和 Escape；收支及来源记录通过原明细按需查看。

## 隔离复现

从仓库根目录分别启动两个终端：

```bash
NODE_ENV=development env -u DATABASE_URL node --import tsx backend/apps/stoka/scripts/preview-plan-scenario.ts
STOKA_DEV_SERVER_URL=http://127.0.0.1:3186 PASSAUTH_DEV_SERVER_URL=http://127.0.0.1:3186 npm --workspace ./frontend/apps/stoka run dev -- --port 5186 --strictPort
```

启动后访问 `http://127.0.0.1:5186/api/scenario-demo/login`，只读身份追加 `?role=reader`，无需密码。此服务只使用 pg-mem，SCENARIO 示例随启动建立，停止 API 即清理。没有库存快照时显示真实空态，不冒充完整矩阵数据。

移动各风险状态、日终实绩和抽屉使用 `FullMatrixPage.test.tsx` 的合成响应回归；本次浏览器另外以任务私有 `MATRIX-DEMO` 路由 fixture 覆盖长名称、大数值、三周、横滑固定列、明细错误、筛选和刷新。路由 fixture 只证明前端呈现，不代表生产业务数据验收。

```bash
npm --workspace ./frontend/apps/stoka run test:run -- src/pages/workbench/FullMatrixPage.test.tsx
```

验收后停止本次创建的两个服务及专用浏览器会话，保留其他任务的服务。
