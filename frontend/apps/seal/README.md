# Seal 用印归档

Seal 是 Trada 平台下的用印归档应用。飞书审批通过后，附件会按申请人汇总到 Seal，用户只能使用流程指定且属于对应公司文件夹的印章，可重复盖章或添加骑缝章；正式归档后才能下载最终 PDF。

用户可在印章库分别绑定多个飞书租户。每个租户独立绑定，但审批任务汇总到同一个 Seal 账号。飞书导入任务不提供自定义上传、替换附件或修改申请信息入口；印章库仍由 Seal 管理员维护。

Seal 管理员可通过左侧“飞书集成”页面维护审批控件 ID、公司主体与 Seal 文件夹、每个公司下的印章选项与实体印章，以及每个飞书租户内的飞书用户与 Trada 用户匹配。该页面由 Seal 本地 `page.feishu.manage` 权限控制，默认只授予 Seal 管理员。

## 本地运行

```bash
npm --workspace ./backend/apps/seal run dev
npm --workspace ./frontend/apps/seal run dev
```

- 前端：http://127.0.0.1:5177
- 后端：http://127.0.0.1:8792

运行时数据按应用隔离：Seal 的合同文件、截图、签章资产、归档 PDF、搜索索引和审计日志只属于 Seal，不写入 PassAuth、FormDesk 或 Stoka。

## 验证

```bash
npm --workspace ./frontend/apps/seal run test:run
npm --workspace ./frontend/apps/seal run lint
npm --workspace ./frontend/apps/seal run build
```
