# Seal 前端（`@trada/seal-web`）

Seal（用印）前端工作台，侧栏按权限提供「工作台」「草稿箱」「用印归档」「印章与签名」（Folio 共享资产）与管理员可见「飞书集成」（广荟食品单飞书收口），支持精确 A4 毫米基准 PDF 用印画布、骑缝章切片与本人最新 3 单归档重编。

界面与毫米基准规则见 [DESIGN.md](../../../DESIGN.md) 与 [Seal 业务规则](../../../docs/domain/seal-rules.md)。

```bash
npm run dev:seal
npm --workspace ./frontend/apps/seal run test:run
npm --workspace ./frontend/apps/seal run lint
npm --workspace ./frontend/apps/seal run build
```
