# 飞书 OpenAPI 关联审批控件研究

研究日期：2026-07-23

## 结论

可以实现，而且不需要弹出飞书原生的“添加审批”选择页面。

截图中的“出差申请”不是“出差控件组”，而是名称被配置为“出差申请”的 **关联审批控件**。该控件在审批实例中的官方类型是 `connect`。调用“创建审批实例”OpenAPI 时，后端可以把用户在 Trada 中选定的已存在出差审批实例 Code 直接写入该控件。

当前费用审批定义中的这个 `connect` 位于“费用明细” `fieldList` 内，因此不能作为顶层控件提交，必须按飞书规定的明细二维数组结构写到对应费用明细行内。

因此合理的员工流程是：

1. Trada 查询当前员工可关联的、已通过的出差审批。
2. Trada 页面显示候选列表，由员工选择一笔。
3. 后端再次校验所选审批属于当前员工、状态为已通过、审批定义属于该 `connect` 控件允许关联的定义。
4. 后端在创建报销审批时，把所选审批实例 Code 写入 `connect` 控件。

这条路径不会打开飞书原生选择器，但最终创建出的仍是飞书原生审批实例，并且飞书审批详情里会显示关联关系。

## 官方控件名称与传值格式

飞书官方“审批实例表单控件参数”文档将该控件称为“关联审批”，类型为 `connect`：

```json
{
  "id": "widget1",
  "type": "connect",
  "value": [
    "19EAC829-F1CB-527F-BE2A-1330422E60C0"
  ]
}
```

字段含义：

- `id`：报销审批定义中这个关联审批控件的 ID，必须与审批定义保持一致；也可以按创建接口支持的方式使用稳定的自定义控件 ID。
- `type`：固定为 `connect`。
- `value`：字符串数组，元素是**被关联审批的审批实例 Code**，不是员工看到的审批单编号（例如 `202607200008`），也不是审批定义 Code。

如果 `connect` 是顶层控件，整个表单需要 JSON 序列化后作为字符串传给创建审批实例接口的 `form` 字段，例如：

```json
{
  "approval_code": "报销审批定义_CODE",
  "open_id": "报销发起人的_OPEN_ID",
  "form": "[{\"id\":\"出差申请控件_ID\",\"type\":\"connect\",\"value\":[\"被关联的出差审批实例_CODE\"]}]"
}
```

### `fieldList` 内嵌 `connect` 的结构

飞书官方规定，明细/表格控件类型为 `fieldList`，其 `value` 是二维数组：

- 第一层数组表示所有明细行；
- 每一个明细行本身也是数组；
- 行内数组的元素是该行各个子控件的完整 `{ id, type, value }`。

因此明细内的关联审批需要按以下结构提交：

```json
[
  {
    "id": "费用明细_FIELD_LIST_ID",
    "type": "fieldList",
    "value": [
      [
        {
          "id": "报销类型控件_ID",
          "type": "radioV2",
          "value": "差旅费选项值"
        },
        {
          "id": "出差申请控件_ID",
          "type": "connect",
          "value": [
            "被关联的出差审批实例_CODE"
          ]
        }
      ]
    ]
  }
]
```

多条费用明细时，每一条费用明细是 `fieldList.value` 中独立的一行；哪一行选择了需要关联出差申请的报销类型，就应在该行写入相应的 `connect` 子控件。当前定义还对该控件配置了条件显示，因此 Trada 应依据同一行的报销类型决定是否展示和要求选择，不能把它误当成整张报销单共用的顶层字段。

官方“明细/表格”章节明确说明 `fieldList.value` 为二维数组，并要求根据审批定义内包含的控件依次设置子控件 JSON；“关联审批”章节则规定子控件自身的 `value` 为审批实例 Code 数组。两条规则组合后即得到上述嵌套结构。

官方依据：

- [审批实例表单控件参数](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/approval-v4/instance/approval-instance-form-control-parameters)
- [创建审批实例](https://open.feishu.cn/document/server-docs/approval-v4/instance/create?lang=zh-CN)

## 审批定义中的限制

同一个 `connect` 控件在**创建审批定义的参数模型**中也有一个 `value`，但含义不同：它是该控件允许关联的**审批定义 Code 列表**。

定义示意：

```json
{
  "id": "widget123456",
  "name": "@i18n@demo_name",
  "type": "connect",
  "required": true,
  "value": [
    "允许关联的出差审批定义_CODE"
  ]
}
```

所以创建报销审批前，Trada 不能只接受任意实例 Code，而应先读取当前报销审批定义，确认：

- 目标控件仍然存在且类型为 `connect`；
- 目标控件的 `required` 状态；
- 被选实例的 `approval_code` 位于控件允许的审批定义 Code 列表内。

需要兼容“创建定义参数”和“读取现有定义响应”的结构差异：当前租户的“查看指定审批定义”响应把允许范围放在 `option.definitionIds`，值为审批定义数字 ID；查询实例列表则在 `approval.approval_id` 返回对应数字 ID。运行时应优先使用读取接口的真实结构匹配 `approval_id`，并在拉取实例详情时再校验 `approval_code`，不能把数字 ID 和 Approval Code 混为一谈。

官方依据：

- [审批定义表单控件参数](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/approval-v4/approval/approval-definition-form-control-parameters)
- [获取单个审批实例详情](https://open.feishu.cn/document/server-docs/approval-v4/instance/get?lang=zh-CN)

## `connect` 与 `tripGroup` 不能混淆

飞书官方当前列出的“创建审批实例 API 不支持的控件”包含：

- `account`：收款账户；
- `tripGroup`：出差控件组；
- 以及流水号、补卡控件组等。

该不支持列表**不包含 `connect`**，并且官方为 `connect` 单独给出了创建审批实例的传值格式。因此：

- 如果报销表单要求关联一笔已存在的出差申请，这是 `connect`，OpenAPI 支持；
- 如果报销表单内直接放置完整的“出差控件组”并试图用创建实例 API 填写其行程数据，这是 `tripGroup`，OpenAPI 不支持。

截图中的界面是“+ 添加审批”，属于前一种情况。

官方依据：

- [审批实例表单控件参数：不支持控件及关联审批格式](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/approval-v4/instance/approval-instance-form-control-parameters)

## Trada 是否能提供自己的选择页面

可以。飞书提供“查询实例列表”接口，支持同时按以下条件筛选：

- `user_id`：审批发起人；
- `approval_code`：出差审批定义；
- `instance_status: "APPROVED"`：已通过；
- `instance_start_time_from` / `instance_start_time_to`：时间范围。

Trada 可以用当前绑定的飞书用户身份和配置中的出差审批定义 Code 查询候选项，再把审批名称、审批单编号、开始/结束时间等必要信息展示给员工选择。查询接口返回的内部实例 `code` 才是提交 `connect.value` 时使用的值。

需要注意官方对查询接口声明的限制：

- 仅支持自建应用；
- 需要 `approval:approval.list:readonly` 权限；
- 查询结果可能延迟，不能保证实时；
- 被撤销的实例会被过滤；
- 分页大小范围为 5～200；
- `user_id`、`approval_code`、`instance_code`、`instance_external_id`、`group_external_id` 不能同时为空。

如果刚通过的审批尚未出现在查询结果中，可允许员工输入飞书审批单编号，再由后端解析为内部实例 Code；无论从列表选择还是输入编号，都必须在提交前调用实例详情接口做最终校验。

官方依据：

- [查询实例列表](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/approval-v4/instance/query)
- [原生审批实例概述](https://open.feishu.cn/document/server-docs/approval-v4/instance/overview-approval-instance?lang=zh-CN)
- [获取单个审批实例详情](https://open.feishu.cn/document/server-docs/approval-v4/instance/get?lang=zh-CN)

## OpenAPI 能否唤起飞书原生选择器

不能。

“创建审批实例”是服务端 HTTP `POST /open-apis/approval/v4/instances`：调用方提交完整的 `form` 字符串，成功响应只返回创建出的 `instance_code`。官方接口没有“弹出关联审批选择器”“暂停等待员工选择”或返回选择器会话的参数。

因此只有两种产品路径：

1. **继续使用 OpenAPI 自动提交**：由 Trada 提供候选列表和选择交互，再把选中的实例 Code 写入 `connect.value`。这是兼顾自动填表、自动上传附件和员工确认的方案。
2. **使用飞书原生选择器**：跳转到飞书原生审批发起页，让员工在飞书表单中点击“添加审批”并手工完成剩余提交；此时就不是由 Trada 的服务端创建实例接口完成整单自动提交。

不存在“Trada 调用创建实例 OpenAPI，同时由这个 API 弹出飞书原生添加审批窗口”的混合模式。若选择 OpenAPI 路径，Trada 自己的选择步骤就是飞书原生选择器的替代交互。

官方依据：

- [创建审批实例：请求与响应](https://open.feishu.cn/document/server-docs/approval-v4/instance/create?lang=zh-CN)
- [原生审批实例概述](https://open.feishu.cn/document/server-docs/approval-v4/instance/overview-approval-instance?lang=zh-CN)

## 官方文档没有替业务保证的事项

官方 `connect` 传值说明只明确要求 `value` 为审批实例 Code 数组，没有承诺替调用方完成以下业务约束：

- 被关联审批一定由当前报销人发起；
- 被关联审批一定已经通过；
- 同一笔出差审批是否允许被多次报销；
- 出差日期、人员、金额或费用范围是否与本次报销匹配；
- 数组最多允许关联多少笔实例。

因此这些约束不能依赖飞书前端选择器，也不能只在 Trada 前端检查。后端至少应校验：

1. 实例存在；
2. 实例 `user_id` / `open_id` 与当前绑定飞书身份一致；
3. 实例状态为 `APPROVED`；
4. 实例 `approval_code` 在该 `connect` 控件允许的定义列表中；
5. 按公司规则校验是否已被关联报销、日期和金额范围；
6. 将员工确认的实例 Code 原样写入 `connect.value`，并记录不含敏感表单值的审计信息。

## 对当前问题的准确判断

“必填但没有出现选择页面，直接提交”不是 OpenAPI 做不到，而是当前 Trada 创建审批时没有为这个 `connect` 控件提供员工选择入口，或者没有把选定实例 Code 写入 `form`。

正确修复不是跳回飞书原生发起页，而是在 Trada 的“确认并提交飞书”之前增加一个关联出差审批步骤，并由后端把选择结果作为 `connect` 控件提交。这样既保留 OpenAPI 自动填表、自动上传附件的优势，也不会绕过员工对必填关联审批的确认。
