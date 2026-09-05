# Richer 本地验收说明

2026-09-05。本次已在本地实现和验收，没有提交、推送或部署。

## 访问

- 应用：http://127.0.0.1:15170/trada/richer/
- 登录：http://127.0.0.1:15170/trada/login?next=/trada/richer/
- 运行中：Richer 前后端、PassAuth 前后端和本地同源 gateway。
- 示例账号：`richer-ux-demo-finance`（财务）、`richer-ux-demo-sales`（销售）。随机密码仅在 `/private/tmp/richer-ux-demo/passauth/credentials.json`，不写入仓库。
- 合成数据统一标识：`RICHER-UX-DEMO`。财务账号的“我的草稿”中保留 `RICHER-DEMO-DRAFT-CONTINUE`，带一份已保存 PDF；可继续填写或刷新验证恢复。

## 可直接操作的路径

1. 经营看板，选择 2026-09 / CNY / 已核实业务利润 / 业务组：两条全宽比较中，零售销售额 4,680、利润 220；餐饮销售额 3,000、利润 240。未核实亏损业务不纳入实际口径。
2. 改为“已执行预估”：可以看到 -370 的亏损业务，利润条保留零轴与负方向。
3. 点击业务组，再点具体业务：进入业务地图，左侧保留客户集团树。五个页签包含本业务的合同、订单、费用、对账和附件直接操作。
4. “我的草稿”继续填写 `RICHER-DEMO-DRAFT-CONTINUE`。尚未填齐的字段允许保存；已保存附件可预览、下载，并在刷新或重新登录后恢复。
5. 切换销售账号：看不到财务私有草稿，也不能确认或重开财务对账。

已验证真实浏览器登录/退出、草稿恢复、一次模拟上传失败后原处重试、框架合同原子提交、正式附件预览下载，以及 390/900/1440 px 布局。下载文件与上传字节一致。真实 AI 识别服务未配置，未作模型调用联调。

## 验证

前后端测试、lint、构建均通过。22 项 Postgres 用例已在专用 `richer_test_ux` 实际运行通过；另有 32 项覆盖七应用的共享入口、会话、导航、上传和滚动条护栏通过。前端最终构建有 605.86 kB 主包大小提示，不影响运行。

当前工作区的截图与细项核验在 [design-qa.md](../../output/richer-redesign/design-qa.md)。产品和数据边界见 [改造说明](RICHER_WORKSPACE_REDESIGN_PLAN.md)。

## 数据准备与清理

只在已经配置好的专用本地环境运行；脚本有 development/test、数据库名称、用户与本机端口守卫，不覆盖已存在的演示基础数据：

```bash
NODE_ENV=development RICHER_UX_DEMO_WRITE=yes \
  node --import tsx backend/apps/richer/scripts/preview-workspace-redesign.ts
```

详细前置条件与显式重置方式见 [fixture 指南](../../backend/apps/richer/scripts/preview-workspace-redesign.md)。当前已有验收数据，无需重建。

启动/检查：

```bash
node /private/tmp/richer-ux-demo/start-services.mjs
node /private/tmp/richer-ux-demo/verify-services.mjs
```

停止本任务 Web/API/gateway（保留数据库）：

```bash
node /private/tmp/richer-ux-demo/stop-services.mjs
```

数据仅属于临时容器 `richer-ux-demo-01a06f3b-memory`；其数据库使用 tmpfs，停止容器会清空演示数据。确认不再需要本地草稿后，才按私有 `/private/tmp/richer-ux-demo/ACCEPTANCE.md` 清理本任务临时目录和容器。不要清理其他会话或项目资源。
