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
| 收款账户 | 单选 `radio/radioV2` |
| 附件 | 附件 `attachment/attachmentV2` |

在 Expenses“飞书集成”中填写 App ID、App Secret 和 Approval Code 后，可点击“读取审批定义”。服务端会使用管理员当前的加密草稿读取真实审批定义，自动识别并回填 8 个控件 ID、报销类型选项和收款账户选项；无法按字段名称唯一识别的控件会要求管理员调整审批定义后重试。读取后检查分类映射，再保存加密配置并点击“校验审批定义”。管理员为每个 Expenses 分类选择对应报销类型；每位用户 OAuth 绑定后，从下拉列表选择自己的收款账户。

平台管理员还可进入独立的“飞书用户匹配”页面，查看并维护完整的 `Trada authUserId → 飞书 user_id → 收款账户` 列表。列表中的 Trada 用户来自 PassAuth 账号中心，服务端保存前会再次校验账号有效且已开通 Expenses，但匹配关系只保存在 Expenses 数据库；用户提交审批时，服务端按当前登录会话的 `authUserId` 查找匹配并把对应飞书 `user_id` 作为审批发起人，前端不能覆盖发起身份。管理员维护的身份不可由用户 OAuth 覆盖；提交确认框会显示实际飞书用户，若身份或收款账户在预览后变化，服务端会要求重新预览。一个飞书 `user_id` 只能匹配一个 Trada 用户。

Expenses 会在服务端强制所有当前分类与飞书报销类型完整、一一对应：不能遗漏分类，两个 Expenses 分类也不能共用同一个飞书选项 ID。费用明细的“内容”使用飞书选项的实际显示名称，不依赖它与 Expenses 分类同名。

点击“校验审批定义”时，Expenses 会实时读取飞书审批定义，确认：

- 8 个控件 ID 均存在；
- 控件类型符合预期；
- 已配置的报销类型选项 ID 存在。

工作台每次预览提交时还会重新读取审批定义，并额外确认当前用户的收款账户选项仍存在。这是代码侧能完成的最强实时确认；最后仍应使用测试账号提交一笔最小金额审批，检查飞书实际流程、审批人和收款账户是否符合公司配置。

## 服务器环境

生产环境必须配置独立的高强度密钥：

```text
EXPENSES_FEISHU_SECRET_KEY=<至少 32 字节的随机值>
```

该密钥只用于 AES-256-GCM 加密数据库中的 App Secret，不进入 Git、页面响应或日志。更换密钥前必须制定旧密文迁移方案，否则已有 App Secret 无法解密。

## 提交行为

- `review`：工作台先展示报销事由、分类明细、金额和附件，用户确认后由 Expenses 创建飞书审批。
- `automatic`：工作台点击“提交飞书审批”后直接创建审批，不再显示第二次确认。
- Excel 和 PDF 在同一个批次版本快照中生成，上传到飞书审批附件控件。
- 每个批次版本持久化唯一 uuid；重复点击或网络重试不会再创建第二个审批实例。
- 飞书返回的 `instance_code` 会保存到 Expenses，作为提交回执。

创建审批实例和附件上传的官方说明：

- [创建审批实例](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/approval-v4/instance/create)
- [上传审批文件](https://open.larkoffice.com/document/server-docs/approval-v4/file/upload-files)
- [查看审批定义](https://open.feishu.cn/document/server-docs/approval-v4/approval/get)
