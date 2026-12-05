# @trada/logistics-pdf-renderer

FormDesk（制单）与 Pacta（合同履约）同源共享的物流单据 PDF 渲染包，基于 `@trada/formdesk-domain` 生成正式横版 A4《提货委托书》（整单一张）与《送货单》（按车分页）PDF。

本包只负责无状态的单据 HTML/PDF 渲染，不持有业务数据库、权限校验或签章存储。

```bash
npm --workspace ./packages/logistics-pdf-renderer run build
```
