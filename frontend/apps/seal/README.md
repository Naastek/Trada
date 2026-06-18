# Seal 用印归档

Seal 是 Trada 平台下的用印归档应用。它负责 OA 审批截图留档、合同上传、PDF 预览内盖章、签名、日期、骑缝章和归档搜索。

## 本地运行

```bash
npm --workspace ./backend/apps/seal run dev
npm --workspace ./frontend/apps/seal run dev
```

- 前端：http://127.0.0.1:5177
- 后端：http://127.0.0.1:8792

运行时数据按应用隔离：Seal 的合同文件、截图、签章资产、归档 PDF、搜索索引和审计日志只属于 Seal，不写入 PassAuth、FormDesk 或 Stoka。

## 验证

```bash
npm --workspace ./frontend/apps/seal run test:run
npm --workspace ./frontend/apps/seal run lint
npm --workspace ./frontend/apps/seal run build
```
