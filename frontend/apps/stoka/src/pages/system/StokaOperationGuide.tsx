import { useMemo, useState } from 'react'
import { BookOpen, FileText, Search } from 'lucide-react'
import { EmptyState } from '@trada/ui/states'
import { Button, Modal, ModalActions, Panel } from '../../components/Primitives'

type GuideBlock = {
  title: string
  body?: string
  bullets?: string[]
}

type GuideChapter = {
  id: string
  title: string
  summary: string
  blocks: GuideBlock[]
}

const GUIDE_UPDATED_AT = '2026-09-05'

const GUIDE_CHAPTERS: GuideChapter[] = [
  {
    id: 'pages',
    title: '页面总览',
    summary: '按导航分组说明每个页面的用途、适用角色和日常使用顺序。',
    blocks: [
      {
        title: '推荐使用顺序',
        body: 'Stoka 的日常路径是先录入基础数据，再看计算结果，最后回到录入页修正缺口。第一次启用或主数据变化时，先维护产品、仓库、客户和客户供应产品，再上传库存与周度在途、客户计划和客户订单。',
        bullets: [
          '主数据：客户管理、产品管理、仓库管理。',
          '录入数据：库存与在途、计划与订单。',
          '结果判断：全盘透视（总览、矩阵、仓库产品池）、补货队列、SKU 时间线。',
          '系统维护：系统设置、操作日志、备份管理。',
        ],
      },
      {
        title: '工作台',
        body: '工作台是判断供应风险的主入口，不是录入页。',
        bullets: [
          '全盘透视：默认主驾驶舱，把港口大仓 + SKU 按周或日展开，横向查看期初库存、订单、计划尾段和期末余量。',
          '总览：全盘透视内的摘要视角，按港口大仓、SKU 和周期看库存池是否能供上，优先处理待补缺口。',
          '仓库产品池：全盘透视内的仓库视角，从港口大仓看产品池和 SKU 明细。',
          '补货队列：把计算生成的待补缺口落实为负责人、处理状态和到仓截止，是每日跟进清单。',
        ],
      },
      {
        title: '下钻视角',
        body: '下钻视角用来解释某个 SKU 的后续走势，不作为侧栏一级分类。',
        bullets: [
          'SKU 时间线：选择客户、港口大仓、SKU 和日期窗口，看订单、计划尾段、入仓和预测余量曲线。',
        ],
      },
      {
        title: '数据录入',
        body: '数据录入页负责写入会参与计算的数据。保存、上传确认、删除和导入成功后，系统会触发或刷新计算结果。',
        bullets: [
          '库存与在途：一次上传 Excel 同步 SKU 库存和未来周度到港。选择文件后自动核对，确认后才写入。',
          '计划与订单：同一工作区维护客户未来计划和真实订单。计划和订单仍分开保存，数量互不抵扣。只具备一侧权限的账号只看到对应分区。',
          '周度到港：按产品工作表读取到港仓库和各周到港量；对应周日即可入仓发货。',
        ],
      },
      {
        title: '配置系统',
        body: '配置系统维护 Stoka 自己的业务资料和系统维护入口。账号创建、密码、共享账号状态和模块授权仍在 PassAuth。',
        bullets: [
          '客户管理：维护客户、正在供应产品、同系列备选产品顺序和分摊模板查看。',
          '产品管理：维护 SKU、产品系列、箱规和供应状态；仓库管理：维护港口大仓和仓库状态。库存录入使用同一批仓库。',
          '系统设置：面向所有可登录用户提供操作指南和界面偏好；管理员额外维护业务参数、飞书多维表格接入、备份和恢复。',
          '操作日志：管理员和计划员查看关键业务修改、权限同步、备份恢复和人工调整记录。',
        ],
      },
    ],
  },
  {
    id: 'calculations',
    title: '计算方案',
    summary: '解释客户计划线、客户订单线、库存、周度到港和备选产品如何共同生成缺口。',
    blocks: [
      {
        title: '两条业务线',
        body: '当前 Stoka 只有客户计划线和客户订单线。两条线独立计算，只做对比展示，不在数量上互相抵扣或叠加。',
        bullets: [
          '客户计划线用于补货和远期供应连续性判断，记录客户、需求首选 SKU、计划起止日期、总量和港口大仓拆分。',
          '客户订单线用于真实订单预测和近两周覆盖预警，记录客户、港口大仓、SKU、出货日期和订单吨数。',
          '订单不是发货执行单，不自动扣减当前库存；当前库存仍以库存与在途页面同步的库存为权威。',
        ],
      },
      {
        title: 'ISO 周连续性模拟',
        body: '客户计划按剩余有效区间做 ISO 周连续性模拟：每周开始前只要求当周份额 ready，不再要求计划开始日一次性备齐整周期总量。',
        bullets: [
          '计划原始数量默认按 100% 计算；如需放大，由有权限的用户按单条计划持久化保存，并只对订单时间接管后的剩余计划放大一次。',
          '计划会按整周期日速率拆到周需求点，首个不完整周从剩余区间起点开始，其余需求点按周一。',
          '计算逐点使用当前可用库存和需求点前已入仓的周度到港；第一个供应不足的周需求点就是风险日期和补货到仓截止。',
        ],
      },
      {
        title: '客户订单时间接管',
        body: '订单通过时间接管计划，而不是扣计划数量。对每个客户 + SKU + 港口大仓，已发布订单的最晚出货日期是接管线。',
        bullets: [
          '计划在接管线之前的部分退出供应计算，用于计划 vs 实际叫货对比。',
          '接管线之后的计划尾段继续按日速率进入计划线。',
          '过期计划不参与当前供应计算，但保留在列表和历史分析里。',
        ],
      },
      {
        title: '客户级备选产品',
        body: '库存、周度到港、订单和日志必须按具体 SKU 独立记录。唯一例外是客户计划覆盖可以使用客户管理页显式配置的同系列备选产品。',
        bullets: [
          '主要产品必须是该客户正在供应的产品。',
          '备选产品必须是同一产品系列的 active SKU，不要求先加入客户供应产品。',
          '计算顺序是主要产品 -> 同系列备选产品，按客户管理页拖动后的顺序使用。',
          '分配结果记录实际被占用的 SKU，不会把备选 SKU 写成主要 SKU。',
        ],
      },
      {
        title: '库存、周度到港和订单覆盖',
        body: '当前库存、周度到港和客户订单分别在各自口径内参与计算。',
        bullets: [
          '仓库产品池以港口大仓 + SKU 的当前可用库存为基础，并保留库存快照。',
          '周度到港按上传文件中的到港周计算对应周日可入仓发货日期。',
          '空白或零值不形成到港记录；上传快照会整体替换上一期在途记录。',
          '客户订单在库存和周度到港的独立副本上按出货日期累计覆盖，不占用计划线可用量。',
        ],
      },
      {
        title: '计算触发和结果',
        body: '计算服务是确定、可重复执行的。保存业务数据后页面会自动同步结果，失败时可在右上角同步状态区重试。',
        bullets: [
          '触发来源包括新增、修改或从飞书同步移除客户计划，上传或手动更新库存与周度到港，更新或从飞书同步移除客户订单，修改业务参数和页面自动同步。',
          '核心结果包括覆盖率、缺口行、订单覆盖预警、计划供应缺口、仓库产品池风险、补货需求和 SKU 时间线。',
          '缺口数量 = 所需数量 - 可用预测数量；到仓截止来自第一个供应不足的需求点。',
        ],
      },
    ],
  },
  {
    id: 'overview',
    title: '总览',
    summary: '在全盘透视内快速找出当前周期谁缺货、缺多少、需要先补哪一行。',
    blocks: [
      {
        title: '页面用途',
        body: '总览是全盘透视内的摘要视角。它把客户计划、客户订单、库存和周度到港计算成周期覆盖结果。',
        bullets: [
          '顶部供货状态摘要先给出本周期是否有风险、待安排吨数和最早入仓截止。',
          '摘要里的缺口、补货吨数、覆盖率、需求和预警入口可点击下钻到对应周期明细。',
          '补货优先级表展示客户 + SKU + 目标仓 + 到仓截止的缺口行，适合直接推进补货安排。',
        ],
      },
      {
        title: '筛选和视角',
        body: '周期摘要按本周、下周、本月、下月汇总需求、覆盖、缺口和预警，也可切到自定义日期。',
        bullets: [
          '总览不再重复展示 SKU 矩阵；逐 SKU 横向扫描统一进入矩阵视角。',
          '客户维度保留在周期明细、需求明细、缺口明细和补货队列中。',
        ],
      },
      {
        title: '周期明细抽屉',
        body: '点击摘要指标或周期摘要里的明细动作会打开周期明细抽屉。',
        bullets: [
          '需求明细：展示该周期的客户计划、客户订单或派生需求。',
          '缺口明细：展示缺口 SKU、目标仓、缺口吨数、到仓截止和原因。',
          '已覆盖来源：展示被库存或周度到港覆盖的来源。',
          '预警明细：展示库存不足和供应覆盖不足等预警。',
          '仓库补货基准：解释该缺口行为什么需要补、补到哪个仓、补多少。',
          '需要追到单个 SKU 时，切到矩阵视角打开对应单元格，再进入补货队列或 SKU 时间线。',
        ],
      },
    ],
  },
  {
    id: 'matrix',
    title: '全盘透视',
    summary: '用周/日矩阵扫描所有港口大仓、SKU 组合的未来风险。',
    blocks: [
      {
        title: '矩阵口径',
        body: '行维度是港口大仓 + SKU，列维度是周或日。这个页面强调横向扫描，不是录入表。',
        bullets: [
          '单元格大数字固定显示期初库存，右侧小字标识期初。',
          '单元格下方显示本周期订单、未接管计划尾段和期末余量。',
          '颜色只表达风险程度：没问题、风险、高风险、断供。',
          '客户只作为筛选和明细归属，当前库存和周度到港仍属于港口大仓 + SKU。',
        ],
      },
      {
        title: '筛选和摘要',
        body: '筛选支持客户、SKU、港口大仓、风险行、周/日粒度和周期长度。',
        bullets: [
          '顶部摘要用于快速定位组合数量、风险数量、最低预测余量、最早断货日和预警数量。',
          '点击摘要卡会打开全盘透视摘要抽屉，列出对应组合并提供跳转动作。',
          '颜色说明是说明气泡，用于解释每种风险颜色代表什么。',
        ],
      },
      {
        title: '单元格明细抽屉',
        body: '点击任意周期单元格会打开明细抽屉。',
        bullets: [
          '订单明细：该客户、SKU、仓库、周期内的已保存客户订单。',
          '计划明细：未被订单接管的计划尾段。',
          '库存明细：当前库存记录。',
          '周度到港明细：周期内可入仓发货的周度到港记录。',
          '抽屉内可直接跳到补货队列或 SKU 时间线。',
        ],
      },
    ],
  },
  {
    id: 'inventory',
    title: '仓库产品池与 SKU 时间线',
    summary: '解释仓库产品池、SKU 明细和单 SKU 未来走势。',
    blocks: [
      {
        title: '仓库产品池',
        body: '仓库产品池从港口大仓视角先看产品池，再看 SKU 明细。',
        bullets: [
          '顶部直接进入风险筛选和产品池表，查询条件放在页面底部用于调整日期窗口和仓库范围。',
          '仓库产品池风险按港口大仓 + 产品系列汇总，便于先定位仓库和品类。',
          '产品池不是自动替代规则；备选覆盖 SKU 只来自客户正在供应的主要产品和客户级显式备选产品。',
          'SKU 明细追溯展示当前可用、窗口入仓、当前/未来缺口、供应客户、客户需求和建议动作。',
        ],
      },
      {
        title: 'SKU 时间线',
        body: 'SKU 时间线用于追一个客户、一个港口大仓、一个 SKU 在日期窗口内是否会断货。',
        bullets: [
          '筛选条件包括客户、港口大仓、SKU、开始日期和结束日期。',
          '顶部指标包括期初库存、预计入仓、客户订单、最早断货日、最低余量和期末余量。',
          '图表展示客户订单、客户计划尾段、安全计划口径和预测库存余量。',
          '下方库存变更总表用于追溯是哪一天、哪类来源导致余量变化。',
        ],
      },
    ],
  },
  {
    id: 'entry',
    title: '数据录入',
    summary: '说明库存与周度到港、计划和订单的写入方式、校验和确认动作。',
    blocks: [
      {
        title: '库存与在途',
        body: '库存与在途按仓库管理中的同一批港口大仓，维护每个仓的 SKU 当前余量和未来周度到港。',
        bullets: [
          '库存表列出仓库管理里已有的港口大仓；不会单独显示已删除仓库的残留行。',
          '每周二上传完整 Excel。选择文件后会自动核对库存和各周到港量。',
          '核对结果会展示库存更新、周度到港、零值和异常；确认会整体替换本期在途快照，不会追加旧记录。',
          '也可以点击单行编辑库存余量弹窗，保存后刷新本行更新时间。',
          '库存余量会影响全盘透视、总览、仓库产品池、补货队列和 SKU 时间线。',
        ],
      },
      {
        title: '计划与订单',
        body: '计划与订单是客户计划和客户订单的唯一录入工作区。原计划录入和订单录入链接都进入这里；计划和订单仍分开维护，导入和计算互不合并。',
        bullets: [
          '共用客户选择、摘要和计划 vs 订单对比；选中的客户会写进地址，刷新后仍打开同一客户。',
          '计划分区每次录入一个客户的一个需求首选 SKU，并直接拆到港口大仓。',
          '新增计划选择需求首选 SKU、计划起止日期、总量吨和港口大仓拆分；大仓拆分必须合计等于计划总量，并符合 SKU 箱规。计划原始数量默认按 100% 计算，计划放大在全局工具条中按单条计划保存。',
          '计划和订单的主路径是飞书多维表格同步。在系统设置「连接飞书多维表格」分别打开应用凭证、表格和列映射弹窗；未完成草稿会自动保存。试连接读取表头后，用下拉选择列映射，不要手工填写列名。计划/订单页的「连接飞书多维表格」会跳到该设置位置。新订单统一从飞书同步，不再提供手工新增或订单 Excel 导入。',
          '分摊模板管理弹窗支持下载模板、选择文件后自动核对、确认同步和删除模板。',
          '保存计划后若有远期库存风险，会弹出远期库存预警弹窗；确认后可继续处理。',
          '订单分区登记客户未来订单，主要用于订单覆盖预测和近两周预警。',
          '不同飞书记录 ID 分别保留，同一天、同一仓库可以有多笔订单；重复同步只更新相同 ID。',
          '新订单在飞书维护后同步；已有订单可编辑、保存或取消，后续同步以飞书源记录为准。计划和订单的删除都在飞书源表处理，Stoka 同步后移除对应记录。',
          '只具备一侧权限的账号只看到对应分区和动作，不能因入口合并获得另一侧读写权。',
        ],
      },
    ],
  },
  {
    id: 'config',
    title: '配置系统',
    summary: '说明客户、产品、仓库、系统设置、备份和日志。',
    blocks: [
      {
        title: '客户管理',
        body: '客户管理顶部先选择客户，再通过横向 Tab 切换供应产品、供应优先级和分摊模板。',
        bullets: [
          '新增客户弹窗至少填写客户名称，并选择正在供应产品；客户编码由系统生成或校验。',
          '供应产品区勾选该客户当前正在供应、可录入计划的主要产品。',
          '供应优先级区按主要产品单独配置备选 SKU；第 1 顺位固定为主要产品，后续备选可拖动排序。',
          '分摊模板区展示当前客户可用模板，具体下载、上传和删除在计划与订单的分摊模板管理弹窗处理。',
        ],
      },
      {
        title: '产品管理和仓库管理',
        body: '产品管理按产品系列在顶部横向 Tab 切换 SKU，并在当前面板内编辑；仓库管理维护港口大仓主数据。',
        bullets: [
          '产品字段包括产品名称、产品系列、每包装数值、计量单位、包装单位、自动生成的规格说明、备注、保质期和供应状态。',
          '单位下拉中点击“＋新增”，填写名称并保存后立即选中；未配置重量换算的计量单位可保存资料，但不能参与库存、计划或订单计算。',
          '箱数和吨数换算依赖产品箱规；计划和订单保存会校验是否符合箱规。',
          '仓库以港口为核心维护，每个港口大仓都是普通仓库；仓库状态会影响后续计划、订单和库存使用。库存与在途使用同一批仓库。',
          '删除 SKU 或仓库前系统会校验引用；已有库存、计划、订单或周度到港时会拒绝。',
        ],
      },
      {
        title: '系统设置',
        body: '系统设置面向所有用户提供操作指南和界面偏好，管理员额外维护业务参数、飞书连接和备份。',
        bullets: [
          '个人偏好包括我负责的客户、我的默认客户，均可多选并拖动或上下排序；侧栏收起由界面上的侧栏按钮控制。',
          '进入计划与订单时同时显示多选的默认客户，并按优先顺序排列；也可以默认打开全部客户。团队客户配置向全部 Stoka 用户展示各用户的状态、分工和默认顺序，本人只能编辑自己的设置。这些偏好不会改变客户数据权限。',
          '周度到港日期由上传 Excel 的到港周固定计算到该周周日；系统设置不再维护船期时长参数。库存与计划、预警阈值参数只对管理员可见。「消耗速率回看天数」用于按仓库 + SKU 估算日均消耗：回看窗口内已过账的实际出库量除以天数；没有正数实际出库时，使用基准模型的分配量估算，不代表实际销量。矩阵以所选窗口起始日为回看基准。',
          '连接飞书多维表格：管理员在系统设置分别打开应用凭证、表格和列映射弹窗。未完成草稿会自动保存；App Secret 不会写入草稿。粘贴飞书表格完整链接后点「试连接」读取表头，再用下拉匹配列。计划和订单页可以跳转到该位置。',
          '备份管理只对管理员可见；UI 备份是 Stoka 业务数据 JSON 快照，不是完整 PostgreSQL 灾备。',
        ],
      },
      {
        title: '操作日志',
        body: '操作日志用于审计关键修改，可按操作人查找当前权限范围内最近 300 条匹配记录。',
        bullets: [
          '先选择操作人，再查看所属模块、中文动作、操作对象和修改内容；导出与当前筛选结果一致。',
          '记录库存与周度到港同步、客户计划、客户订单、客户、产品、分摊模板、业务参数、备份恢复和角色状态修改。',
          'PassAuth 发起的 Stoka 角色或状态同步也会记录平台操作人信息。',
          '普通录入人员不可查看操作日志，但关键写入仍会被记录。',
        ],
      },
    ],
  },
  {
    id: 'drawers',
    title: '抽屉、弹窗和确认动作',
    summary: '集中说明页面中会出现的 DrillDrawer、Modal、确认框和提示。',
    blocks: [
      {
        title: '抽屉',
        body: '抽屉用于下钻解释结果，不改变主页面筛选。关闭抽屉后会回到原页面。',
        bullets: [
          '总览周期摘要抽屉：解释周期内预警、需求、缺口、覆盖来源和补货基准。',
          '总览单元格抽屉：解释单个客户/SKU/仓库/周期的具体来源。',
          '全盘透视摘要抽屉：解释风险组合、断供组合、最低余量和预警组合。',
          '全盘透视单元格抽屉：展示订单明细、计划明细、库存明细和周度到港明细。',
        ],
      },
      {
        title: '弹窗',
        body: '弹窗用于录入、上传、预警提示和高风险操作。',
        bullets: [
          '库存与在途：上传库存与在途数据、编辑库存余量。',
          '计划与订单：远期库存预警、分摊模板管理、飞书订单同步。',
          '客户管理：新增/编辑客户。',
          '产品管理：新增/编辑产品规格；仓库管理：新增/编辑仓库/港口。',
        ],
      },
      {
        title: '确认动作',
        body: '删除、覆盖同步、恢复备份这类动作必须明确确认。',
        bullets: [
          '库存与在途和分摊模板上传会在选择文件后自动核对，确认后才写入；新订单通过飞书同步写入。',
          '删除客户、SKU、仓库和分摊模板前会显示确认。客户计划和客户订单请在飞书源表删除，再同步到 Stoka。',
          '备份恢复会覆盖当前业务数据，必须输入“确认恢复”。',
          '所有关键成功或失败会显示页面消息或 toast，并写入操作日志。',
        ],
      },
    ],
  },
  {
    id: 'permissions',
    title: '角色和边界',
    summary: '解释不同用户能看到什么、不能看到什么，以及 Stoka 与 PassAuth 的边界。',
    blocks: [
      {
        title: '角色范围',
        body: 'Stoka 角色属于 Stoka 本地业务权限，账号创建、密码和模块授权属于 PassAuth。',
        bullets: [
          '管理员：全部业务模块、系统设置、业务参数、备份恢复和操作日志。',
          '内部计划员：计划、订单、客户配置、产品仓库、补货队列和操作日志，默认不维护库存和船期。',
          '销售助理和 KA：按角色读写计划、订单、库存、船期和工作台，不能维护系统配置和备份。',
          '库存更新员：进入库存与在途和系统设置说明书，可查看库存部分，不读取计划、订单、客户资料和工作台。',
          '船期计划员：进入库存与在途、补货队列和系统设置说明书，可查看周度到港部分；补货队列只读，不读取库存、计划、订单、客户配置或其他工作台。',
          '总览看板账号：工作台只读，可进入系统设置阅读指南和调整偏好。',
        ],
      },
      {
        title: '数据边界',
        body: 'Stoka 的客户、产品、仓库、库存、计划、订单、船期、操作日志和备份都只属于 Stoka。',
        bullets: [
          '共享 session 只保存最小认证信息，不保存 Stoka 业务权限。',
          '客户范围、负责客户和默认客户顺序保存在 Stoka 本地，不进入 platform/auth；查看团队分工不会获得对应客户的业务数据权限。',
          'FormDesk 的制单资料、电话、签章和客户权限不会出现在 Stoka。',
        ],
      },
    ],
  },
  {
    id: 'checklist',
    title: '常见问题和检查清单',
    summary: '给日常排错、上线检查和大批量录入前使用。',
    blocks: [
      {
        title: '看板没有数据',
        bullets: [
          '确认客户、产品、仓库已启用。',
          '确认客户管理里已给客户绑定正在供应产品。',
          '确认已同步库存与周度到港、客户计划或客户订单。',
          '确认计划和订单直接使用正确港口大仓。',
          '保存修正后刷新全盘透视、总览或补货队列。',
        ],
      },
      {
        title: '计划里选不到 SKU',
        bullets: [
          '检查产品管理里该 SKU 是否供应中。',
          '检查客户管理里该客户是否已勾选该 SKU 为正在供应产品。',
          '备选产品不能直接作为主要需求出现，除非它也被勾选为客户正在供应产品。',
        ],
      },
      {
        title: '订单或计划保存失败',
        bullets: [
          '检查吨数是否符合 SKU 箱规。',
          '检查出货日期、计划日期和港口大仓是否有效。',
          '检查客户与 SKU 是否存在当前供应关系。',
          '检查当前角色是否有写入权限。',
        ],
      },
      {
        title: '管理员检查清单',
        bullets: [
          'PassAuth 已启用账号和 Stoka 模块授权。',
          'Stoka 角色、客户范围和默认管理客户正确。',
          '产品箱规、客户供应产品和同系列备选顺序正确。',
          '分摊模板比例合计 100%，且符合当前客户和季节。',
          '库存和船期日期可信，业务参数符合当前运营口径。',
          '计算结果生成后，全盘透视、总览、补货队列、仓库产品池和 SKU 时间线都能解释同一风险。',
          '关键修改能在操作日志里查到。',
        ],
      },
    ],
  },
]

function searchableText(chapter: GuideChapter) {
  return [
    chapter.title,
    chapter.summary,
    ...chapter.blocks.flatMap((block) => [block.title, block.body ?? '', ...(block.bullets ?? [])]),
  ].join('\n').toLowerCase()
}

function matchesQuery(chapter: GuideChapter, query: string) {
  return !query || searchableText(chapter).includes(query.toLowerCase().trim())
}

export function StokaOperationGuideEntry() {
  const [open, setOpen] = useState(false)

  return (
    <>
      <Panel
        title="Stoka 操作指南"
        actions={(
          <Button icon={<BookOpen aria-hidden="true" size={15} />} onClick={() => setOpen(true)}>
            打开操作指南
          </Button>
        )}
      >
        <div className="stoka-guide-entry">
          <div>
            <strong>完整 HTML 说明书</strong>
            <span>覆盖页面用途、计算方案、模块功能、抽屉、弹窗、确认动作、角色边界和常见排错。</span>
          </div>
          <div className="stoka-guide-entry__meta" aria-label="指南摘要">
            <span>更新：{GUIDE_UPDATED_AT}</span>
            <span>{GUIDE_CHAPTERS.length} 个章节</span>
            <span>支持搜索</span>
          </div>
        </div>
      </Panel>
      <StokaOperationGuideModal open={open} onClose={() => setOpen(false)} />
    </>
  )
}

function StokaOperationGuideModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [query, setQuery] = useState('')
  const [activeChapterId, setActiveChapterId] = useState(GUIDE_CHAPTERS[0]?.id ?? '')

  const filteredChapters = useMemo(
    () => {
      const normalizedQuery = query.toLowerCase().trim()
      const chapters = GUIDE_CHAPTERS.filter((chapter) => matchesQuery(chapter, query))

      if (!normalizedQuery) return chapters

      return chapters.sort((chapterA, chapterB) => {
        const titleRank = (chapter: GuideChapter) =>
          chapter.title.toLowerCase().includes(normalizedQuery) ||
          chapter.blocks.some((block) => block.title.toLowerCase().includes(normalizedQuery))
            ? 0
            : 1

        return titleRank(chapterA) - titleRank(chapterB)
      })
    },
    [query],
  )
  const activeChapter = useMemo(() => {
    if (query.trim()) return filteredChapters[0]
    return GUIDE_CHAPTERS.find((chapter) => chapter.id === activeChapterId) ?? GUIDE_CHAPTERS[0]
  }, [activeChapterId, filteredChapters, query])

  return (
    <Modal className="stoka-guide-modal" open={open} onClose={onClose} title="Stoka 操作指南" titleIcon={<FileText aria-hidden="true" size={18} />}>
      <div className="stoka-guide-toolbar">
        <label className="stoka-guide-search">
          <Search aria-hidden="true" size={15} />
          <input
            aria-label="搜索操作指南"
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索页面、计算、备选产品、弹窗、权限"
          />
        </label>
        <span>更新日期：{GUIDE_UPDATED_AT}</span>
      </div>
      <div className="stoka-guide-shell">
        <nav className="stoka-guide-nav" aria-label="操作指南章节">
          {GUIDE_CHAPTERS.map((chapter) => (
            <button
              key={chapter.id}
              className={chapter.id === (activeChapter?.id ?? activeChapterId) && !query.trim() ? 'stoka-guide-nav__item stoka-guide-nav__item--active' : 'stoka-guide-nav__item'}
              type="button"
              onClick={() => {
                setQuery('')
                setActiveChapterId(chapter.id)
              }}
            >
              {chapter.title}
            </button>
          ))}
        </nav>
        <article className="stoka-guide-content">
          {activeChapter ? (
            <>
              <header className="stoka-guide-content__header">
                <p className="stoka-guide-content__context">{query.trim() ? '搜索结果' : '操作指南'}</p>
                <h3>{activeChapter.title}</h3>
                <p>{activeChapter.summary}</p>
              </header>
              <div className="stoka-guide-highlights" aria-label="关键口径">
                <span>ISO 周连续性模拟</span>
                <span>订单时间接管</span>
                <span>备选产品规则</span>
                <span>SKU 独立追溯</span>
              </div>
              <div className="stoka-guide-blocks">
                {activeChapter.blocks.map((block) => (
                  <section className="stoka-guide-block" key={block.title}>
                    <h4>{block.title}</h4>
                    {block.body ? <p>{block.body}</p> : null}
                    {block.bullets ? (
                      <ul>
                        {block.bullets.map((bullet) => <li key={bullet}>{bullet}</li>)}
                      </ul>
                    ) : null}
                  </section>
                ))}
              </div>
            </>
          ) : (
            <EmptyState className="stoka-guide-empty" title="没有匹配内容" message="换一个关键词，例如“库存”“船期”“抽屉”“备选产品”。" />
          )}
        </article>
      </div>
      <ModalActions align="end">
        <Button onClick={onClose}>关闭</Button>
      </ModalActions>
    </Modal>
  )
}
