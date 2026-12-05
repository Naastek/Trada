# Dependency security status

当前依赖状态以 lockfile 和当次审计结果为准。

## Production dependency gate

```bash
npm audit --omit=dev --workspaces
```

生产依赖图在部署前须保持零已知漏洞。使用常规兼容升级配合构建/测试验证，禁止在工作区执行 `npm audit fix --force`。

Vite 和 `@vitejs/plugin-react` 仅用于前端构建；后端 `tsx` 仅用于开发环境，生产服务与 Seal 的 `assets:recompress` 均运行编译后的 JavaScript（由 `trada/tooling/scripts/check-boundaries.test.mjs` 守卫）。

## 现行依赖约束

### ExcelJS / uuid override

根 `package.json` 将 `exceljs` 固定在 `4.4.0` 作为解析锚点，并对 `exceljs -> uuid@11.1.1` 施加 scoped override，以规避旧版 `uuid ^8.3.0` 漏洞。变更这两个包时：

- 执行干净的 `npm ci` 与 `npm ls uuid exceljs --all --workspaces --depth=3`，确认退出码为 0 且 `uuid@11.1.1` 标记为 `overridden`。
- 保持 ExcelJS 消费者（含 Expenses 报销明细导出、Stoka 导出/兼容测试）的构建、测试与生产审计通过。
- 保留根 `exceljs` 锚点或与 scoped override 同步移除。

### 开发期 advisory（drizzle-kit）

开发依赖链 `drizzle-kit -> @esbuild-kit/esm-loader -> @esbuild-kit/core-utils -> esbuild` 仅用于本地迁移生成 CLI，不进入生产依赖图；当前受影响状态以当次 `npm audit` 为准。不要强行降级 `drizzle-kit` 或跨主版本强行覆盖 `esbuild`；升级后须验证 `db:generate`、迁移、构建与测试。
