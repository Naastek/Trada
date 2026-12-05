# @trada/formdesk-domain

FormDesk（制单）与 Pacta（合同履约）同源共享的纯 TypeScript 物流单据领域解析包，承接派车原始文本解析、提货委托书/送货单草稿校验、自动回填与纸面合同编号提取等纯函数逻辑。

本包不含 I/O、数据库、React 或 Express 依赖；PDF 渲染位于 `packages/logistics-pdf-renderer`。
