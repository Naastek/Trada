# Stoka Web

Stoka Web 是 Trada 中供应链需求与库存匹配应用的前端。后端 API、PostgreSQL、导入导出、操作日志、备份和业务权限实现位于 `backend/apps/stoka`。

PassAuth 平台管理员进入 Stoka 时固定按 Stoka 管理员生效，不受本地普通角色、权限覆盖或客户范围限制；普通账号继续使用 Stoka 本地角色和业务权限模型。

当前 Stoka 支持客户供应产品和客户内显式同系列供应优先级：物理库存、船期和操作记录仍按具体 SKU 保存；当前预测和缺口计算按各 SKU 独立计算，不自动使用备选产品库存；客户管理页的备选关系仅保留为参考。备选产品不需要先加入客户供应产品，只要是同系列 active 产品即可被选择。

当前 Stoka 默认进入全盘透视工作台，内部视角为总览、矩阵和供需明细表。总览同时展开本周、下周、本月和下月，使用紧凑摘要与按周期分列的仓库表，只展开当前缺口、未来缺口和待确认项；已满足的仓库 / SKU 组合按当前范围汇总，不逐行展示。缺口明细可进入原补货队列查看原因、负责人和处理状态，保留独立读写权限；仅有补货权限的账号在总览下读取原队列，不请求无权访问的供货总览数据。旧补货队列链接仍可定位处理详情，返回总览后清除下钻筛选。预测从今天或所选未来起点算到周期结束，不用当前库存重建过去。SKU 时间线和库存历史继续作为下钻入口。

使用说明书见：

全盘透视新增供需明细表，支持完整周期指标、宽表/日期明细、多级分组和全量筛选排序、列配置、个人视图及 Excel/CSV 导出。业务口径、快照接口及隔离验收命令见 [供需明细表验收](../../../docs/development/stoka-supply-demand-table.md)。

```text
../../../docs/user/stoka-user-guide.md
```

业务规则、计算规则、权限边界和备份恢复规则见：

```text
../../../docs/domain/stoka-rules.md
```

统一登录、账号中心和跨模块身份边界见：

```text
../../../docs/architecture/auth-boundaries.md
```

## 本地运行

```bash
npm --workspace ./frontend/apps/stoka run dev
```

默认前端地址：http://127.0.0.1:5175

计划和订单的主路径是飞书多维表格同步。管理员在「系统设置 → 连接飞书多维表格」（`?view=settings&section=feishu`）分别打开应用凭证、表格和列映射弹窗；未完成草稿会自动保存。不要复用 Seal 或 Expenses 凭据。详细步骤见 `../../../docs/user/stoka-user-guide.md` 第 4.3.1 节。

每次已登录用户进入 Stoka 或硬刷新页面，系统会自动同步一次所有完整配置的飞书计划/订单表；内页切换和 `/api/me` 刷新不会重复同步。自动同步由服务端固定系统范围执行，但不会给普通用户增加飞书配置或手动同步权限。未完整配置时会明确提示“未执行”；部分写入或失败会提示联系管理员，且不会展示其他客户的同步明细。

## 配置

前端只读取 `VITE_*` 公开变量。不要把数据库密码、session secret、内部 token 或其他服务端 secret 写入前端环境文件。

## 生产静态发布

生产发布在宿主机只构建一次 Stoka Web。产物放入 Stoka 专属稳定静态父目录的 `live` 子目录，由后端容器通过只读父目录挂载继续沿用现有 `/trada/stoka/`、`/trada/stoka/assets/` 和 `/trada/stoka/api/` 路由。前端发布只替换 `live` 子目录，不重启容器，也不执行数据库迁移或 seed；后端镜像不再编译或内置这份前端产物。

## 数据边界

Stoka 的服务、PostgreSQL 数据、角色权限、操作日志、备份、客户、港口大仓、产品、客户计划、客户订单、库存、船期和计算结果只属于 Stoka 后端。

这些数据不能进入 FormDesk、共享 platform/auth 或 `packages/shared/`。

账号创建、共享账号状态、密码修改或重置统一在 PassAuth 完成。Stoka 不提供本地账号管理页面；Stoka 本地 profile 只保留 `auth_user_id` 绑定、显示名、角色、状态和操作日志归属，并由 PassAuth 通过内部管理 API 初始化 profile、同步显示名、调整角色和状态。

Stoka 用户客户范围和默认客户也只保存在 Stoka 本地。Platform/auth 不持久化客户范围、供应产品、库存、计划或其他业务字段。

## 验证

计划与订单的列头筛选、多列排序、刷新保留、筛选合计及计划达成率，使用 [隔离验收说明](../../../docs/development/stoka-plan-order-tables.md) 中的临时示例环境。达成率按当前已读取的有效订单与完整原始计划比较，不代表确认实际发货。

```bash
npm --workspace ./frontend/apps/stoka run test:run
npm --workspace ./frontend/apps/stoka run lint
npm --workspace ./frontend/apps/stoka run build
```

## 前端 UI 约束

统一界面规范见 `../../../docs/ui/trada-ui-design-system.md`。业务选择字段使用共享 `SelectField`；表格筛选等紧凑场景使用共享 `ChoiceSelectControl`，不得直接渲染原生 `<select>` 或建立本地兼容包装。Stoka 的本地采用护栏继续作为全库 UI 护栏的补充。
