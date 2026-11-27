// Presentation only: enforcement stays in each App. These are fixed capabilities,
// not additional permission keys or a second authorization store.
export const DERIVED_APP_CAPABILITIES = {
  folio: [
    { label: '查看共同资料、联系人及变更历史', scope: '共享资料' },
    { label: '新增、编辑共同资料', scope: '正式资料模式；只读模式禁止写入' },
    { label: '新增、编辑联系人', scope: '共享联系人' },
    { label: '查看影响、来源对应及分派普通待办', scope: '普通资料事项' },
    { label: '处理来源投影异常、重试投影', scope: '需对应服务启用', admin: true },
    { label: '补齐资料编号、重试资料变更事件', scope: '需对应运行模式和服务支持', admin: true },
  ],
  expenses: [
    { label: '创建报销、上传及识别发票、复核与纠错', scope: '仅本人批次，管理员也不例外' },
    { label: '导出报销 Excel / PDF、提交飞书审批', scope: '仅本人批次；飞书提交需完成连接和映射' },
    { label: '查看审批进展', scope: '普通用户仅本人；系统管理员可看全局' },
    { label: '维护共享规则、导入导出备份及测试规则', scope: '共享配置', admin: true },
    { label: '查看变更记录、管理导出单据信息栏与飞书集成', scope: '共享配置', admin: true },
  ],
  calculator: [
    { label: '执行测算', scope: '当前测算' },
    { label: '保存、修改、删除测算记录', scope: '仅本人记录，管理员也不例外' },
  ],
  label: [
    { label: '读取主体与联系人', scope: 'Folio 在用资料；不授予 Folio 编辑权限' },
    { label: '编辑、保存标签模板', scope: '仅本人模板，管理员也不例外' },
    { label: '打印标签、另存 PDF', scope: '打印前核验资料版本及会话' },
  ],
  buttercheck: [
    { label: '创建核对任务、上传识别材料及查看证据', scope: '仅当前登录会话' },
    { label: '重试识别、关联纠错、忽略问题', scope: '仅当前登录会话' },
    { label: '确认、完成核对及清空会话', scope: '不跨会话共享；退出、过期或重启后清除' },
  ],
} satisfies Record<string, Array<{ label: string; scope: string; admin?: boolean }>>

export type DerivedAppKey = keyof typeof DERIVED_APP_CAPABILITIES

export const FIXED_CAPABILITY_CONDITIONS = {
  formdesk: [
    ['公共签章、旧资料核对关联', '仅管理员；个人签名仍仅本人管理'],
    ['资料可见范围', '客户授权及主体可见范围另行生效；产品共享可见，常用设置不授予权限'],
  ],
  stoka: [
    ['库存与船期网页录入', '同时具备库存编辑和船期编辑权限'],
    ['库存仓库匹配', '同时具备库存编辑、船期编辑和业务参数管理权限'],
    ['计划、订单仓库匹配', 'Stoka 管理员角色及业务参数管理权限'],
  ],
  seal: [
    ['全局用印记录查看、下载', '管理员可看全局；编辑仍受经办人或显式授权限制'],
    ['转交用印', '同时具备收件箱和编辑用印信息权限；普通用户不能转交给管理员'],
    ['印章与签名', '资产另行授权，功能勾选不等于取得全部资产'],
  ],
  richer: [
    ['业务组编辑、删除', '业务管理权限，同时角色为财务或管理员'],
    ['利润核实', '结算管理权限，同时角色为财务或管理员'],
  ],
} as const
