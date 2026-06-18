# Stoka MVP Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 实现 Stoka 供应链需求与库存匹配系统 MVP，跑通“需求 -> 库存 -> 船期安排 -> 分配 -> 缺口 -> 预警 -> 看板”的可部署闭环。

**Architecture:** 采用 React + Express 的模块化单体。Express 提供 API、认证、计算引擎、备份恢复能力，并在生产环境中托管构建后的 React 前端；PostgreSQL 保存业务数据、Session、计算结果和备份元数据。

**Tech Stack:** React 19、TypeScript、Vite、Express、PostgreSQL、Drizzle ORM、Vitest、Testing Library、bcrypt、express-session、connect-pg-simple、Docker Compose、lucide-react。

---

## 参考文档

- 设计文档：`docs/superpowers/specs/2026-04-29-stoka-mvp-design.md`
- UI 参考项目：`/Users/junyu/DevProjects/Trada-pre`

## 文件结构

计划完成后的主要结构：

```text
/Users/junyu/DevProjects/Stoka/
  package.json
  package-lock.json
  tsconfig.json
  tsconfig.node.json
  vite.config.ts
  vitest.config.ts
  eslint.config.js
  Dockerfile
  docker-compose.yml
  .dockerignore
  .env.example
  docs/
    superpowers/
      specs/2026-04-29-stoka-mvp-design.md
      plans/2026-04-29-stoka-mvp-implementation.md
    deployment.md
  drizzle/
    0000_initial_schema.sql
    meta/
  src/
    main.tsx
    App.tsx
    App.css
    test/setup.ts
    components/
      AppShell.tsx
      DataTable.tsx
      Field.tsx
      StatusBadge.tsx
      ConfirmDialog.tsx
    pages/
      DashboardPage.tsx
      ResultPage.tsx
      DemandPage.tsx
      InventoryPage.tsx
      ShipmentPage.tsx
      AllocationPage.tsx
      ShortagePage.tsx
      AlertPage.tsx
      MasterDataPage.tsx
      ProductCustomerBindingPage.tsx
      DcWarehouseRoutePage.tsx
      ParameterPage.tsx
      BackupPage.tsx
      OperationLogPage.tsx
      AccountPage.tsx
      LoginPage.tsx
    api/
      client.ts
      types.ts
  server/
    index.ts
    createApp.ts
    env.ts
    db/
      client.ts
      schema.ts
      migrate.ts
      seed.ts
    modules/
      auth/
        authRoutes.ts
        authService.ts
        password.ts
        permissions.ts
      masterData/
        masterDataRoutes.ts
        masterDataService.ts
      parameters/
        parameterRoutes.ts
        parameterService.ts
      demand/
        demandRoutes.ts
        demandService.ts
      inventory/
        inventoryRoutes.ts
        inventoryService.ts
      shipment/
        shipmentRoutes.ts
        shipmentService.ts
      calculation/
        calculationEngine.ts
        calculationRoutes.ts
        calculationTypes.ts
      backup/
        backupRoutes.ts
        backupService.ts
        backupScheduler.ts
      dashboard/
        dashboardRoutes.ts
        dashboardService.ts
      operationLog/
        operationLogService.ts
      shared/
        errors.ts
        ids.ts
        dates.ts
        numbers.ts
        validation.ts
  shared/
    domain.ts
  tests/
    integration/
      auth.test.ts
      masterData.test.ts
      calculationFlow.test.ts
      backup.test.ts
    fixtures/
      testDb.ts
```

## 实施原则

- 业务计算先写测试，再写实现。
- API 先保证数据约束正确，再做前端页面。
- 主数据必须支持未来新增客户、产品、客户 DC、产品客户绑定和客户 DC 仓库映射，无需重新开发。
- 备份恢复是高风险功能，只允许管理员使用，恢复前必须自动生成恢复前备份。
- 第一版不做 Excel 导入导出、对象存储同步、复杂模拟对比和调拨优化。

---

### Task 0: 初始化仓库与基础工程约定

**Files:**
- Create: `/Users/junyu/DevProjects/Stoka/.gitignore`
- Create: `/Users/junyu/DevProjects/Stoka/.env.example`
- Modify: `/Users/junyu/DevProjects/Stoka/docs/superpowers/plans/2026-04-29-stoka-mvp-implementation.md`

- [ ] **Step 1: 初始化 Git 仓库**

Run:

```bash
git init
```

Expected: 当前目录生成 `.git/`。

- [ ] **Step 2: 添加 `.gitignore`**

写入：

```gitignore
node_modules/
dist/
.env
.env.local
.DS_Store
coverage/
backups/
uploads/
.superpowers/
output/
```

- [ ] **Step 3: 添加 `.env.example`**

写入：

```env
NODE_ENV=development
PORT=3000
DATABASE_URL=postgres://stoka:stoka@localhost:5432/stoka
SESSION_SECRET=change-me
BACKUP_DIR=/app/backups
BACKUP_RETENTION_DAYS=30
BACKUP_CRON=0 2 * * *
APP_BASE_URL=http://localhost:3000
```

- [ ] **Step 4: 提交初始化文件**

Run:

```bash
git add .gitignore .env.example docs/superpowers/plans/2026-04-29-stoka-mvp-implementation.md
git commit -m "docs: add stoka implementation plan"
```

Expected: commit 成功。

---

### Task 1: 搭建 React + Express + TypeScript 项目骨架

**Files:**
- Create: `/Users/junyu/DevProjects/Stoka/package.json`
- Create: `/Users/junyu/DevProjects/Stoka/tsconfig.json`
- Create: `/Users/junyu/DevProjects/Stoka/tsconfig.node.json`
- Create: `/Users/junyu/DevProjects/Stoka/vite.config.ts`
- Create: `/Users/junyu/DevProjects/Stoka/vitest.config.ts`
- Create: `/Users/junyu/DevProjects/Stoka/eslint.config.js`
- Create: `/Users/junyu/DevProjects/Stoka/src/main.tsx`
- Create: `/Users/junyu/DevProjects/Stoka/src/App.tsx`
- Create: `/Users/junyu/DevProjects/Stoka/src/App.css`
- Create: `/Users/junyu/DevProjects/Stoka/src/test/setup.ts`
- Create: `/Users/junyu/DevProjects/Stoka/server/index.ts`
- Create: `/Users/junyu/DevProjects/Stoka/server/createApp.ts`
- Create: `/Users/junyu/DevProjects/Stoka/server/env.ts`

- [ ] **Step 1: 创建 `package.json`**

脚本必须包含：

```json
{
  "scripts": {
    "dev": "concurrently -k \"npm:dev:server\" \"npm:dev:web\"",
    "dev:web": "vite --host 127.0.0.1 --port 5175",
    "dev:server": "tsx watch server/index.ts",
    "start:server": "tsx server/index.ts",
    "build": "tsc -b && vite build",
    "test": "vitest",
    "test:run": "vitest run",
    "lint": "eslint .",
    "db:generate": "drizzle-kit generate",
    "db:migrate": "tsx server/db/migrate.ts",
    "db:seed": "tsx server/db/seed.ts"
  }
}
```

Dependencies:

```text
@vitejs/plugin-react
@testing-library/jest-dom
@testing-library/react
@testing-library/user-event
bcrypt
connect-pg-simple
concurrently
cookie-parser
drizzle-kit
drizzle-orm
express
express-session
lucide-react
multer
node-cron
pg
react
react-dom
tsx
vite
vitest
zod
```

- [ ] **Step 2: 安装依赖**

Run:

```bash
npm install
```

Expected: `package-lock.json` 生成。

- [ ] **Step 3: 创建最小前端入口**

`src/App.tsx` 最小内容：

```tsx
export function App() {
  return <div className="loading-screen">Stoka</div>
}

export default App
```

- [ ] **Step 4: 创建最小 Express App**

`server/createApp.ts` 最小内容：

```ts
import express from 'express'

export function createApp() {
  const app = express()
  app.use(express.json())
  app.get('/api/health', (_request, response) => {
    response.json({ ok: true })
  })
  return app
}
```

- [ ] **Step 5: 验证构建**

Run:

```bash
npm run build
```

Expected: TypeScript 和 Vite 构建通过。

- [ ] **Step 6: 提交项目骨架**

Run:

```bash
git add package.json package-lock.json tsconfig.json tsconfig.node.json vite.config.ts vitest.config.ts eslint.config.js src server
git commit -m "chore: scaffold react express app"
```

---

### Task 2: Docker Compose 与本地 PostgreSQL

**Files:**
- Create: `/Users/junyu/DevProjects/Stoka/Dockerfile`
- Create: `/Users/junyu/DevProjects/Stoka/docker-compose.yml`
- Create: `/Users/junyu/DevProjects/Stoka/.dockerignore`
- Create: `/Users/junyu/DevProjects/Stoka/docs/deployment.md`

- [ ] **Step 1: 添加 `docker-compose.yml`**

服务：

```yaml
services:
  postgres:
    image: postgres:16
    environment:
      POSTGRES_USER: stoka
      POSTGRES_PASSWORD: stoka
      POSTGRES_DB: stoka
    ports:
      - "5432:5432"
    volumes:
      - db-data:/var/lib/postgresql/data
  app:
    build: .
    environment:
      NODE_ENV: production
      PORT: 3000
      DATABASE_URL: postgres://stoka:stoka@postgres:5432/stoka
      SESSION_SECRET: change-me
      BACKUP_DIR: /app/backups
      BACKUP_RETENTION_DAYS: 30
      BACKUP_CRON: "0 2 * * *"
    ports:
      - "3000:3000"
    depends_on:
      - postgres
    volumes:
      - backups:/app/backups
volumes:
  db-data:
  backups:
```

- [ ] **Step 2: 添加生产 `Dockerfile`**

要求：

- 使用 Node LTS 镜像。
- 安装依赖。
- 构建前端和后端 TypeScript。
- 容器启动执行 `npm run start:server`。

- [ ] **Step 3: 添加部署文档**

`docs/deployment.md` 覆盖：

- Ubuntu 安装 Docker 和 Docker Compose。
- 配置 `.env`。
- 启动 `docker compose up -d`。
- 执行迁移和 seed。
- 查看日志。
- 备份目录位置。

- [ ] **Step 4: 验证 Compose 配置**

Run:

```bash
docker compose config
```

Expected: 配置解析成功。

- [ ] **Step 5: 提交 Docker 配置**

Run:

```bash
git add Dockerfile docker-compose.yml .dockerignore docs/deployment.md
git commit -m "chore: add docker compose deployment"
```

---

### Task 3: 数据库 Schema 与迁移

**Files:**
- Create: `/Users/junyu/DevProjects/Stoka/drizzle.config.ts`
- Create: `/Users/junyu/DevProjects/Stoka/server/db/client.ts`
- Create: `/Users/junyu/DevProjects/Stoka/server/db/schema.ts`
- Create: `/Users/junyu/DevProjects/Stoka/server/db/migrate.ts`
- Test: `/Users/junyu/DevProjects/Stoka/tests/integration/schema.test.ts`

- [ ] **Step 1: 写 schema 集成测试**

测试应验证关键表存在，尤其是：

```ts
expect(tableNames).toContain('products')
expect(tableNames).toContain('customers')
expect(tableNames).toContain('product_customer_bindings')
expect(tableNames).toContain('customer_dcs')
expect(tableNames).toContain('customer_dc_warehouse_routes')
expect(tableNames).toContain('demand_plans')
expect(tableNames).toContain('inventories')
expect(tableNames).toContain('shipments')
expect(tableNames).toContain('allocations')
expect(tableNames).toContain('shortages')
expect(tableNames).toContain('alerts')
expect(tableNames).toContain('backup_files')
expect(tableNames).toContain('restore_jobs')
```

- [ ] **Step 2: 运行测试确认失败**

Run:

```bash
npm run test:run -- tests/integration/schema.test.ts
```

Expected: FAIL，表不存在或 db client 未实现。

- [ ] **Step 3: 实现 `server/db/schema.ts`**

必须包含：

- 枚举字段：用户角色、状态、需求类型、需求状态、船期安排状态、预警等级、备份状态、恢复状态。
- 数量字段统一用 `numeric(12, 3)`。
- `product_customer_bindings` 设置 `product_id + customer_id` 唯一约束。
- `customer_dcs` 设置 `customer_id + dc_code` 唯一约束。
- `customer_dc_warehouse_routes` 支持默认仓、备用仓、优先级、运输天数、启用状态。
- 计算结果表保留 `calculation_run_id`。

- [ ] **Step 4: 生成迁移**

Run:

```bash
npm run db:generate
```

Expected: `drizzle/` 下生成 SQL 迁移。

- [ ] **Step 5: 运行迁移**

Run:

```bash
npm run db:migrate
```

Expected: 数据库建表成功。

- [ ] **Step 6: 运行测试确认通过**

Run:

```bash
npm run test:run -- tests/integration/schema.test.ts
```

Expected: PASS。

- [ ] **Step 7: 提交 Schema**

Run:

```bash
git add drizzle.config.ts server/db tests/integration/schema.test.ts drizzle
git commit -m "feat: add database schema"
```

---

### Task 4: 初始 Seed 数据

**Files:**
- Create: `/Users/junyu/DevProjects/Stoka/server/db/seed.ts`
- Test: `/Users/junyu/DevProjects/Stoka/tests/integration/seed.test.ts`

- [ ] **Step 1: 写 seed 测试**

验证：

- 2 个产品。
- 2 个客户。
- 4 条产品客户绑定。
- 每个客户 5 个专属 DC，共 10 个 DC。
- 5 个仓库。
- 每个客户 DC 都有默认仓映射。
- 管理员账号存在。

- [ ] **Step 2: 运行测试确认失败**

Run:

```bash
npm run test:run -- tests/integration/seed.test.ts
```

Expected: FAIL，seed 未实现。

- [ ] **Step 3: 实现 seed**

默认账号：

```text
username: admin
password: Admin123!
role: admin
```

初始绑定：

- 塔斯汀：起酥油1、起酥油2。
- 正新鸡排：起酥油1、起酥油2。

客户 DC：

- `TST-DC-001` 到 `TST-DC-005`
- `ZX-DC-001` 到 `ZX-DC-005`

- [ ] **Step 4: 运行 seed**

Run:

```bash
npm run db:seed
```

Expected: seed 成功，可重复执行不产生重复数据。

- [ ] **Step 5: 测试通过**

Run:

```bash
npm run test:run -- tests/integration/seed.test.ts
```

Expected: PASS。

- [ ] **Step 6: 提交 seed**

Run:

```bash
git add server/db/seed.ts tests/integration/seed.test.ts
git commit -m "feat: seed initial master data"
```

---

### Task 5: 认证、Session 与权限

**Files:**
- Create: `/Users/junyu/DevProjects/Stoka/server/modules/auth/authRoutes.ts`
- Create: `/Users/junyu/DevProjects/Stoka/server/modules/auth/authService.ts`
- Create: `/Users/junyu/DevProjects/Stoka/server/modules/auth/password.ts`
- Create: `/Users/junyu/DevProjects/Stoka/server/modules/auth/permissions.ts`
- Modify: `/Users/junyu/DevProjects/Stoka/server/createApp.ts`
- Test: `/Users/junyu/DevProjects/Stoka/tests/integration/auth.test.ts`

- [ ] **Step 1: 写认证测试**

覆盖：

- 管理员可登录。
- 错误密码返回 401。
- `/api/me` 返回当前用户。
- 未登录访问受保护接口返回 401。
- 非管理员访问备份接口返回 403。

- [ ] **Step 2: 运行测试确认失败**

Run:

```bash
npm run test:run -- tests/integration/auth.test.ts
```

Expected: FAIL，auth 未实现。

- [ ] **Step 3: 实现密码哈希**

`password.ts` 提供：

```ts
export async function hashPassword(password: string): Promise<string>
export async function verifyPassword(password: string, hash: string): Promise<boolean>
```

- [ ] **Step 4: 实现权限函数**

`permissions.ts` 提供：

```ts
export function requireAuth(...)
export function requireRole(...roles)
export function canManageBackup(user)
export function canManageMasterData(user)
```

- [ ] **Step 5: 实现 Auth API**

Routes:

- `POST /api/auth/login`
- `POST /api/auth/logout`
- `GET /api/me`

- [ ] **Step 6: 测试通过**

Run:

```bash
npm run test:run -- tests/integration/auth.test.ts
```

Expected: PASS。

- [ ] **Step 7: 提交认证模块**

Run:

```bash
git add server/modules/auth server/createApp.ts tests/integration/auth.test.ts
git commit -m "feat: add session auth and permissions"
```

---

### Task 6: 主数据 API

**Files:**
- Create: `/Users/junyu/DevProjects/Stoka/server/modules/masterData/masterDataRoutes.ts`
- Create: `/Users/junyu/DevProjects/Stoka/server/modules/masterData/masterDataService.ts`
- Create: `/Users/junyu/DevProjects/Stoka/server/modules/operationLog/operationLogService.ts`
- Modify: `/Users/junyu/DevProjects/Stoka/server/createApp.ts`
- Test: `/Users/junyu/DevProjects/Stoka/tests/integration/masterData.test.ts`

- [ ] **Step 1: 写主数据测试**

覆盖：

- 创建产品。
- 创建客户。
- 创建产品客户绑定。
- 创建客户专属 DC。
- 禁止重复 `customer_id + dc_code`。
- 创建客户 DC 仓库映射。
- 禁止为不存在的客户产品绑定录入需求前置校验函数。
- 修改主数据写入操作日志。

- [ ] **Step 2: 运行测试确认失败**

Run:

```bash
npm run test:run -- tests/integration/masterData.test.ts
```

Expected: FAIL。

- [ ] **Step 3: 实现主数据服务**

Service 方法：

```ts
createProduct(input)
updateProduct(id, input)
createCustomer(input)
updateCustomer(id, input)
bindProductToCustomer(productId, customerId)
disableProductCustomerBinding(id)
createCustomerDc(input)
updateCustomerDc(id, input)
createCustomerDcWarehouseRoute(input)
updateCustomerDcWarehouseRoute(id, input)
```

- [ ] **Step 4: 实现主数据 API**

Routes:

- `GET/POST /api/products`
- `GET/PATCH /api/products/:id`
- `GET/POST /api/customers`
- `GET/PATCH /api/customers/:id`
- `GET/POST /api/product-customer-bindings`
- `PATCH /api/product-customer-bindings/:id`
- `GET/POST /api/customer-dcs`
- `GET/PATCH /api/customer-dcs/:id`
- `GET/POST /api/customer-dc-warehouse-routes`
- `PATCH /api/customer-dc-warehouse-routes/:id`

- [ ] **Step 5: 测试通过**

Run:

```bash
npm run test:run -- tests/integration/masterData.test.ts
```

Expected: PASS。

- [ ] **Step 6: 提交主数据 API**

Run:

```bash
git add server/modules/masterData server/modules/operationLog server/createApp.ts tests/integration/masterData.test.ts
git commit -m "feat: add master data api"
```

---

### Task 7: 参数中心 API

**Files:**
- Create: `/Users/junyu/DevProjects/Stoka/server/modules/parameters/parameterRoutes.ts`
- Create: `/Users/junyu/DevProjects/Stoka/server/modules/parameters/parameterService.ts`
- Test: `/Users/junyu/DevProjects/Stoka/tests/integration/parameters.test.ts`

- [ ] **Step 1: 写参数测试**

验证默认参数：

- 生产周期 15 天。
- 海运周期 30 天。
- 清关周期 7 天。
- 港到仓周期 3 天。
- 查验延误天数 0 天。
- 安全库存天数 7 天。
- 安全库存比例 10%。
- 船期安排延误预警阈值 3 天。
- 计划周期 180 天。

- [ ] **Step 2: 运行测试确认失败**

Run:

```bash
npm run test:run -- tests/integration/parameters.test.ts
```

Expected: FAIL。

- [ ] **Step 3: 实现参数读写**

Routes:

- `GET /api/parameters`
- `PATCH /api/parameters/:key`

要求：

- 修改参数写入操作日志。
- 内部计划员只能修改允许的部分参数。
- 管理员可修改所有参数。

- [ ] **Step 4: 测试通过**

Run:

```bash
npm run test:run -- tests/integration/parameters.test.ts
```

Expected: PASS。

- [ ] **Step 5: 提交参数中心**

Run:

```bash
git add server/modules/parameters tests/integration/parameters.test.ts
git commit -m "feat: add parameter center api"
```

---

### Task 8: 需求、库存、船期安排 API

**Files:**
- Create: `/Users/junyu/DevProjects/Stoka/server/modules/demand/demandRoutes.ts`
- Create: `/Users/junyu/DevProjects/Stoka/server/modules/demand/demandService.ts`
- Create: `/Users/junyu/DevProjects/Stoka/server/modules/inventory/inventoryRoutes.ts`
- Create: `/Users/junyu/DevProjects/Stoka/server/modules/inventory/inventoryService.ts`
- Create: `/Users/junyu/DevProjects/Stoka/server/modules/shipment/shipmentRoutes.ts`
- Create: `/Users/junyu/DevProjects/Stoka/server/modules/shipment/shipmentService.ts`
- Test: `/Users/junyu/DevProjects/Stoka/tests/integration/operationsApi.test.ts`

- [ ] **Step 1: 写 API 测试**

覆盖：

- 创建需求时必须校验客户 DC 归属。
- 创建需求时必须校验产品客户绑定。
- 更新库存写入日志。
- 创建船期安排时计算预计可用日期。
- 修改 ETA 后写入日志。

- [ ] **Step 2: 运行测试确认失败**

Run:

```bash
npm run test:run -- tests/integration/operationsApi.test.ts
```

Expected: FAIL。

- [ ] **Step 3: 实现需求 API**

Routes:

- `GET /api/demands`
- `POST /api/demands`
- `PATCH /api/demands/:id`

必须拒绝：

- 未绑定产品。
- 不属于当前客户的 DC。

- [ ] **Step 4: 实现库存 API**

Routes:

- `GET /api/inventories`
- `POST /api/inventories`
- `PATCH /api/inventories/:id`

库存字段：

- `on_hand_qty_ton`
- `allocated_qty_ton`
- `frozen_qty_ton`
- `safety_stock_qty_ton`
- `available_qty_ton`

- [ ] **Step 5: 实现船期安排 API**

Routes:

- `GET /api/shipments`
- `POST /api/shipments`
- `PATCH /api/shipments/:id`

Expected available date:

```text
ETA + customs_days + inspection_delay_days + port_to_warehouse_days
```

如果没有 ETA：

```text
planned_production_date + production_days + ocean_days + customs_days + port_to_warehouse_days + inspection_delay_days
```

- [ ] **Step 6: 测试通过**

Run:

```bash
npm run test:run -- tests/integration/operationsApi.test.ts
```

Expected: PASS。

- [ ] **Step 7: 提交运营 API**

Run:

```bash
git add server/modules/demand server/modules/inventory server/modules/shipment tests/integration/operationsApi.test.ts
git commit -m "feat: add demand inventory shipment api"
```

---

### Task 9: 计算引擎

**Files:**
- Create: `/Users/junyu/DevProjects/Stoka/server/modules/calculation/calculationEngine.ts`
- Create: `/Users/junyu/DevProjects/Stoka/server/modules/calculation/calculationTypes.ts`
- Create: `/Users/junyu/DevProjects/Stoka/server/modules/calculation/calculationRoutes.ts`
- Test: `/Users/junyu/DevProjects/Stoka/tests/integration/calculationFlow.test.ts`
- Test: `/Users/junyu/DevProjects/Stoka/server/modules/calculation/calculationEngine.test.ts`

- [ ] **Step 1: 写计算单元测试**

覆盖：

```ts
it('does not substitute SKU-001 demand with SKU-002 inventory', ...)
it('rejects demand when customer product binding is missing', ...)
it('uses customer-owned DC only', ...)
it('uses default warehouse before backup warehouse', ...)
it('creates shortage when default and backup supply are insufficient', ...)
it('uses ship schedule only when expected available date can meet demand date', ...)
it('creates alert when route mapping is missing', ...)
```

- [ ] **Step 2: 运行单元测试确认失败**

Run:

```bash
npm run test:run -- server/modules/calculation/calculationEngine.test.ts
```

Expected: FAIL。

- [ ] **Step 3: 实现纯计算函数**

`calculationEngine.ts` 提供：

```ts
export function calculateAvailableDate(input, parameters): DateOnly
export function calculateCurrentAvailableInventory(input): number
export function sortDemandsForAllocation(demands): DemandInput[]
export function calculateAllocationPlan(input): CalculationResult
```

要求：

- 不直接访问数据库。
- 输入输出使用明确类型。
- 易于单元测试。

- [ ] **Step 4: 单元测试通过**

Run:

```bash
npm run test:run -- server/modules/calculation/calculationEngine.test.ts
```

Expected: PASS。

- [ ] **Step 5: 写集成测试**

验收示例：

```text
华南 DC 起酥油1 需求 500 吨
南沙港仓当前可用库存 300 吨
需求日前船期安排 100 吨
系统输出缺口 100 吨
```

- [ ] **Step 6: 实现计算 API**

Routes:

- `POST /api/calculation/run`
- `GET /api/calculation/result?date=&customerId=&dcId=&productId=`
- `GET /api/allocations`
- `GET /api/shortages`
- `GET /api/alerts`

计算 API 应：

- 清理旧建议结果或按 `calculation_run_id` 保存新结果。
- 写入 allocations。
- 写入 shortages。
- 写入 alerts。

- [ ] **Step 7: 集成测试通过**

Run:

```bash
npm run test:run -- tests/integration/calculationFlow.test.ts
```

Expected: PASS。

- [ ] **Step 8: 提交计算引擎**

Run:

```bash
git add server/modules/calculation tests/integration/calculationFlow.test.ts
git commit -m "feat: add allocation and shortage engine"
```

---

### Task 10: 看板与结果查询 API

**Files:**
- Create: `/Users/junyu/DevProjects/Stoka/server/modules/dashboard/dashboardRoutes.ts`
- Create: `/Users/junyu/DevProjects/Stoka/server/modules/dashboard/dashboardService.ts`
- Test: `/Users/junyu/DevProjects/Stoka/tests/integration/dashboard.test.ts`

- [ ] **Step 1: 写看板测试**

验证：

- 总需求吨数。
- 当前可用库存。
- 当前缺口。
- 未来缺口。
- 最高风险客户。
- 最高风险 DC。
- 船期安排异常数。

- [ ] **Step 2: 运行测试确认失败**

Run:

```bash
npm run test:run -- tests/integration/dashboard.test.ts
```

Expected: FAIL。

- [ ] **Step 3: 实现看板 API**

Routes:

- `GET /api/dashboard/summary`
- `GET /api/dashboard/customer-risk`
- `GET /api/dashboard/dc-risk`
- `GET /api/dashboard/warehouse-risk`
- `GET /api/dashboard/shipment-risk`

- [ ] **Step 4: 测试通过**

Run:

```bash
npm run test:run -- tests/integration/dashboard.test.ts
```

Expected: PASS。

- [ ] **Step 5: 提交看板 API**

Run:

```bash
git add server/modules/dashboard tests/integration/dashboard.test.ts
git commit -m "feat: add dashboard api"
```

---

### Task 11: 备份与恢复 API

**Files:**
- Create: `/Users/junyu/DevProjects/Stoka/server/modules/backup/backupRoutes.ts`
- Create: `/Users/junyu/DevProjects/Stoka/server/modules/backup/backupService.ts`
- Create: `/Users/junyu/DevProjects/Stoka/server/modules/backup/backupScheduler.ts`
- Test: `/Users/junyu/DevProjects/Stoka/tests/integration/backup.test.ts`

- [ ] **Step 1: 写备份测试**

覆盖：

- 管理员可手动触发备份。
- 非管理员不能触发备份。
- 备份记录保存文件名、路径、大小、状态。
- 上传 `.dump` 生成待恢复记录。
- 恢复前会先创建恢复前备份。
- 恢复操作写入 operation log。

- [ ] **Step 2: 运行测试确认失败**

Run:

```bash
npm run test:run -- tests/integration/backup.test.ts
```

Expected: FAIL。

- [ ] **Step 3: 实现备份服务**

`backupService.ts` 方法：

```ts
createBackup({ type, createdBy })
listBackups()
registerUploadedBackup(file, createdBy)
restoreFromBackup({ backupId, confirmationText, userId })
cleanupExpiredBackups()
```

要求：

- 使用 `pg_dump -Fc` 生成 `.dump`。
- 恢复使用 `pg_restore --clean --if-exists`。
- 恢复前自动创建 `pre_restore` 类型备份。
- 确认文本必须等于 `确认恢复`。

- [ ] **Step 4: 实现备份 API**

Routes:

- `GET /api/backups`
- `POST /api/backups`
- `GET /api/backups/:id/download`
- `POST /api/backups/upload`
- `POST /api/backups/:id/restore`

- [ ] **Step 5: 实现自动备份调度**

`backupScheduler.ts`：

- 使用 `node-cron`。
- 按 `BACKUP_CRON` 执行。
- 失败时创建 P1 alert。
- 清理超过 `BACKUP_RETENTION_DAYS` 的备份。

- [ ] **Step 6: 测试通过**

Run:

```bash
npm run test:run -- tests/integration/backup.test.ts
```

Expected: PASS。

- [ ] **Step 7: 提交备份恢复**

Run:

```bash
git add server/modules/backup tests/integration/backup.test.ts
git commit -m "feat: add database backup and restore"
```

---

### Task 12: 前端 API Client 与应用壳

**Files:**
- Create: `/Users/junyu/DevProjects/Stoka/src/api/client.ts`
- Create: `/Users/junyu/DevProjects/Stoka/src/api/types.ts`
- Create: `/Users/junyu/DevProjects/Stoka/src/components/AppShell.tsx`
- Create: `/Users/junyu/DevProjects/Stoka/src/components/DataTable.tsx`
- Create: `/Users/junyu/DevProjects/Stoka/src/components/Field.tsx`
- Create: `/Users/junyu/DevProjects/Stoka/src/components/StatusBadge.tsx`
- Create: `/Users/junyu/DevProjects/Stoka/src/components/ConfirmDialog.tsx`
- Modify: `/Users/junyu/DevProjects/Stoka/src/App.tsx`
- Modify: `/Users/junyu/DevProjects/Stoka/src/App.css`
- Test: `/Users/junyu/DevProjects/Stoka/src/App.test.tsx`

- [ ] **Step 1: 写 App 壳测试**

验证：

- 未登录显示登录页。
- 登录后显示左侧导航。
- 导航包含“产品客户绑定”“DC 仓库映射”“备份管理”。
- 非管理员不显示备份管理。

- [ ] **Step 2: 运行测试确认失败**

Run:

```bash
npm run test:run -- src/App.test.tsx
```

Expected: FAIL。

- [ ] **Step 3: 实现 API Client**

`client.ts` 提供：

```ts
requestJson<T>(url, init)
getCurrentUser()
login(input)
logout()
```

- [ ] **Step 4: 实现 AppShell**

参考 `Trada-pre`：

- 深色左侧导航。
- 8px 面板。
- 紧凑表格。
- lucide-react 图标。
- 移动端顶部菜单。

- [ ] **Step 5: 测试通过**

Run:

```bash
npm run test:run -- src/App.test.tsx
```

Expected: PASS。

- [ ] **Step 6: 提交前端壳**

Run:

```bash
git add src
git commit -m "feat: add frontend app shell"
```

---

### Task 13: 前端主数据与映射页面

**Files:**
- Create: `/Users/junyu/DevProjects/Stoka/src/pages/MasterDataPage.tsx`
- Create: `/Users/junyu/DevProjects/Stoka/src/pages/ProductCustomerBindingPage.tsx`
- Create: `/Users/junyu/DevProjects/Stoka/src/pages/DcWarehouseRoutePage.tsx`
- Create: `/Users/junyu/DevProjects/Stoka/src/pages/ParameterPage.tsx`
- Test: `/Users/junyu/DevProjects/Stoka/src/pages/MasterDataPage.test.tsx`

- [ ] **Step 1: 写页面测试**

覆盖：

- 新增产品表单存在。
- 新增客户表单存在。
- 产品客户绑定页选择客户后可以绑定产品。
- DC 仓库映射页按客户筛选 DC。
- 参数中心显示基础参数。

- [ ] **Step 2: 运行测试确认失败**

Run:

```bash
npm run test:run -- src/pages/MasterDataPage.test.tsx
```

Expected: FAIL。

- [ ] **Step 3: 实现主数据页**

包括：

- 产品表。
- 客户表。
- 客户 DC 表。
- 仓库表。

- [ ] **Step 4: 实现产品客户绑定页**

交互：

- 选择客户。
- 显示已绑定产品。
- 添加绑定。
- 停用绑定。

- [ ] **Step 5: 实现 DC 仓库映射页**

交互：

- 选择客户。
- 选择该客户 DC。
- 设置默认仓。
- 添加备用仓、优先级、运输天数。

- [ ] **Step 6: 测试通过**

Run:

```bash
npm run test:run -- src/pages/MasterDataPage.test.tsx
```

Expected: PASS。

- [ ] **Step 7: 提交主数据 UI**

Run:

```bash
git add src/pages/MasterDataPage.tsx src/pages/ProductCustomerBindingPage.tsx src/pages/DcWarehouseRoutePage.tsx src/pages/ParameterPage.tsx src/pages/MasterDataPage.test.tsx
git commit -m "feat: add master data pages"
```

---

### Task 14: 前端运营页面

**Files:**
- Create: `/Users/junyu/DevProjects/Stoka/src/pages/DashboardPage.tsx`
- Create: `/Users/junyu/DevProjects/Stoka/src/pages/ResultPage.tsx`
- Create: `/Users/junyu/DevProjects/Stoka/src/pages/DemandPage.tsx`
- Create: `/Users/junyu/DevProjects/Stoka/src/pages/InventoryPage.tsx`
- Create: `/Users/junyu/DevProjects/Stoka/src/pages/ShipmentPage.tsx`
- Create: `/Users/junyu/DevProjects/Stoka/src/pages/AllocationPage.tsx`
- Create: `/Users/junyu/DevProjects/Stoka/src/pages/ShortagePage.tsx`
- Create: `/Users/junyu/DevProjects/Stoka/src/pages/AlertPage.tsx`
- Test: `/Users/junyu/DevProjects/Stoka/src/pages/ResultPage.test.tsx`

- [ ] **Step 1: 写计算结果页测试**

验证：

- 选择客户后 DC 下拉只显示该客户 DC。
- 选择客户后产品下拉只显示已绑定产品。
- 点击重新计算调用 API。
- 显示需求、分配、缺口、默认仓、备用仓、风险等级和原因。

- [ ] **Step 2: 运行测试确认失败**

Run:

```bash
npm run test:run -- src/pages/ResultPage.test.tsx
```

Expected: FAIL。

- [ ] **Step 3: 实现结果页**

页面必须优先完成，因为它是 MVP 核心验收页。

- [ ] **Step 4: 实现需求页**

需求表单：

- 客户。
- 该客户 DC。
- 该客户绑定产品。
- 日期。
- 需求类型。
- 数量吨。

- [ ] **Step 5: 实现库存页和船期安排页**

库存页：

- 仓库、产品、实物库存、冻结、已分配、安全库存。

船期安排页：

- 产品、数量、目标仓、ETA、清关天数、查验延误、预计可用日。

- [ ] **Step 6: 实现列表页**

- 分配建议。
- 缺口列表。
- 预警中心。
- 总览看板。

- [ ] **Step 7: 测试通过**

Run:

```bash
npm run test:run -- src/pages/ResultPage.test.tsx
```

Expected: PASS。

- [ ] **Step 8: 提交运营 UI**

Run:

```bash
git add src/pages
git commit -m "feat: add operations pages"
```

---

### Task 15: 前端备份管理与账号日志页面

**Files:**
- Create: `/Users/junyu/DevProjects/Stoka/src/pages/BackupPage.tsx`
- Create: `/Users/junyu/DevProjects/Stoka/src/pages/OperationLogPage.tsx`
- Create: `/Users/junyu/DevProjects/Stoka/src/pages/AccountPage.tsx`
- Test: `/Users/junyu/DevProjects/Stoka/src/pages/BackupPage.test.tsx`

- [ ] **Step 1: 写备份页测试**

验证：

- 管理员看到备份列表。
- 可以点击手动备份。
- 可以上传 `.dump`。
- 恢复前必须输入 `确认恢复`。
- 非管理员看不到备份管理入口。

- [ ] **Step 2: 运行测试确认失败**

Run:

```bash
npm run test:run -- src/pages/BackupPage.test.tsx
```

Expected: FAIL。

- [ ] **Step 3: 实现备份页**

包含：

- 备份列表。
- 手动备份按钮。
- 下载按钮。
- 上传备份。
- 恢复确认弹窗。
- 最近一次自动备份状态。

- [ ] **Step 4: 实现日志页和账号页**

日志页：

- 操作人、类型、对象、前后值、原因、时间。

账号页：

- 创建账号。
- 修改角色。
- 启用/停用。

- [ ] **Step 5: 测试通过**

Run:

```bash
npm run test:run -- src/pages/BackupPage.test.tsx
```

Expected: PASS。

- [ ] **Step 6: 提交管理 UI**

Run:

```bash
git add src/pages/BackupPage.tsx src/pages/OperationLogPage.tsx src/pages/AccountPage.tsx src/pages/BackupPage.test.tsx
git commit -m "feat: add backup account log pages"
```

---

### Task 16: 端到端验收流与质量检查

**Files:**
- Modify: `/Users/junyu/DevProjects/Stoka/docs/deployment.md`
- Create: `/Users/junyu/DevProjects/Stoka/docs/acceptance-checklist.md`

- [ ] **Step 1: 添加验收清单**

`docs/acceptance-checklist.md` 包含：

- 管理员登录。
- 新增产品。
- 新增客户。
- 绑定产品客户。
- 新增客户 DC。
- 配置客户 DC 仓库映射。
- 录入需求。
- 录入库存。
- 录入船期安排。
- 运行计算。
- 查看结果页。
- 查看缺口和预警。
- 手动备份。
- 上传备份。
- 验证非管理员无法恢复。

- [ ] **Step 2: 全量测试**

Run:

```bash
npm run test:run
```

Expected: PASS。

- [ ] **Step 3: 构建**

Run:

```bash
npm run build
```

Expected: PASS。

- [ ] **Step 4: Docker 构建**

Run:

```bash
docker compose build
```

Expected: PASS。

- [ ] **Step 5: Docker 启动验证**

Run:

```bash
docker compose up -d
```

Expected: `app` 和 `postgres` 正常运行。

- [ ] **Step 6: 健康检查**

Run:

```bash
curl http://localhost:3000/api/health
```

Expected:

```json
{"ok":true}
```

- [ ] **Step 7: 提交验收文档**

Run:

```bash
git add docs/deployment.md docs/acceptance-checklist.md
git commit -m "docs: add deployment and acceptance checklist"
```

---

## 里程碑顺序

1. **M1 工程骨架可运行**：Task 0-2。
2. **M2 数据库与种子数据完成**：Task 3-4。
3. **M3 登录权限与主数据 API 完成**：Task 5-7。
4. **M4 运营数据 API 与计算引擎完成**：Task 8-10。
5. **M5 备份恢复完成**：Task 11。
6. **M6 前端核心页面完成**：Task 12-15。
7. **M7 Docker 验收完成**：Task 16。

## 风险控制

- 先实现纯计算函数，再接数据库，避免计算规则被 API 细节污染。
- 恢复数据库必须做恢复前备份，否则不允许执行。
- 产品客户绑定、客户 DC 归属、客户 DC 仓库映射是三条硬约束，必须在 API 和计算层同时校验。
- 所有业务数量统一用吨，箱数只做展示换算。
- 自动备份失败必须生成预警，不能静默失败。

## 暂缓项

- Excel 导入导出。
- 对象存储备份同步。
- Caddy/Nginx 生产 HTTPS 配置细节。
- 复杂模拟对比模式。
- 船公司、ERP、WMS 接口。
