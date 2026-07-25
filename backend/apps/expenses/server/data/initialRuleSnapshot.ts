import type { CustomItemType } from '../ruleEngine.js'

/**
 * Sanitized copy of the legacy invoice-rule item-type overrides at the moment
 * Expenses was split into an independent app. These rows are inserted only
 * when missing, so later Expenses edits always win on restart.
 */
export const INITIAL_EXPENSES_ITEM_TYPE_OVERRIDES: readonly CustomItemType[] = [
  { original_key: '交通客票', key: '交通客票', default_category: '差旅费', context_sensitive: false, context_categories: [], keywords: ['机票', '航空运输', '民航发展基金', '火车票', '高铁', '动车', '铁路电子客票', '轮船票', '出差'], note: '' },
  { key: '代驾', default_category: '交通费', context_sensitive: false, context_categories: [], keywords: ['驾享服务', '代驾'], note: '' },
  { key: '停车费', default_category: '交通费', context_sensitive: false, context_categories: [], keywords: ['停车费'], note: '' },
  { original_key: '团建活动', key: '团建活动', default_category: '团建费', context_sensitive: false, context_categories: [], keywords: ['团建'], note: '' },
  { original_key: '工资奖金', key: '工资奖金', default_category: '其他', context_sensitive: false, context_categories: [], keywords: [], note: '用户删除：停用制度开票项目' },
  { original_key: '市内出行/网约车', key: '市内出行/网约车', default_category: '交通费', context_sensitive: true, context_categories: ['交通费'], keywords: ['交通运输', '出租车', '车费发票', 'TAXI', '滴滴', '网约车', '公交', '地铁', '市内交通', '客运服务费', '用车服务', '出行服务'], note: '出差语境下归入差旅费' },
  { original_key: '快递费', key: '快递费', default_category: '快递费', context_sensitive: false, context_categories: [], keywords: ['快递费', '快递服务', '速运', '寄件', '邮政快递', '运单', '收派服务', '物流'], note: '' },
  { original_key: '社保公积金', key: '社保公积金', default_category: '其他', context_sensitive: false, context_categories: [], keywords: [], note: '用户删除：停用制度开票项目' },
  { key: '租车', default_category: '差旅费', context_sensitive: false, context_categories: [], keywords: ['租车', '汽车租赁', '租赁服务'], note: '' },
  { original_key: '税费', key: '税费', default_category: '其他', context_sensitive: false, context_categories: [], keywords: [], note: '用户删除：停用制度开票项目' },
  { original_key: '通讯服务', key: '通讯服务', default_category: '通讯费', context_sensitive: false, context_categories: [], keywords: ['通讯费', '通信费', '电话费', '手机费', '手机话费', '话费', '宽带费', '网络费', '流量费', '通信服务费'], note: '' },
  { key: '餐补', default_category: '差旅费', context_sensitive: false, context_categories: [], keywords: ['餐补'], note: '' },
  { key: '高速费', default_category: '交通费', context_sensitive: false, context_categories: [], keywords: ['通行费'], note: '' },
] as const
