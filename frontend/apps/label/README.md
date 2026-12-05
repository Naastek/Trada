# Label 前端（`@trada/label-web`）

Label（标签）前端工作台，提供左侧 A4 毫米绝对尺寸打印画布（支持多页滚动与裁切 3mm 阻断提示）+ 右侧当前样品编辑栏，读取 Folio 在用主体与联系人，保存按当前 PassAuth 账号隔离的个人模板。

界面与实体打印约束见 [DESIGN.md](../../../DESIGN.md) 与 [Label 业务规则](../../../docs/domain/label-rules.md)。

```bash
npm run dev:label
npm --workspace ./frontend/apps/label run test:run
npm --workspace ./frontend/apps/label run lint
npm --workspace ./frontend/apps/label run build
```
