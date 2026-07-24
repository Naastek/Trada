# Expenses × 飞书费用报销配置

Expenses 通过企业自建应用直接创建飞书原生审批实例。飞书审批定义必须先由企业管理员在审批管理后台创建、发布并启用；Expenses 不调用“创建审批定义”接口。

## 飞书开放平台

1. 创建企业自建应用，取得 App ID / App Secret。
2. 开通“访问审批应用”以及创建、读取原生审批实例所需权限；如需稳定取得 `user_id`，同时开通对应用户 ID 字段权限。
3. 在安全设置中添加 OAuth 回调地址：

   ```text
   https://111.231.23.215/trada/expenses/api/feishu/oauth/callback
   ```

4. 发布应用并把使用范围覆盖所有报销用户。

## 审批事件回调

Expenses 使用审批实例事件同步审批状态，并从手工提交的测试审批中学习飞书原生收款账户的真实控件值。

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

回调只同步 `approval_code`、`instance_code`、申请人 ID 和状态，先在 3 秒内确认接收，再异步拉取实例详情；重复事件按 `instance_code` 去重，失败事件间隔至少一分钟重试，连续失败 5 次后停止自动重试并在配置页显示数量。同一实例后续从 `PENDING` 更新为 `APPROVED` 时会保留最新终态；Expenses 自己创建但尚未终态的审批还会每分钟拉取一次实例状态，作为回调遗漏的兜底。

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

飞书原生“收款账户” `account` 控件可以继续使用。审批定义接口不会返回其动态账户选项，因此每个已匹配用户需要先在飞书手工提交一笔测试审批；Expenses 收到事件后会拉取实例详情，仅在身份首次绑定或更换飞书用户后写入一次该用户账户控件的原始值，后续事件不会覆盖，数据加密保存且页面只显示“已同步/待同步”。如果测试审批早于事件订阅，用户可在身份区填写飞书页面显示的审批编号补同步；服务端只查询当前绑定飞书用户的已通过审批，并同时校验 Approval Code、申请人 `user_id` 和原生 `account` 控件。普通单选 `radio/radioV2` 仍按静态选项配置。

在 Expenses“飞书集成”中填写 App ID、App Secret、Verification Token 和 Approval Code 后，可点击“读取审批定义”。服务端会使用管理员当前的加密草稿读取真实审批定义，自动识别并回填 8 个控件 ID 和报销类型选项；普通单选收款账户也会回填静态选项，原生 `account` 则提示通过测试审批自动同步。读取后检查分类映射，保存加密配置，点击“校验审批定义”和“订阅审批事件”。管理员为每个 Expenses 分类选择对应报销类型；每位用户完成 OAuth 或管理员用户匹配后，在飞书提交一笔测试审批即可同步原生账户。

平台管理员还可进入独立的“飞书用户匹配”页面，查看并维护完整的 `Trada authUserId → 飞书 user_id → 收款账户` 列表。列表中的 Trada 用户来自 PassAuth 账号中心，服务端保存前会再次校验账号有效且已开通 Expenses，但匹配关系只保存在 Expenses 数据库；用户提交审批时，服务端按当前登录会话的 `authUserId` 查找匹配并把对应飞书 `user_id` 作为审批发起人，前端不能覆盖发起身份。管理员维护的身份不可由用户 OAuth 覆盖；提交确认框会显示实际飞书用户，若身份或收款账户在预览后变化，服务端会要求重新预览。一个飞书 `user_id` 只能匹配一个 Trada 用户。

Expenses 会在服务端强制所有当前分类与飞书报销类型完整、一一对应：不能遗漏分类，两个 Expenses 分类也不能共用同一个飞书选项 ID。费用明细的“内容”使用飞书选项的实际显示名称，不依赖它与 Expenses 分类同名。

点击“校验审批定义”时，Expenses 会实时读取飞书审批定义，确认：

- 8 个控件 ID 均存在；
- 控件类型符合预期；
- 已配置的报销类型选项 ID 存在。

工作台每次预览提交时还会重新读取审批定义。普通单选账户会确认选项仍存在；原生账户会确认当前用户已有加密样本，并将预览与账户绑定更新时间绑定，账户变化后必须重新预览。顶层或嵌套在费用明细 `fieldList` 内的 `connect` 关联审批都会在确认框中提供选项；必填关联审批没有当前用户的已通过候选项时禁止提交。服务端会再次校验申请人、审批状态和允许关联的审批定义，并把明细内的 `connect` 写入对应明细行。最后仍应使用测试账号提交一笔最小金额审批，检查飞书实际流程、审批人和收款账户是否符合公司配置。

## 服务器环境

生产环境必须配置独立的高强度密钥：

```text
EXPENSES_FEISHU_SECRET_KEY=<至少 32 字节的随机值>
```

该密钥用于 AES-256-GCM 加密数据库中的 App Secret、Verification Token 和原生收款账户样本，不进入 Git、页面响应或日志。当前密文没有跨密钥自动迁移能力；更换密钥前必须先迁移旧密文，否则已有配置和账户样本无法解密。

## 提交行为

- `review`：工作台先展示报销事由、分类明细、金额、附件和关联审批，用户确认后由 Expenses 创建飞书审批。
- `automatic`：工作台点击“提交飞书审批”后直接创建审批；存在必选的关联审批时仍会展示选择框。
- Excel 和 PDF 在同一个批次版本快照中生成，上传到飞书审批附件控件。
- 每个批次版本持久化唯一 uuid；重复点击或网络重试不会再创建第二个审批实例。
- 飞书返回的 `instance_code` 会保存到 Expenses，作为提交回执。
- 当前用户可在左侧“审批通知”看到“飞书审批上传成功”；飞书状态变为 `APPROVED` 后再看到“飞书审批已通过”。通知按 PassAuth `authUserId` 隔离，管理员也不会看到其他用户的审批。

创建审批实例和附件上传的官方说明：

- [创建审批实例](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/approval-v4/instance/create)
- [上传审批文件](https://open.larkoffice.com/document/server-docs/approval-v4/file/upload-files)
- [查看审批定义](https://open.feishu.cn/document/server-docs/approval-v4/approval/get)
