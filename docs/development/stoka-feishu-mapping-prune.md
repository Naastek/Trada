# 飞书过期映射自动清理验收

计划和订单中的产品、客户、仓库值映射在成功刷新飞书来源后自动清理。仅当当前同一数据表和字段的完整选项、全部记录均不含某来源值时移除该值映射；仍有选项或记录引用的值保留。读取失败、分页不完整或缺少字段不能作为删除依据。新增来源值仍需手动匹配，不按名称猜测目标。

服务器清理只修改连接映射并记录审计，不删除产品、客户、仓库或业务关系。映射面板打开时刷新已保存来源，成功后清理相同来源的过期本地草稿值，避免草稿恢复旧映射。其它来源、表格、字段的未保存草稿保留。

## 隔离运行

仅使用全新内存数据库和 Mock 飞书，脚本拒绝非 development/test 环境及已配置的 DATABASE_URL。重启恢复固定示例，不连接真实飞书或业务数据库。

```bash
NODE_ENV=development env -u DATABASE_URL node --import tsx backend/apps/stoka/scripts/preview-feishu-mapping-prune.ts
STOKA_DEV_SERVER_URL=http://127.0.0.1:3243 PASSAUTH_DEV_SERVER_URL=http://127.0.0.1:3243 VITE_API_BASE_PATH=/api npm --workspace ./frontend/apps/stoka run dev -- --port 5243 --strictPort
```

打开 <http://127.0.0.1:5243/api/mapping-prune-demo/login>，使用 `mapping-prune-demo` 合成管理员，无需密码。健康接口为 <http://127.0.0.1:3243/api/health>。示例主数据标识前缀为 `PRUNE-`，来源值为 `Mock 产品`、`Mock 客户`、`Mock 仓` 和对应旧值。

通过已登录的本地浏览器请求 `POST /api/mapping-prune-demo/phase/removed` 模拟删除旧选项；关闭并重新打开计划或订单映射，旧项应自动消失，新值映射保留，能够保存。`POST /api/mapping-prune-demo/phase/baseline` 恢复旧选项和示例映射；`POST /api/mapping-prune-demo/phase/failed` 模拟读取失败，此时旧映射必须保留。

这三个测试入口要求本地示例会话，仅存在于显式启动的开发脚本中。分别 Ctrl+C 停止上述两个进程即完成清理，内存数据随 API 退出销毁。

## 回归

```bash
npm --workspace ./frontend/apps/stoka run test:run -- src/feishuBitableDraft.test.ts src/components/FeishuBitablePanel.test.tsx src/components/FeishuBitablePanel.saveState.test.tsx
npm --workspace ./backend/apps/stoka run test:run -- tests/integration/feishuBitableMappingPrune.test.ts
```

本功能复用现有刷新、映射和错误反馈入口，不新增常驻说明或操作按钮。生产数据修正与本功能的代码发布分别验收；本地测试通过不代表已部署。
