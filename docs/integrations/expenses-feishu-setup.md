# Expenses × 飞书费用报销配置

Expenses 不再通过 OpenAPI 直接创建审批实例。工作台完成检查和导出后，通过飞书官方 AppLink 打开原生审批发起页；收款账户、关联审批和最终提交均在飞书原流程中完成。飞书审批定义必须先由企业管理员在审批管理后台创建、发布并启用。

## 飞书开放平台

1. 创建企业自建应用，取得 App ID / App Secret。
2. 开通“访问审批应用”以及创建、读取原生审批实例所需权限；如需稳定取得 `user_id`，同时开通对应用户 ID 字段权限。
3. 在安全设置中添加 OAuth 回调地址：

   ```text
   https://111.231.23.215/trada/expenses/api/feishu/oauth/callback
   ```

4. 发布应用并把使用范围覆盖所有报销用户。

## 审批事件回调

Expenses 使用审批实例事件，把用户从 AppLink 打开并在飞书提交的审批关联回当前报销批次。

1. 在飞书开放平台进入“开发配置 → 事件与回调 → 事件配置”。
2. 选择“将事件发送至开发者服务器（Webhook）”。
3. 请求地址填写：

   ```text
   https://111.231.23.215/trada/expenses/api/integrations/feishu/events
   ```

4. 将平台显示的 Verification Token 填入 Expenses“飞书集成”；该值与 App Secret 一样加密保存且不会回显。
5. Encrypt Key 必须保持为空；Expenses 会明确拒绝加密事件体，并对未加密事件执行 Verification Token、App ID、Tenant Key（已配置时）和事件类型校验。
6. 添加“审批实例状态变更（`approval_instance`）”事件并保存回调地址。
7. 在 Expenses 保存连接后点击“订阅审批事件”，由服务端订阅当前 Approval Code。

回调只同步 `approval_code`、`instance_code`、申请人 ID 和状态，先在 3 秒内确认接收，再异步拉取实例详情；重复事件按 `instance_code` 去重，失败事件间隔至少一分钟重试，连续失败 5 次后停止自动重试并在配置页显示数量。为避免错配，同一 Trada 用户同时只能有一个“等待飞书提交”的批次，30 分钟后自动过期；回调还必须同时匹配 Approval Code 和已绑定的飞书 `user_id`。

## 费用报销审批定义

审批定义至少需要以下控件：

| Expenses 字段 | 飞书控件 |
| --- | --- |
| 报销事由 | 多行文本 `textarea` |
| 费用明细 | 明细 `fieldList` |
| 明细 / 报销类型 | 单选 `radio/radioV2` |
| 明细 / 内容 | 单行文本 `input` |
| 明细 / 日期 | 日期 `date` |
| 明细 / 金额 | 金额 `amount` |
| 收款账户 | 原生账户 `account`，或单选 `radio/radioV2` |
| 附件 | 附件 `attachment/attachmentV2` |

飞书原生“收款账户” `account` 控件可以原样保留。它不嵌入 Expenses，Expenses 也不读取、复制或替用该控件；用户进入飞书官方审批页后，由飞书按企业配置和当前飞书身份显示可用账户。`connect` 关联审批同样在该官方页面选择。

在 Expenses“飞书集成”中填写 App ID、App Secret、Verification Token、Approval Code 和“审批定义 ID（飞书发起页）”。Approval Code 用于 API 校验与事件匹配；审批定义 ID 是数字 ID，用于 AppLink 打开指定流程的发起页，两者不是同一个值。定义 ID 可从飞书审批管理后台该流程的编辑页 URL 取得。保存后点击“校验审批定义”和“订阅审批事件”。

平台管理员还可进入独立的“飞书用户匹配”页面，维护 `Trada authUserId → 飞书 user_id` 关系。该关系只保存在 Expenses 数据库，用于校验回调申请人是否与正在等待的 Trada 用户一致；账户选择不再是该匹配的一部分。一个飞书 `user_id` 只能匹配一个 Trada 用户。

Expenses 会在服务端强制所有当前分类与飞书报销类型完整、一一对应：不能遗漏分类，两个 Expenses 分类也不能共用同一个飞书选项 ID。费用明细的“内容”使用飞书选项的实际显示名称，不依赖它与 Expenses 分类同名。

点击“校验审批定义”时，Expenses 会实时读取飞书审批定义，确认：

- 8 个控件 ID 均存在；
- 控件类型符合预期；
- 已配置的报销类型选项 ID 存在。

工作台的确认框只展示批次摘要和需要在飞书选择的 `connect` 控件名称，不会在 Expenses 内渲染飞书控件。由于 AppLink 不提供将 Expenses 数据预填入表单的通用参数，用户需要先导出 Excel/PDF，再在飞书原生页面中填写表单、选择账户和关联审批、上传附件并提交。

## 服务器环境

生产环境必须配置独立的高强度密钥：

```text
EXPENSES_FEISHU_SECRET_KEY=<至少 32 字节的随机值>
```

该密钥用于 AES-256-GCM 加密数据库中的 App Secret 和 Verification Token，不进入 Git、页面响应或日志。当前密文没有跨密钥自动迁移能力；更换密钥前必须先迁移旧密文。

## 提交行为

- 点击工作台“提交飞书审批”后，Expenses 先校验批次并显示确认弹窗；只有点击“打开飞书审批”时，服务端才记录当前批次正在等待飞书提交，成功后以 `303` 跳转官方 AppLink。该流程不创建空白中转页，也不会在登记失败或批次已关联审批时误开新的发起页。正式启用连接前必须填写审批后台编辑页 URL 中的纯数字审批定义 ID；缺失或格式错误会直接提示。
- 用户在飞书原生页面完成表单、账户、`connect`、附件和最终提交；Expenses 不自动点击提交。
- 审批事件返回后，Expenses 用 Approval Code 和飞书申请人将 `instance_code` 关联回待提交批次。
- 当前用户可在左侧“审批通知”看到提交和通过状态，通知按 PassAuth `authUserId` 隔离。

官方说明：

- [打开审批发起页 AppLink](https://open.feishu.cn/document/applink-protocol/supported-protocol/open-an-approval-page?lang=zh-CN)
- [查看审批定义](https://open.feishu.cn/document/server-docs/approval-v4/approval/get)
