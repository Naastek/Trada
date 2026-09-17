# Stoka 手机端工具区

手机端工具区分为轻量状态行与操作行：状态行显示「后端读取」「飞书拉取」并将同步图标置于右侧；操作行保留计划放大、当前口径及「更多」通知入口，未读数继续直接显示。按钮至少保留 44px 触屏高度，窄屏异常信息允许换行；桌面继续使用图标状态与完整口径名称。

时间来源、进行中与失败状态属于当前事实，直接展示；按钮名称属于操作入口；完整时间含义沿用点击/聚焦可查看的共享说明。呈现规则见 [UI 规范](../../trada/docs/ui/trada-ui-design-system.md)。

共享 `DeletionNoticeCenter.mobileTrigger` 只为同一通知按钮提供可选移动标签与图标。Stoka 配置「更多」，Folio 等调用方不配置时仍显示原铃铛；未读数、身份隔离、轮询、权限和恢复回调保持单一生命周期。不新增共享业务规则，移除任一应用不需要改另一个调用方。

## 本地复现

使用现有 [隔离示例服务](../../backend/apps/stoka/scripts/preview-plan-scenario.ts)，分别启动：

```sh
NODE_ENV=development env -u DATABASE_URL node --import tsx backend/apps/stoka/scripts/preview-plan-scenario.ts
STOKA_DEV_SERVER_URL=http://127.0.0.1:3186 PASSAUTH_DEV_SERVER_URL=http://127.0.0.1:3186 npm --workspace ./frontend/apps/stoka run dev -- --port 5186 --strictPort
```

启动后管理员入口为 <http://127.0.0.1:5186/api/scenario-demo/login>，只读入口追加 `?role=reader`，无需密码。示例 ID 前缀为 `SCENARIO-`，数据只在 pg-mem 内存数据库中；停止 API 即清理，重启重建，不连接正式数据库或飞书。验收完成后停止本次创建的两个进程。

检查 320/360/390/430/768/1023px 与桌面 1280px：状态、同步、计划放大、口径、通知未读、通知错误和重试、只读无同步按钮，以及弹层在屏幕内、Escape 关闭。此示例未配置正式飞书，实际同步应如实提示缺少配置；同步成功路径由既有组件测试覆盖。跨应用兼容检查使用八应用实际 CSS 与默认通知组件，不能据此声称通过八应用完整业务流程。
