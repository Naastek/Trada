# Stoka

Stoka 是 Trada 中的供应链需求与库存匹配应用，负责库存、需求、船期、参数、主数据、分配建议、缺口、预警、备份和操作记录。

当前 Stoka 支持客户供应产品和客户内显式同系列供应优先级：物理库存、船期和操作记录仍按具体 SKU 保存；客户计划缺口计算会先使用主要产品库存，不足时再在同一 `product_family` 内按客户管理页配置的 `主要产品 -> 备选产品` 顺序使用库存。备选产品不需要先加入客户供应产品，只要是同系列 active 产品即可被选择。仓库库存工作台可从港口大仓视角查看当前库存、窗口内入仓、客户需求、当前/远期缺口和建议动作。

使用说明书见：

```text
../../docs/user/stoka-user-guide.md
```

业务规则、计算规则、权限边界和备份恢复规则见：

```text
../../docs/domain/stoka-rules.md
```

统一登录、账号中心和跨模块身份边界见：

```text
../../docs/architecture/auth-boundaries.md
```

## 本地运行

```bash
npm install
npm run dev
```

- 前端：http://127.0.0.1:5175
- 后端：默认 `3000`

## 配置

参考 `.env.example`。生产环境必须使用长随机值配置数据库密码、session secret、认证桥接 secret 和初始管理员密码。

## 数据边界

Stoka 的服务、PostgreSQL 数据、角色权限、操作日志、备份、客户、港口大仓、产品、客户计划、客户订单、库存、船期和计算结果只属于 Stoka。

这些数据不能进入 FormDesk、共享 platform/auth 或 `packages/shared/`。

账号创建、共享账号状态、密码修改或重置统一在 PassAuth 完成。Stoka 不提供本地账号管理页面；Stoka 本地 profile 只保留 `auth_user_id` 绑定、显示名、角色、状态和操作日志归属，并由 PassAuth 通过内部管理 API 初始化 profile、同步显示名、调整角色和状态。

Stoka 用户客户范围和默认客户也只保存在 Stoka 本地。Platform/auth 不持久化客户范围、供应产品、库存、计划或其他业务字段。

## 验证

```bash
npm run test:run
npm run lint
npm run build
```

数据库相关变更按需运行：

```bash
npm run db:generate
npm run db:migrate
npm run db:seed
```
