# Folio 资料中心前端

Folio 使用共享 AppShell、Page、表格、表单和会话保护。六类资料提供查看、新增、编辑、修改记录、附件、引用影响及同步冲突处理；普通编辑直接保存，无修改申请或审批流程。manifest 已开启运行与模块授权，生产发布结果另由部署记录证明。

平台管理员可维护资料；普通账号须先取得显式 Folio 授权，当前只读。无会话、无授权和同步未配置均显示实际阻断，不伪造成功。退出调用真实 PassAuth 接口后撤销共享会话。

根目录运行 `npm run dev:folio`。后端默认 `http://127.0.0.1:8797`；前端访问 Vite 输出地址下的 `/trada/folio/`，并确保 PassAuth 可用。页面位置由 `?view=groups&record=<id>` 保存；类别还包括 `entities`、`memberships`、`products`、`skus`、`locations`。失效类别回退客户集团，保留其他参数。`sourceApp`、`sourceTable`、`sourceId` 通过服务器映射定位原应用资料，不能以名称猜测。`embed=1` 使用同一资料维护能力。

编号首列由飞书自动编号；新资料同步前显示“待编号”。名称、关联、税号和附件直接显示，来源证据和实现说明不进入维护字段。已有 Stoka 来源规格的包装事实保持只读，避免重定义历史库存单位。

文案分类：字段与保存操作用于当前维护，直接显示；未保存、停用影响、权限、失败与冲突值用于当前决策，在发生位置显示；同步算法、表字段配置与迁移细节仅留在开发文档。状态枚举转换为中文，不把后台注释当作说明。

回归命令：`npm --workspace ./frontend/apps/folio run test:run`、`npm --workspace ./frontend/apps/folio run lint`、`npm --workspace ./frontend/apps/folio run build`。本地验收须使用隔离数据库及标有 QA 的合成资料，不能对未知数据库准备示例。
