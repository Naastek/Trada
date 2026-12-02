# Folio 资料中心前端

当前方向：Folio 正式维护共同资料，生产已统一运行 Core PostgreSQL。发布与恢复走[发布 Quickstart](../../../docs/runbooks/release-quickstart.md)，当前契约见 [FOLIO_PRIMARY_CONTRACT.md](../../../docs/product/master-data-center/FOLIO_PRIMARY_CONTRACT.md)。以下 legacy/read-model 内容只描述历史兼容行为。

Folio 使用共享 AppShell、Page、表格、表单和会话保护。兼容模式下，往来集团、主体、产品、产品规格和仓库资料提供查看、新增、编辑、修改记录、附件、引用影响及同步冲突处理；普通编辑直接保存，无修改申请或审批流程。历史集团主体关系仅保留读取与追溯，不作为日常维护类别。manifest 已开启运行与模块授权，生产发布结果另由部署记录证明。

由 bootstrap 模式声明驱动的主档只读页面隐藏主档保存、上传、恢复和反向裁决，提供只读采集、应用投影重试与共同资料 JSON 导出；联系人暂留本地维护。运行模式与原生录入链接须按 [正式资料契约](../../../docs/product/master-data-center/FOLIO_PRIMARY_CONTRACT.md) 独立验收，不以源码存在作为已上线证据。

持有显式 Folio 授权的账号在相应运行模式允许的范围内维护资料；无授权账号不能进入。来源投影冲突仍只由平台管理员处理。无会话、无授权和同步未配置均显示实际阻断，不伪造成功。退出调用真实 PassAuth 接口后撤销共享会话。

根目录运行 `npm run dev:folio`。后端默认 `http://127.0.0.1:8797`；前端访问 Vite 输出地址下的 `/trada/folio/`，并确保 PassAuth 可用。页面位置由 `?view=groups&record=<id>` 保存；日常类别还包括 `entities`、`products`、`skus`、`locations`。旧的 `view=memberships` 链接会回退往来集团，并保留无关参数和 hash。`sourceApp`、`sourceTable`、`sourceId` 通过服务器映射定位原应用资料，不能以名称猜测。`embed=1` 使用同一资料维护能力。

编号首列由飞书自动编号；新资料同步前显示“待编号”。名称、关联、税号和附件直接显示，来源证据和实现说明不进入维护字段。已有 Stoka 来源规格的包装事实保持只读，避免重定义历史库存单位。

文案分类：字段与保存操作用于当前维护，直接显示；未保存、停用影响、飞书删除后的移出确认、权限、失败与冲突值用于当前决策，在发生位置显示；同步算法、表字段配置与迁移细节仅留在开发文档。状态枚举转换为中文，不把后台注释当作说明。

回归命令：`npm --workspace ./frontend/apps/folio run test:run`、`npm --workspace ./frontend/apps/folio run lint`、`npm --workspace ./frontend/apps/folio run build`。本地验收须使用隔离数据库及标有 QA 的合成资料，不能对未知数据库准备示例。

搜索、状态与排序写入经校验的 URL；打开详情建立历史项，浏览器前进和后退可恢复列表与筛选，保留无关参数和 hash。

有相应权限时，可从各资料表顶部新增，或点击可编辑单元格进入行编辑。新增草稿位于表头下方，保存和取消在该行内操作。关联选项来自当前可用资料，提交使用记录 ID。编号与自动生成的字段只读。主体详情继续提供联系人与修改记录，跨应用打开的新建主体表单保留预填和返回选用流程。

## 历史验收

2026-10-09 的整合候选在隔离预览中完成了搜索刷新及详情返回的桌面与窄屏回归。该次验收范围为当时的本地候选。
