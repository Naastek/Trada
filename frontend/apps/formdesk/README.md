# FormDesk 制单台 1.0

独立的轻量制单工具。FormDesk 只保留 `admin`（管理员）和 `user`（普通用户）两种本地角色；PassAuth 平台管理员始终按 FormDesk 管理员生效，不能被本地角色或权限覆盖降级。普通用户共用后台资料库，并通过客户授权控制可见范围：

- 制单台：新单录入、原文识别、双 A4 预览、一次导出提货单和送货单 PDF
- 左侧资料导航：往来主体、我方主体、上游主体、产品、合同、仓库、签章
- 账号：当前登录账号的 FormDesk 角色、客户权限查看，以及本账号签名维护

签章页先展示已有素材；点击「新增签章」或某条素材的编辑操作后，在列表下方打开编辑区，保存成功或取消后关闭。默认参数预览按提货单、送货单分别查看，「适合窗口」同时按可用宽高缩放，固定比例允许在预览区内滚动；普通制单预览和导出仍保持双单结构。

1.0 不保存正式单据历史，不提供重打、补签章、统计、合同、库存或审计协作功能。
往来主体、我方主体、上游主体、产品和仓库属于共同资料，在 Folio 新增/编辑，正常同步后自动进入 FormDesk，无需重复建档、选用或激活。飞书只接收单向备份。客户使用包含往来主体用途和客户标签的 FE，供应商按供应商标签接入，我方主体按用途接入；FG 集团不是具体客户。产品无规格时同步产品，有规格时分别同步有效 SKU。既有集团关系保留但不进入新制单客户候选，不自动改绑公司。

自动接入以稳定 Folio ID 幂等创建或复用本地身份，不按名称合并。管理员只需维护客户负责用户、默认抬头、产品内部别称/制单单位/合同要求、仓库服务客户等应用业务配置；资料接入不自动授予普通用户使用权限。共同仓库无需预先指定服务客户即可进入共同目录。制单匹配优先使用明确服务客户的仓库，其次通过 Folio 的主体所属集团查找同集团仓库；唯一匹配自动带出，同名多仓需手选，不授予其他客户、合同、导出或签章权限。未关联的历史资料仍可通过受控入口核对明确身份，已有本地 ID、业务配置、仓库/合同关系和历史单据保持不变。

制单可先粘贴识别，再确认客户与提货/送货抬头。集团词只作为具体客户候选范围，不作为单据客户；无明确公司时不按名称首条预选。客户切换会重新匹配各车收货资料，失效的旧自动值清除，手工填写（含主动留空）保留并提示核对；手选抬头不会被客户默认值静默覆盖。未匹配或关系连接失败如实提示，客户收货时间不从仓库联系人资料推断。

页面可见时每 15 秒读取最新资料和权限，重新聚焦时也刷新；不清空草稿或未保存输入。产品常用、客户/主体/上游/产品/合同/仓库的账号显示偏好继续独立维护，不授予权限；已选单据资料保留显示。共享账号、账号状态和密码仍由 PassAuth 维护，客户权限只保存在 FormDesk。

资料页支持关键词筛选和排序。个人默认抬头、个人资料显示偏好、常用产品收藏与个人账号签名统一放在左侧托盘的「偏好设置」；具有管理权限的管理员在左侧托盘的「FormDesk 设置」中统一维护账号客户权限、全员资料可见性、制单产品配置与数据导出。批量修改用户可见性只允许选择所有目标用户均有权使用的资料。

管理员统一通过左下角用户菜单中的「只读模拟用户」查看目标用户的可见内容；FormDesk 不再提供单独的「切换用户视角」按钮。平台管理员使用统一模拟；只有 FormDesk 本地资料权限、没有平台模拟权限的管理员在同一位置继续使用原有本地只读范围，不扩大跨应用权限。旧预览链接仍保持只读并提供退出入口。预览期间不允许保存资料、签名、偏好或导出。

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

## 前端 UI 约束

统一界面规范见 `../../../docs/ui/trada-ui-design-system.md`。业务选择字段使用 `@trada/ui/form` 的 `SelectField`；文档快速编辑等紧凑场景使用 `@trada/ui/choiceSelect` 的 `ChoiceSelectControl`，不得直接渲染原生 `<select>` 或建立本地兼容包装。

共同资料与自动接入边界见 [正式资料契约](../../../docs/product/master-data-center/FOLIO_PRIMARY_CONTRACT.md)。FormDesk 的“数据导出”只包含合同、业务配置和签章；共同资料由 Folio 单独导出。
