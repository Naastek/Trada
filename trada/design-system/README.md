# @trada/ui

`@trada/ui` 拥有全站 10 个运行中前端共享的业务无关 UI 原语、语义令牌、自托管字体（`/trada/fonts/`）、动效与会话硬门禁。唯一完整 UI 规范与例外登记见 [docs/ui/trada-ui-design-system.md](../../docs/ui/trada-ui-design-system.md)，硬约束速查见 [DESIGN.md](../../DESIGN.md)，全部公开入口与交互原语速查见 [`llms.txt`](./llms.txt) 与 `package.json#exports`。

## 边界与准入原则

- **声明入口消费**：消费方只能导入 `package.json#exports` 声明的 `@trada/ui/<entry>`，禁止深导 `trada/design-system/src/*`。
- **零业务侵入**：不存放业务数据、业务权限、API 请求、凭据或生产配置；跨应用但含产品语义的模块留在 `frontend/integrations/*`。
- **准入标准**：新增原语须至少有 2 个长期活跃消费者、删去任一消费者不改变不变量，并登记入 [`catalog.json`](./catalog.json) 与补齐独立测试；修改既有原语须同步核查 `app-manifest.json` 全部运行中前端。
- **第三方声明**：自托管字体来源见 [src/styles/fonts/README.md](src/styles/fonts/README.md)，第三方标识归属见 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)。

## 验证命令

```bash
npm --workspace ./trada/design-system test
npm --workspace ./trada/design-system run lint
npm run lint:web
npm run build:web:apps
npm run check:architecture
```

浏览器回归夹具见 [test/browser/README.md](test/browser/README.md)。
