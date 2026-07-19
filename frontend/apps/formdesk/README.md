# FormDesk 制单台 1.0

独立的轻量制单工具。FormDesk 只保留 `admin`（管理员）和 `user`（普通用户）两种本地角色；PassAuth 平台管理员始终按 FormDesk 管理员生效，不能被本地角色或权限覆盖降级。普通用户共用后台资料库，并通过客户授权控制可见范围：

- 制单台：新单录入、原文识别、双 A4 预览、一次导出提货单和送货单 PDF
- 左侧资料导航：客户、主体、上游、产品、合同、仓库、签章
- 账号：当前登录账号的 FormDesk 角色、客户权限查看，以及本账号签名维护

1.0 不保存正式单据历史，不提供重打、补签章、统计、合同、库存或审计协作功能。
客户资料新增在 FormDesk 完成，普通用户新增的客户默认只授权给创建人，管理员可在客户页查看和调配负责用户；同名客户会提示已存在，需要找管理员开通权限。共享账号创建、账号状态、密码修改或重置、FormDesk 最小 profile 初始化和显示名同步统一在 PassAuth 完成；PassAuth 通过 FormDesk 内部接口读取和调整同一份客户权限，不单独保存客户归属。

## 本地运行

```bash
npm --workspace ./backend/apps/formdesk run dev
npm --workspace ./frontend/apps/formdesk run dev
```

- 前端：http://127.0.0.1:5174
- 后端：http://127.0.0.1:8791
- 初始管理员账号和密码只保存在本地私有配置或部署流程中，不写入版本文档。

## 服务器访问上下文

Server access is shared at the Trada project level.
Use local-only details in `/Users/junyu/DevProjects/SC Server Info/tencent cloud 1/server-access.md`.
Do not duplicate SSH passwords or private keys inside app folders.

运行时数据仍按应用隔离：FormDesk 的服务、SQLite 数据、日志、备份、签章和客户权限只属于 FormDesk，不与 Stoka 或未来 platform auth 数据混用。

## 配置

前端默认通过 Vite dev proxy 请求 FormDesk API。服务端配置位于 `backend/apps/formdesk/.env.example`。

## 验证

```bash
npm --workspace ./frontend/apps/formdesk run test:run
npm --workspace ./frontend/apps/formdesk run lint
npm --workspace ./frontend/apps/formdesk run build
```
