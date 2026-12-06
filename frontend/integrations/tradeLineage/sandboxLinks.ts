import { TRADA_PUBLIC_ROOT_WITH_SLASH } from '@trada/shared/runtimeTopology'
import type { SandboxTopicId } from './types'

export const VALID_SANDBOX_TOPICS: readonly SandboxTopicId[] = [
  'overview',
  '1',
  '2',
  '3',
  '4',
  '5',
  '6',
] as const

export function isSandboxTopicId(value: string | null | undefined): value is SandboxTopicId {
  return Boolean(value && VALID_SANDBOX_TOPICS.includes(value as SandboxTopicId))
}

export function normalizeSandboxTopicId(value: string | null | undefined): SandboxTopicId {
  return isSandboxTopicId(value) ? value : 'overview'
}

export function buildSandboxHref(topic: SandboxTopicId = 'overview'): string {
  const params = new URLSearchParams()
  params.set('mode', 'sandbox')
  params.set('topic', topic)
  return `${TRADA_PUBLIC_ROOT_WITH_SLASH}?${params.toString()}`
}

export const SANDBOX_TOPIC_META: ReadonlyArray<{
  id: SandboxTopicId
  shortLabel: string
  title: string
  subtitle: string
}> = [
  {
    id: 'overview',
    shortLabel: '全局总览',
    title: 'Folio × Pacta × Richer 全局业财全景',
    subtitle: '三泳道数据流向、岗位视角过滤与现网落点导航',
  },
  {
    id: '1',
    shortLabel: '① 合同与额度',
    title: '专题 ①：合同、补充协议、归组与订单额度扣减',
    subtitle: '框架双层水位、增量/修订三段覆盖、一采多销预占与整箱顺延',
  },
  {
    id: '2',
    shortLabel: '② 履约与制单',
    title: '专题 ②：履约发运、冻结快照与退货/撤单回补',
    subtitle: '排车同源 PDF、条款冻结免疫、好货/途损解耦回补与回收站保护',
  },
  {
    id: '3',
    shortLabel: '③ 业务费用',
    title: '专题 ③：9 类业务费用分摊与跨月三步追平',
    subtitle: '表外拼车先切分、Hamilton 最大余数尾差、追加式非负分录与跨月不倒流',
  },
  {
    id: '4',
    shortLabel: '④ 发票协同',
    title: '专题 ④：Pacta 零金额交票 ↔ Richer 财务拆挂与红冲',
    subtitle: '双端物理隔离、1B 八字段识票、多对多未票扣减与红冲防倒挂',
  },
  {
    id: '5',
    shortLabel: '⑤ 对账与锁账',
    title: '专题 ⑤：跨合同打包对账、核销封顶与 5 类反向锁账',
    subtitle: '确认瞬间锁实际冲预估、双路径防超收、409 脱敏拦截与签收单放行',
  },
  {
    id: '6',
    shortLabel: '⑥ 毛利核算',
    title: '专题 ⑥：三层分币种毛利演进、防双计与缺值熔断',
    subtitle: 'L1→L2→L3 阶梯对比、异币种严格分列、缺单价/锁汇显示 —',
  },
] as const
