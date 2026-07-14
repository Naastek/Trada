# Fapiao API

Fapiao 是共享的发票报销规则定义工具。所有活跃 PassAuth 账号均可使用；它不使用模块授权或业务角色。内置规则在 `server/data/rules.json`，SQLite 仅保存自定义类别/覆盖和审计记录。支持按开票项目拖拽调整默认规则，以及发票批量上传、分类审核、异常处理、行程单关联和 Excel/合并 PDF 导出的报销工作台；批量上传文件目录由 `FAPIAORULE_STORAGE_DIR` 配置，默认 `data/uploads`。单个文件上限 15 MiB，每次请求累计上限 48 MiB（请拆分为多次上传），每个批次最多 100 个文件、累计 80 MiB。

```bash
npm run dev
npm run test:run
```
