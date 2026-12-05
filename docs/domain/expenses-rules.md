# Expenses 业务规则

定义 Expenses（报销）的飞书单连接口径、数据隔离与打印边界；广荟飞书运维配置见 [expenses-feishu-setup.md](../integrations/expenses-feishu-setup.md)。

- **广荟单飞书收口**：上海实创飞书已退役，全站收口广荟食品飞书；管理员页拍平直达广荟配置与账号绑定管理，不展示多连接/多流程下拉（仅空库保留初始化建连）。历史审批与附件原样保留。
- **隐私隔离与归档**：报销记录按 `authUserId` 严格本人隔离（独立 SQLite），保留个人最近 6 笔完整归档与全附件 A4 合并打印；OCR/AI 仅生成待确认草稿不自动落账；缺失金额禁补 `0`。
- **PDF 排版硬约束**：`pdf-lib` + `subset-font` + `NotoSansSC` 嵌入字体必须传 `features: PDF_SAFE_FONT_FEATURES` 禁用 OpenType GSUB 替代，防止拉丁数字混排宽度漂移冲出表格。
