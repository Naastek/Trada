# Seal × 飞书用印集成：开放平台配置调研

> 调研日期：2026-07-18
> 范围：仅核对 Seal 当前实现实际调用的飞书开放平台 API。本文不包含任何真实 App Secret、Verification Token 或生产凭证。

## 结论

- 每个飞书租户创建一个“企业自建应用”。两个飞书租户需要分别创建、授权、发布和配置各自的应用；Seal 可同时保存多个连接。
- 一个飞书租户并不等于一个公司主体。公司主体由审批表单里的“公司主体”控件决定，再由 Seal 管理页映射到公司文件夹和对应印章。
- 当前每个 Seal 飞书连接只配置一个 `approvalCode`。同一租户若有多个用印审批定义，需要配置多个连接（可复用同一个租户的 App ID/App Secret，但使用不同 connection ID、Approval Code 和对应回调地址），或后续扩展为一个连接支持多个审批定义。
- 事件订阅必须同时完成两层配置：
  1. 开放平台控制台添加“审批实例状态变更（`approval_instance`）”事件；
  2. 应用调用 `POST /open-apis/approval/v4/:approval_code/subscribe` 订阅指定审批定义。Seal 会在服务启动时自动执行第 2 步。
- Seal 当前只支持未加密的 HTTP Webhook 事件体，通过 Verification Token 校验来源。飞书事件配置里不要填写 Encrypt Key，否则 Seal 无法解密 `encrypt` 字段。
- Seal 当前按审批实例响应的 `form[].id` 匹配控件，不读取 `form[].custom_id`。即使在审批开发者模式设置了控件自定义 ID，也不能直接把 `custom_id` 填入 Seal；必须从真实审批实例详情响应中复制 `id`。

## 1. 每个飞书租户创建企业自建应用

在每个租户内分别执行：

1. 登录[飞书开发者后台](https://open.feishu.cn/app)。
2. 选择“创建企业自建应用”，填写应用名称、描述和图标。
3. 在“凭证与基础信息”取得 App ID 和 App Secret。App Secret 只进入 Seal 生产环境变量，不进入 Seal 管理页面、Git 或文档。
4. 在“权限管理”申请下述权限。
5. 在“事件与回调”配置 Webhook 和事件。
6. 在“安全设置”配置 OAuth 重定向 URL。
7. 创建版本、设置可用范围并发布，等待租户管理员审核。权限或安全配置修改后也要重新发布，才能在正式租户生效。

官方依据：

- [应用类型与能力：单一企业使用应创建企业自建应用](https://open.feishu.cn/document/home/app-types-introduction/overview)
- [原生审批接入指南：创建应用、开通审批权限、配置审批事件](https://open.feishu.cn/document/ukTMukTMukTM/uIjN4UjLyYDO14iM2gTN)
- [浏览器网页接入指南：重定向 URL、OAuth 授权和发布要求](https://open.feishu.cn/document/sso/web-application-end-user-consent/guide)

## 2. 权限清单

### 2.1 必需权限

| 开放平台权限 | 权限 Key | Seal 使用位置 | 原因 |
| --- | --- | --- | --- |
| 查看、创建、更新、删除审批应用相关信息 | `approval:approval` | 订阅审批定义；读取单个审批实例 | 飞书官方原生审批接入指南明确使用该权限；它覆盖 Seal 当前的审批订阅和实例详情调用 |
| 获取用户 user ID | `contact:user.employee_id:readonly` | 实例请求使用 `user_id_type=user_id`；用户绑定优先保存 `user_id` | 保证审批实例、事件和 OAuth 用户信息返回稳定的租户级 `user_id` |

说明：

- `approval:approval` 权限范围较宽。飞书接口文档同时列出了更细的“原生审批定义/实例”权限选项，但当前官方接入指南给出的、可同时覆盖 Seal 两个审批 API 的明确权限 Key 是 `approval:approval`。如租户安全策略要求最小权限，可在开放平台 API 调试台分别打开“订阅审批事件”和“获取单个审批实例详情”，选取两接口共同允许的细粒度权限；切换前必须实测两接口均成功。
- 获取用户信息接口本身无必需 API 权限，但 `user_id` 是敏感字段，只有开通“获取用户 user ID”字段权限才保证返回。Seal 可以回退到 `open_id`，但审批事件、实例和 OAuth 三处若返回的 ID 类型不一致，会导致申请人无法匹配，因此生产配置应开通该字段权限。

官方依据：

- [审批概述：审批 API、订阅 API、事件和所需权限](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/approval-v4)
- [获取单个审批实例详情](https://open.feishu.cn/document/server-docs/approval-v4/instance/get?lang=zh-CN)
- [如何获取用户 User ID](https://open.feishu.cn/document/faq/trouble-shooting/how-to-obtain-user-id)
- [获取用户信息：接口无必需 scope，但 user_id 有字段权限要求](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/authen-v1/user_info/get)

### 2.2 条件权限：仅 token 型附件需要

Seal 的附件下载有两条路径：

1. 审批实例返回飞书/飞书 CDN HTTPS 地址：Seal 直接在链接有效期内下载，不调用 Drive 下载 API。
2. 表单值只返回 `file_token`：Seal 调用 `GET /open-apis/drive/v1/files/:file_token/download`，此时应用必须开通该接口列出的任一文件下载权限，并且应用身份本身要拥有目标文件的下载资源权限。

建议在开放平台权限管理中选择只读的“查看、评论和下载云空间中所有文件”或“查看和下载云空间中的文件”，不要为下载附件申请编辑权限。若审批统一使用原生“附件”控件，官方实例详情说明 `attachmentV2.value` 返回有效期 12 小时的附件地址，通常走第 1 条路径，可先不申请 Drive 权限。

官方依据：[下载云空间文件：权限、资源授权与频控](https://open.feishu.cn/document/server-docs/docs/drive-v1/download/download?lang=zh-CN)。

### 2.3 不需要的权限/能力

- 不需要机器人能力。
- 不需要创建、同意、拒绝或撤回审批实例的权限。
- 不需要通讯录全量读取权限。
- 不需要向飞书上传文件的权限。
- OAuth 用户绑定仅调用基础用户信息，不读取手机号或邮箱，不应申请对应字段权限。

## 3. 飞书审批定义配置

### 3.1 审批表单建议

每个用印审批定义至少包含：

| Seal 字段 | 飞书建议控件 | 约束 |
| --- | --- | --- |
| 公司主体 | 单选 `radio/radioV2` | 必须且只能选一个；租户与公司主体无绑定关系 |
| 印章类型 | 多选 `checkbox/checkboxV2`（单选也可） | 至少一个；支持多个普通印章，骑缝章仍由 Seal 盖章界面添加并受允许印章集合约束 |
| 用印事由 | 单行或多行文本 | 建议必填 |
| 附件 | 原生附件 `attachmentV2` | 支持 PDF、Word、PNG、JPG、JPEG；图片会规范化为单页 PDF，一个附件会生成一个 Seal 用印任务 |
| 标题 | 单行文本，可选 | 未配置时 Seal 使用“飞书用印审批 + instance code” |

审批流程要正常发布并启用，审批结束状态必须为 `APPROVED`。Seal 会忽略 PENDING、REJECTED、CANCELED 等事件，并在导入前再次读取实例确认状态。

### 3.2 取得 Approval Code

1. 用企业管理员账号打开[审批管理后台开发者模式](https://www.feishu.cn/approval/admin/approvalList?devMode=on)。
2. 找到用印审批并进入编辑页面。
3. 从浏览器地址栏复制 `definitionCode=` 后面的值，例如 `definitionCode=...`；该值就是 `approvalCode`。
4. 每个租户/审批定义分别记录，不要把租户 A 的 Code 配给租户 B 的应用。

官方依据：[审批概述：什么是 Approval Code 及其获取方式](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/approval-v4)。

### 3.3 取得控件 ID 和选项映射值

当前 Seal 实现只查找 `form[].id`，不查找 `custom_id`。最可靠的取值方式：

1. 在飞书中提交一条完整测试审批并让它通过。
2. 在开放平台 API 调试台调用[获取单个审批实例详情](https://open.feishu.cn/document/server-docs/approval-v4/instance/get?lang=zh-CN)，传入该实例的 `instance_code`，并设置 `user_id_type=user_id`。
3. 解析响应里的 `data.form` JSON。
4. 对公司、印章、事由、附件和标题控件分别复制 `id`，填入 Seal“飞书集成”页面。
5. 公司主体和印章映射键应复制测试实例里该控件的实际 `value`：普通静态单选/多选通常返回选项文本；关联外部选项时才返回选项 ID。不要仅凭审批编辑器显示内容猜测。

官方文档同时展示 `id` 和 `custom_id`，并说明单选/多选普通选项返回选项文本、外部选项返回选项 ID；附件 `attachmentV2` 返回附件地址。参见[审批实例控件值说明](https://open.feishu.cn/document/server-docs/approval-v4/instance/get?lang=zh-CN)。

> 实现注意：若未来希望管理员直接维护稳定的自定义控件 ID，应修改 Seal 的 `widgetValue` 同时匹配 `widget.id` 与 `widget.custom_id`，并补回归测试。在完成该代码变更前，必须使用实例响应中的 `id`。

### 3.4 线下用章选项

某些印章类型无法电子用印时，在对应飞书连接的 Seal“飞书集成”页面，把该审批选项勾选为“线下用章选项”。该配置按**连接和飞书选项 ID**保存，不按印章显示名称全局匹配，因此不会影响其他租户的同名选项。

- 混选电子章与线下章时，Seal 只创建电子章任务；任务事由会明确说明另有线下事项，线下事项不代表已完成。
- 全部选择线下章时，Seal 不下载附件、不创建任务，也不会进入失败重试；事件和操作日志会保留“线下用章跳过”的幂等记录。
- Seal 会保存选项 ID 与当时的名称；每次导入都会核验当前审批定义。名称变更、重名或缺失时会拒绝导入，管理员须重新保存映射。
- 未配置映射且未标为线下的任何新选项继续拒绝导入，不能用显示名称绕过校验。

## 4. Webhook 事件订阅配置

### 4.1 每个连接的请求 URL

生产公网路由格式：

```text
https://111.231.23.215/trada/seal/api/integrations/feishu/<connectionId>/events
```

例如 connection ID 为 `tenant-a` 时：

```text
https://111.231.23.215/trada/seal/api/integrations/feishu/tenant-a/events
```

步骤：

1. 开发者后台进入“开发配置 → 事件与回调 → 事件配置”。
2. 选择“将事件发送至开发者服务器（Webhook）”。Seal 当前没有接入飞书 SDK 长连接。
3. 填写该租户连接对应的请求 URL。
4. 将控制台显示的 Verification Token 原样保存到该连接的服务器配置。
5. Encrypt Key 保持为空；当前 Seal 不解析加密事件体。
6. 保存请求 URL。飞书发送 URL 校验 challenge 时，Seal 会校验 token 并原样返回 `{ "challenge": "..." }`。
7. 添加“审批实例状态变更（`approval_instance`）”事件。

仅在控制台添加事件还不够。Seal 服务启动后还会以 `tenant_access_token` 调用：

```http
POST https://open.feishu.cn/open-apis/approval/v4/:approval_code/subscribe
```

应用只有同时配置事件和订阅具体 Approval Code，才能收到该审批定义的实例状态变更。

官方依据：

- [原生审批接入指南：控制台添加 approval_instance，并调用审批定义订阅接口](https://open.feishu.cn/document/ukTMukTMukTM/uIjN4UjLyYDO14iM2gTN)
- [审批概述：审批实例状态变更事件与订阅 API](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/approval-v4)

## 5. OAuth 用户绑定配置

### 5.1 重定向 URL

每个连接使用独立的精确回调地址：

```text
https://111.231.23.215/trada/seal/api/integrations/feishu/<connectionId>/oauth/callback
```

在该飞书应用的“开发配置 → 安全设置 → 重定向 URL”中加入完全相同的 URL，包括协议、主机、路径和 connection ID。Seal 发起授权与换取 token 时都会使用该精确值，不一致会导致 OAuth 失败。

当前流程：

1. 已登录 Seal 的用户选择一个飞书连接并点击绑定。
2. Seal 跳转到 `https://accounts.feishu.cn/open-apis/authen/v1/authorize`。
3. 飞书回调携带 `code` 和 Seal 签名的 `state`。
4. Seal 调用 `POST /open-apis/authen/v2/oauth/token` 换取 `user_access_token`。
5. Seal 调用 `GET /open-apis/authen/v1/user_info` 获取姓名、`user_id/open_id` 和 `tenant_key`，绑定到当前 Trada 用户。

Seal 当前授权 URL 没有显式传 `scope`。这满足“获取基础登录用户信息”的流程；`user_info` 官方标明无必需 scope。生产仍应在应用级开通“获取用户 user ID”字段权限，以保证审批实例和 OAuth 统一使用租户级 `user_id`。

官方依据：

- [浏览器网页接入指南](https://open.feishu.cn/document/sso/web-application-end-user-consent/guide)
- [获取用户信息](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/authen-v1/user_info/get)

## 6. Seal 服务器连接配置

飞书应用凭证属于环境级配置，不能从 Seal 页面录入。每个连接在 `SEAL_FEISHU_CONNECTIONS_JSON` 中至少需要：

```json
[
  {
    "id": "tenant-a",
    "name": "飞书主体 A",
    "appId": "<APP_ID>",
    "appSecret": "<APP_SECRET>",
    "verificationToken": "<VERIFICATION_TOKEN>",
    "approvalCode": "<APPROVAL_CODE>",
    "oauthRedirectUrl": "https://111.231.23.215/trada/seal/api/integrations/feishu/tenant-a/oauth/callback",
    "fields": {
      "company": "<FORM_WIDGET_ID>",
      "stampTypes": "<FORM_WIDGET_ID>",
      "reason": "<FORM_WIDGET_ID>",
      "attachments": "<FORM_WIDGET_ID>",
      "title": "<OPTIONAL_FORM_WIDGET_ID>"
    },
    "companyOptions": {
      "<ACTUAL_COMPANY_CONTROL_VALUE>": {
        "companyName": "示例公司",
        "folderId": "<SEAL_FOLDER_ID>"
      }
    },
    "stampMappings": {
      "<ACTUAL_COMPANY_CONTROL_VALUE>": {
        "<ACTUAL_STAMP_CONTROL_VALUE>": {
          "assetId": "<SEAL_LOGICAL_STAMP_ASSET_ID>",
          "stampName": "示例印章"
        }
      }
    },
    "ignoredStampOptionIds": ["<OFFLINE_STAMP_OPTION_ID>"]
  }
]
```

注意：生产启动校验要求 `fields`、`companyOptions`、`stampMappings` 初始值完整；`ignoredStampOptionIds` 可选。若在环境变量中首次提供线下选项 ID，首次启动后须在 Seal 左侧“飞书集成”页面重新保存映射，以保存名称快照；之后管理员可以在该页面调整控件、公司文件夹、印章矩阵和线下用章选项。不要把示例占位符直接用于生产。

## 7. 推荐上线顺序

对两个租户分别执行，但先用第一个租户跑通端到端：

1. 创建企业自建应用，取得 App ID/App Secret。
2. 开通 `approval:approval`、`contact:user.employee_id:readonly`，按附件返回形式决定是否开通文件下载权限。
3. 发布应用并通过管理员审核。
4. 创建/整理用印审批定义，发布并启用。
5. 用真实测试实例取得 Approval Code、`form[].id` 和实际选项 `value`。
6. 在 Seal 生产环境添加连接配置并重启 Seal；确认启动时审批订阅成功。
7. 在飞书控制台配置 Webhook、Verification Token，保持 Encrypt Key 为空，添加 `approval_instance`。
8. 配置 OAuth 重定向 URL。
9. 在 Seal“飞书集成”中完成公司文件夹、公司 × 印章矩阵、线下用章选项及用户映射。
10. 发起一条只含测试 PDF 的审批，审批通过后验证：事件到达、实例读取成功、附件下载成功、任务进入正确用户收件箱、只能选择审批允许印章、归档后才可下载；有线下章时另测混选和全线下跳过。
11. 第一个租户通过后，按相同步骤接入第二个租户。

## 8. 验收与排错清单

- 飞书控制台请求 URL 校验通过。
- Seal 启动日志没有“订阅飞书审批事件失败”。
- `approvalCode` 与当前租户、当前审批定义完全一致。
- 事件状态为 `APPROVED`，事件体同时包含匹配的 `approval_code` 和 `instance_code`。
- 单个实例详情接口可用同一应用的 `tenant_access_token` 调用成功。
- `data.form` 内存在 Seal 配置的全部 `id`；没有误填 `custom_id`。
- 公司和印章映射键等于实例响应里的实际 `value`。
- 附件为原生附件控件，链接仍在 12 小时有效期内；若返回 token，应用具备 Drive 下载权限和资源权限。
- 用户已对该租户完成 OAuth 绑定；两个租户必须分别绑定。
- Trada/Seal 目标用户为 active，并具备用印、归档和下载权限。
- 同一审批事件重推不会重复创建任务；Seal 按 connection + approval code + instance code 幂等导入。

## 9. 当前实现对应的 API

| 用途 | Seal 实际 API |
| --- | --- |
| 获取租户令牌 | `POST https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal` |
| 订阅审批定义 | `POST https://open.feishu.cn/open-apis/approval/v4/:approval_code/subscribe` |
| 获取审批实例 | `GET https://open.feishu.cn/open-apis/approval/v4/instances/:instance_code?user_id_type=user_id` |
| OAuth 换 token | `POST https://open.feishu.cn/open-apis/authen/v2/oauth/token` |
| 获取绑定用户 | `GET https://open.feishu.cn/open-apis/authen/v1/user_info` |
| token 型附件下载 | `GET https://open.feishu.cn/open-apis/drive/v1/files/:file_token/download` |
