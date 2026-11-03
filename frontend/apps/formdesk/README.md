# FormDesk 制单台 1.0

独立的轻量制单工具。FormDesk 只保留 `admin`（管理员）和 `user`（普通用户）两种本地角色；PassAuth 平台管理员始终按 FormDesk 管理员生效，不能被本地角色或权限覆盖降级。普通用户共用后台资料库，并通过客户授权控制可见范围：

- 制单台：新单录入、原文识别、双 A4 预览、一次导出提货单和送货单 PDF
- 左侧资料导航：往来主体、我方主体、上游主体、产品、合同、仓库、签章
- 账号：当前登录账号的 FormDesk 角色、客户权限查看，以及本账号签名维护

签章页先展示已有素材；点击「新增签章」或某条素材的编辑操作后，在列表下方打开编辑区，保存成功或取消后关闭。默认参数预览按提货单、送货单分别查看，「适合窗口」同时按可用宽高缩放，固定比例允许在预览区内滚动；普通制单预览和导出仍保持双单结构。

1.0 不保存正式单据历史，不提供重打、补签章、统计、合同、库存或审计协作功能。
往来主体、我方主体、上游主体、产品和仓库属于共同资料，在 Folio 新增/编辑，由 FormDesk 明确选用，飞书只接收单向备份。客户选用 FE 往来主体，按主体上的客户/供应商标签分别筛选，不能选用 FG 集团。已有集团关联进入“请选择具体制单公司”待办，由管理员按合同或开票资料选定公司并确认；保留原客户 ID、旧单据、仓库业务关系和权限，不自动推断主体。中断时保留原选择供重试，成功并刷新后待办消失。FormDesk 展示 Folio 字段并保留稳定的本地业务 ID 与既有单据引用；资料行旁的 Folio 图标按稳定来源身份打开 Folio，未建立映射的历史资料只打开对应目录并显示“待关联”，不按名称猜测关联。管理员可在客户设置的受控入口中，为未关联的历史客户明确选择一条可用且用途匹配的 Folio 客户资料；系统只按双方稳定 ID 建立关联，Folio 登记失败时保留原客户名称和既有引用，重试成功后才启用 Folio 字段。客户的默认提货/送货抬头、产品内部别称/制单单位/合同要求、仓库服务客户，以及合同、签章、客户权限仍由 FormDesk 以「自定义」维护。客户共同资料接入只允许管理员执行，普通用户不能通过接入自行扩大客户使用范围；管理员在客户页调配负责用户。产品不再配置管理员分配的可见用户，每位用户可单独标记“我的常用”产品，制单时默认优先显示常用产品并可切换到全部。客户、主体、上游、产品、合同和仓库均可按账号保存显示偏好；入口仅在各资料页提供，可临时显示全部有权限的资料；制单台不提供显示偏好或显示全部资料入口。偏好不改变负责用户和资料权限，已选单据资料继续显示。共享账号创建、账号状态、密码修改或重置、FormDesk 最小 profile 初始化和显示名同步统一在 PassAuth 完成；PassAuth 通过 FormDesk 内部接口读取和调整同一份客户权限，不单独保存客户归属、主体或产品可见范围。

资料页支持关键词筛选和排序，新建操作与显示偏好放在表格上方工具栏。显示偏好中直接勾选个人可见资料；具有客户权限管理权限的管理员可在同一弹窗切换到「管理用户选择」，逐项或批量修改用户偏好。批量操作只允许选择所有目标用户均有权使用的资料。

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

统一界面规范见 `../../../trada/docs/ui/trada-ui-design-system.md`。业务选择字段使用 `@trada/ui/form` 的 `SelectField`；文档快速编辑等紧凑场景使用 `@trada/ui/choiceSelect` 的 `ChoiceSelectControl`，不得直接渲染原生 `<select>` 或建立本地兼容包装。

共同资料的归属与单向采集边界见 [单向主档契约](../../../docs/product/master-data-center/FOLIO_READ_MODEL_CONTRACT.md)。FormDesk 的“数据导出”只包含合同、业务配置和签章；共同资料由 Folio 单独导出。
