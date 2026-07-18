# Seal 用印归档

Seal 是 Trada 平台下的用印归档应用。飞书审批通过后，附件会按申请人汇总到 Seal，用户只能使用流程指定且属于对应公司文件夹的印章，可重复盖章或添加骑缝章；正式归档后才能下载最终 PDF。

用户可在印章库分别绑定多个飞书租户。每个租户独立绑定，但审批任务汇总到同一个 Seal 账号。飞书导入任务不提供自定义上传、替换附件或修改申请信息入口；印章库仍由 Seal 管理员维护。

Seal 管理员可通过左侧“飞书集成”页面显式新增每个飞书租户的 App ID、App Secret、Verification Token、审批 Code 和回调地址，并维护审批控件 ID、公司主体与 Seal 文件夹、每个公司下的印章选项与实体印章，以及每个飞书租户内的飞书用户与 Trada 用户匹配。密钥加密保存且不会回显。飞书集成、印章库和归档入口对所有 Seal 用户可见，但只有 Seal 管理员可以进入；非管理员看到禁用入口。飞书配置保存成功后会显示明确的成功弹窗。

飞书集成首页显示已配置连接数量；没有连接时从 `0` 开始，通过“新建连接”弹窗完成基础凭据验证，并在同一弹窗继续配置附件等审批字段、公司印章和飞书用户 ID 与 Trada 用户的对应关系。

生产模式中，收件箱只展示当前用户通过飞书审批推送的待办；只有这些待办可以进入工作台。用户可在二次确认后彻底删除自己不再需要的未归档待办，记录、合同文件、预览和用印图层会一并清除并写入审计日志。已完成记录和过去的手工记录统一进入“归档”只读查看，不会迁移或删除原数据。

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
