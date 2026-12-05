# Expenses × 广荟食品飞书报销配置

Expenses（报销）全站唯一默认并收口为**广荟食品飞书**，直接向飞书原生审批发起实例。飞书审批定义须由企业管理员先在飞书审批管理后台创建、发布并启用；Expenses 不调用“创建审批定义”接口。

> 历史多飞书连接（已退役的上海实创）不再提供前端多连接/多流程切换下拉框，仅在空库场景保留初始化建连；已有历史审批记录与原连接读取语义按原样留存以保证历史回执可读。

## 飞书开放平台配置

1. 创建广荟食品企业自建应用，取得 App ID / App Secret。
2. 开通“访问审批应用”以及创建、读取、重新提交原生审批实例所需权限；如需稳定取得 `user_id`，同时开通对应用户 ID 字段权限。
3. 在安全设置中添加 OAuth 回调地址（真实公网域名/Origin 仅保存在仓库外服务器资料中，不写入仓库文档）：

   ```text
   <TRADA_PUBLIC_ORIGIN>/trada/expenses/api/feishu/oauth/callback
   ```

4. 发布应用并将可用范围覆盖所有需要报销的成员。

## 审批事件回调

1. 在飞书开放平台进入「开发配置 → 事件与回调 → 事件配置」，选择「将事件发送至开发者服务器（Webhook）」。
2. 请求地址填写：

   ```text
   <TRADA_PUBLIC_ORIGIN>/trada/expenses/api/integrations/feishu/events/<Expenses 连接 ID>
   ```

   连接 ID 可在 PassAuth「权限与组织 → 飞书集成 → Expenses 报销」页面查看（历史 `primary` 连接仍兼容不带连接 ID 的旧地址）。
3. 将 Verification Token 填入该连接配置（与 App Secret 同以 AES-256-GCM 加密保存且不回显）。
4. **Encrypt Key 必须保持为空**；Expenses 明确拒绝加密事件体，并对未加密事件执行 Verification Token、App ID、Tenant Key（已配置时）与事件类型校验。
5. 订阅「审批实例状态变更（`approval_instance`）」事件并保存回调地址，随后在 Expenses 配置页点击「订阅审批事件」。

回调在 3 秒内确认接收后异步拉取实例详情；重复事件按“连接 + `instance_code`”去重，失败间隔至少 1 分钟重试、连续失败 5 次停止自动重试并在配置页提示。对未达终态的本应用发起实例，服务端同时每分钟兜底轮询状态。

## 费用报销审批定义与控件映射

审批定义至少包含以下基础控件：

| Expenses 字段 | 飞书控件 |
| --- | --- |
| 报销事由 | 多行文本 `textarea` |
| 费用明细 | 明细 `fieldList` |
| 明细 / 报销类型 | 单选 `radio/radioV2` |
| 明细 / 内容 | 单行文本 `input` |
| 明细 / 日期 | 日期 `date` |
| 明细 / 金额 | 金额 `amount`（兼容 `number`；优先精确匹配名为「金额」的控件） |
| 报销款收款账户 | 多行文本 `textarea`（兼容 `input`） |
| 附件 | 附件 `attachment/attachmentV2` |

### 收款账户文本控件硬约束

飞书官方将原生收款账户控件 `account` 列为“创建审批实例 API 不支持”。Expenses 拒绝向 `account` 控件回放或建单，读取/校验发现原生 `account` 时直接报错阻断。

- 报销成员在工作台维护本人固定三行文本收款账户（户名、收款人账号、开户行），按 `authUserId` 隔离并以 AES-256-GCM 加密存储，审计日志不记录账户明文。
- 文本收款账户遵循飞书顶层 `display_condition`（例如广荟仅在「报销方式 = 银行转账」时显示并必填）；无法安全解析的条件拒绝预览和提交，不猜测账户是否可见。

### 管理员配置与账号绑定

- 平台管理员进入 PassAuth「权限与组织 → 飞书集成 → Expenses 报销」，页面拍平直达广荟连接配置详情与「账号绑定管理」（不展示多连接切换下拉框）。
- 填写 App ID、App Secret、Verification Token 和 Approval Code 后，点击「读取审批定义」自动回填基础控件 ID、报销类型选项及动态字段（如「所属公司」），检查分类映射后保存并执行「校验审批定义」与「订阅审批事件」。
- 成员可通过个人层「我的飞书账号」OAuth 绑定，或由管理员在「账号绑定管理」维护 `authUserId → 飞书 user_id` 映射（管理员维护的身份不可被用户 OAuth 覆盖；同一连接内一个飞书 `user_id` 仅绑定一个 Trada 账号）。提交时服务端按当前登录会话 `authUserId` 解析发起人，前端不可伪造。

### 动态字段与关联审批（`connect`）

- 每次预览与提交实时读取飞书审批定义，动态呈现顶层及明细内额外必填字段与条件字段（如选择「增值税专票」后展开不含税金额、税率与税额）。预览结果绑定连接版本、身份与收款账户更新时间，任一项变化必须重新预览。
- 顶层及明细内的 `connect` 关联审批由服务端实时核验候选流程定义、申请人与 `APPROVED` 状态：差旅费匹配允许的差旅/出差申请，交通费匹配外出申请，招待费与团建费匹配「活动经费申请」并按活动经费类型精确区隔（广荟「其他（请说明）」为独立类型，不自动归入任一报销分类）。

## 服务器密钥约束

生产环境必须配置至少 32 字节的高强度随机密钥，不进入 Git 或日志：

```text
EXPENSES_FEISHU_SECRET_KEY=<至少 32 字节随机值>
```

该密钥用于 AES-256-GCM 加密 App Secret、Verification Token 及用户文本收款账户；当前不支持跨密钥自动迁移，更换密钥前必须先迁移密文。

## 双层附件、页码与 6 笔历史归档

- **双层附件与连续页码**：
  - 附件分为「整单附件」（批次级，含自动分流的出租车行程单）与「发票附件」（单张发票级）；两者均不参与发票分类或金额合计。
  - 导出与提交飞书时，每张发票挂载的 JPG / PNG / PDF 附件紧跟该发票无损合并进报销附件 PDF，并在底部增量信息栏右侧标注全 PDF 连续页码（不覆盖票面与附件原图）；其他格式发票附件加序号前缀独立上传，整单附件按原名独立上传。
  - `报销明细.xlsx` 的「发票附件」列精确标注每张发票对应附件的 PDF 页码与独立附件名（不列整单附件）。
- **提交幂等与个人 6 笔历史归档**：
  - 每个批次版本持久化唯一 `uuid`，重复点击或网络重试不重复建单；记录按 `authUserId` 严格隔离，管理员亦不可越权查看他人报销。
  - 个人「报销历史」默认保留最近 **6 笔**完整归档（含审批单、报销明细表与全附件一键无损合并打印）；超出 6 笔的较早记录清理明细文件转存为 `pruned` 摘要（保留核心回执信息，不可再打开原明细或重提）。

## 退回修改与原流程重提

- 当审批仍为 `PENDING` 且飞书详情同时存在退回记录与发起人待处理发起节点任务时，开放「修改后重新提交」（不单凭 `reverted` 字段判定）。
- 重提创建独立修改稿并复制原票据与附件（计入账号存储配额，保留原批次和原件），调用飞书 `POST /open-apis/approval/v4/tasks/resubmit?user_id_type=user_id` 沿原连接、原审批定义、原发起人与原审批实例重新提交。
- 发送结果不明时锁定修改稿，严禁重复点击或重启自动重发，仅在远端状态与表单指纹足以确认时回写本地回执。

参考飞书开放平台文档：[创建审批实例](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/approval-v4/instance/create)、[上传审批文件](https://open.larkoffice.com/document/server-docs/approval-v4/file/upload-files)、[查看审批定义](https://open.feishu.cn/document/server-docs/approval-v4/approval/get)、[重新提交审批任务](https://open.feishu.cn/document/server-docs/approval-v4/task/resubmit)。
