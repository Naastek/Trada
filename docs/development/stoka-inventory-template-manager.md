# Stoka 库存导入模板管理：隔离本地验收

此验收 fixture 只服务库存与在途管理中的“库存导入模板管理”改版。它在每次启动时创建新的 `pg-mem` 内存数据库和临时 XLSX 文件；不会连接 PostgreSQL、生产/预发、PassAuth 或 Feishu，也不会修改 seed、迁移或任何已有业务数据。

脚本明确拒绝非 `development`/`test` 的环境，也会在发现 `DATABASE_URL` 时立即退出。请从仓库根目录用两个终端启动：

```bash
NODE_ENV=development env -u DATABASE_URL node --import tsx backend/apps/stoka/scripts/preview-inventory-template-manager.ts
STOKA_DEV_SERVER_URL=http://127.0.0.1:3238 PASSAUTH_DEV_SERVER_URL=http://127.0.0.1:3238 npm --workspace ./frontend/apps/stoka run dev -- --port 5238 --strictPort
```

打开 <http://127.0.0.1:5238/api/inventory-template-demo/login> 进入示例管理员；打开 <http://127.0.0.1:5238/api/inventory-template-demo/login/readonly> 进入库存只读用户。登录入口只在该脚本的本地 API 存活期间存在，会写入 httpOnly fixture cookie，无需真实账号或密码。健康检查为 <http://127.0.0.1:3238/api/health>。

管理员会看到两份合成模板：

- `TPL-DEMO 标准库存与在途模板`：默认模板，B 列仓库、C 列库存、第 3 行开始、吨、忽略合计行；“橄榄油库存”“芝麻油库存”映射到两种示例产品，“说明页”明确忽略。
- `TPL-DEMO 历史自定义列模板（兼容性展示）`：D/F 列、第 5 行、千克、合计行计入，用来展示历史规则仍可读取，不能在原模板上改写。

样例 XLSX 在脚本启动日志打印的临时路径中。它含一个 `NINGBO（待映射）` 源仓库，管理员可据此检查新建模板时的仓库映射提示；该源仓库在标准模板中刻意保持未映射。库存只读用户可以读取库存列表，但模板管理接口返回 403，不能查看、创建、设默认或删除模板，也不能使用库存与在途联合导入。

不启动长驻服务即可验证 fixture 本身：

```bash
NODE_ENV=test env -u DATABASE_URL node --import tsx backend/apps/stoka/scripts/preview-inventory-template-manager.ts --verify-fixture
```

该命令断言管理员能读取两份模板、模板保留忽略工作表与未映射仓库，并能保存一份独立副本而不改写旧规则；库存只读用户可读取库存，但模板读取和创建都会收到 403。命令也核对样例 XLSX 的工作表与待映射源仓库。Supertest 在验证期间可能创建临时回环监听；验证结束会关闭它并删除自己的临时目录。日常验收结束时，分别在 API 与前端终端按 Ctrl+C；API 会关闭监听、删除其临时 XLSX 目录，内存数据随进程消失，无需也不得清理任何真实数据库。

## 改版行为与验收入口

1. 从“库存与在途 → 管理导入模板”进入，顶部区分“修改规则”“复制新建”“新建模板”；下方依次是文件读取规则、工作表与产品表、来源仓库映射表。
2. 已有统一格式模板的工作表产品和仓库映射可以直接修改，无需样例文件；保存始终创建新模板，原模板和历史记录不变，默认模板仅在显式选择时变更。
3. 新建空白模板或把历史格式转换为统一导入格式，必须上传样例并完成扫描和映射。转换只改变规则副本，不改写 XLSX 内容；新文件仍需符合 B/C 列、吨单位等约定。实际库存与在途写入仍需要单独预检与确认。
4. 上传样例后只保存本文件出现的映射。扫描中、失败、缺列、未配置产品、未映射或停用仓库均不能保存。重新打开独立管理入口会清除上次样例，防止旧样例裁剪另一份模板的映射。
5. 历史来源名称统一按大小写、空白和全角符号归一化；同名来源若指向不同仓库，必须重新选择，不能由顺序决定目标。服务端在读取模板用于导入时也拒绝此类冲突；模板列表仍可读取，便于修订，数据库原规则不会被改写。
6. 模板表格复用 Stoka 的 `DataTable`，选择器复用共享 `ChoiceSelectControl`，无本地原生 select 或共享组件本体修改。

聚焦验证命令（仓库根目录）：

```bash
npm --workspace ./frontend/apps/stoka run test:run -- src/pages/entry/InventoryTemplateManager.test.tsx src/pages/entry/InventoryControls.test.tsx src/pages/entry/InventoryPage.test.tsx src/components/TableSystemUsage.test.ts
npm --workspace ./frontend/apps/stoka run lint
npm --workspace ./frontend/apps/stoka run build
```

浏览器验收应覆盖：标准模板无文件修改并另存、原模板不变、忽略工作表保留、未映射/冲突仓库拦截、新样例扫描、旧格式转换必须样例、只读账号无管理入口与服务端 403，以及 1440/768/390/320px 查看和编辑布局、键盘展开与 Escape 收起选择器。
