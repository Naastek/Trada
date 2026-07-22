export interface ParsedRawInput {
  product: string
  customer: string
  contractNumber: string
  date: string
  pickupWarehouse: string
  route: string
  shipmentQuantity: string
  loadedQuantity: string
  vehicleNumber: string
  vehicleType: string
  driverName: string
  phone: string
  idCard: string
  sealNumber: string
  notes: string
  lineItems: ParsedRawLineItem[]
}

export interface ParsedRawLineItem {
  product: string
  destinationName: string
  receiverWarehouseName: string
  receiverName: string
  receiverPhone: string
  receiverAddress: string
  customerReceivingTime: string
  shipmentQuantity: string
  loadedQuantity: string
  vehicleNumber: string
  vehicleType: string
  driverName: string
  phone: string
  idCard: string
  sealNumber: string
  notes: string
}

function matchValue(source: string, pattern: RegExp): string {
  return source.match(pattern)?.[1]?.trim() ?? ''
}

function compactFieldValue(value: string): string {
  return value.replace(/\s+/g, '').trim()
}

const routeFieldLabels = ['起止地', '起止', '路线', '线路']
const shipmentQuantityFieldLabels = ['装运数量', '送货件数', '提货件数', '件数', '箱数', '数量']
const vehicleNumberFieldLabels = ['车牌号', '汽车号', '车号', '车牌', '车辆']
const driverNameFieldLabels = ['驾驶员姓名', '司机姓名', '驾驶员', '司机']
const driverPhoneFieldLabels = ['驾驶员电话', '司机电话', '电话']
const receiverPhoneFieldLabels = ['收货电话', '接收电话']
const driverIdCardFieldLabels = ['司机身份证号码', '司机身份证号', '身份证号码', '身份证号', '身份证']

const prefectureLevelCityNames = `
北京 天津 上海 重庆
石家庄 唐山 秦皇岛 邯郸 邢台 保定 张家口 承德 沧州 廊坊 衡水
太原 大同 阳泉 长治 晋城 朔州 晋中 运城 忻州 临汾 吕梁
呼和浩特 包头 乌海 赤峰 通辽 鄂尔多斯 呼伦贝尔 巴彦淖尔 乌兰察布
沈阳 大连 鞍山 抚顺 本溪 丹东 锦州 营口 阜新 辽阳 盘锦 铁岭 朝阳 葫芦岛
长春 吉林 四平 辽源 通化 白山 松原 白城
哈尔滨 齐齐哈尔 鸡西 鹤岗 双鸭山 大庆 伊春 佳木斯 七台河 牡丹江 黑河 绥化
南京 无锡 徐州 常州 苏州 南通 连云港 淮安 盐城 扬州 镇江 泰州 宿迁
杭州 宁波 温州 嘉兴 湖州 绍兴 金华 衢州 舟山 台州 丽水
合肥 芜湖 蚌埠 淮南 马鞍山 淮北 铜陵 安庆 黄山 滁州 阜阳 宿州 六安 亳州 池州 宣城
福州 厦门 莆田 三明 泉州 漳州 南平 龙岩 宁德
南昌 景德镇 萍乡 九江 新余 鹰潭 赣州 吉安 宜春 抚州 上饶
济南 青岛 淄博 枣庄 东营 烟台 潍坊 济宁 泰安 威海 日照 临沂 德州 聊城 滨州 菏泽
郑州 开封 洛阳 平顶山 安阳 鹤壁 新乡 焦作 濮阳 许昌 漯河 三门峡 南阳 商丘 信阳 周口 驻马店
武汉 黄石 十堰 宜昌 襄阳 鄂州 荆门 孝感 荆州 黄冈 咸宁 随州
长沙 株洲 湘潭 衡阳 邵阳 岳阳 常德 张家界 益阳 郴州 永州 怀化 娄底
广州 韶关 深圳 珠海 汕头 佛山 江门 湛江 茂名 肇庆 惠州 梅州 汕尾 河源 阳江 清远 东莞 中山 潮州 揭阳 云浮
南宁 柳州 桂林 梧州 北海 防城港 钦州 贵港 玉林 百色 贺州 河池 来宾 崇左
海口 三亚 三沙 儋州
成都 自贡 攀枝花 泸州 德阳 绵阳 广元 遂宁 内江 乐山 南充 眉山 宜宾 广安 达州 雅安 巴中 资阳
贵阳 六盘水 遵义 安顺 毕节 铜仁
昆明 曲靖 玉溪 保山 昭通 丽江 普洱 临沧
拉萨 日喀则 昌都 林芝 山南 那曲
西安 铜川 宝鸡 咸阳 渭南 延安 汉中 榆林 安康 商洛
兰州 嘉峪关 金昌 白银 天水 武威 张掖 平凉 酒泉 庆阳 定西 陇南
西宁 海东
银川 石嘴山 吴忠 固原 中卫
乌鲁木齐 克拉玛依 吐鲁番 哈密
`.trim().split(/\s+/).sort((a, b) => b.length - a.length)

const preservedRoutePlaceSuffixPattern = /(?:港|码头|仓|库|园区|物流园)/
const prefectureLevelCityPattern = prefectureLevelCityNames.join('|')
const routeEndpointPattern = `(?:(?:${prefectureLevelCityPattern})市?[ \\t]+[\\u4e00-\\u9fa5]+|[\\u4e00-\\u9fa5A-Za-z0-9]+)`
const routeSeparatorPattern = '(?:->|→|—|–|-|~|至|到)'

function createRoutePattern(flags = ''): RegExp {
  return new RegExp(`(${routeEndpointPattern})[ \\t]*${routeSeparatorPattern}[ \\t]*(${routeEndpointPattern})`, flags)
}

const knownFieldLabels = [
  '客户',
  '产品',
  '合同编号',
  '合同号',
  '合同',
  '日期',
  '提货日期',
  '提货仓',
  '发货仓',
  ...routeFieldLabels,
  '送达仓',
  '收货仓',
  '目的地',
  '接收人',
  '收货人',
  ...receiverPhoneFieldLabels,
  '收货地址',
  '客户收货时间',
  ...vehicleNumberFieldLabels,
  '车型',
  ...shipmentQuantityFieldLabels,
  ...driverNameFieldLabels,
  ...driverPhoneFieldLabels,
  ...driverIdCardFieldLabels,
  '签封号',
  '铅封号',
  '签封',
  '铅封',
  '封号',
  '本车实装',
  '本车装',
  '运价',
  '备注',
]

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function matchLabeledField(source: string, labels: string[]): string | null {
  const labelPattern = [...labels].sort((a, b) => b.length - a.length).map(escapeRegExp).join('|')
  const boundaryPattern = [...knownFieldLabels]
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp)
    .join('|')
  const match = source.match(
    new RegExp(
      `(?:^|[^\\u4e00-\\u9fa5A-Za-z0-9])(?:${labelPattern})\\s*[:：]\\s*([\\s\\S]*?)(?=\\s*(?:${boundaryPattern})\\s*[:：]|$)`,
    ),
  )

  return match ? match[1].trim() : null
}

function normalizeSealQuantity(value: string): string {
  const normalized = value.replace(/[（）()\s]/g, '').replace(/个$/, '').trim()
  const arabic = normalized.match(/^\d+$/) ? Number.parseInt(normalized, 10) : null
  const chineseByNumber = new Map<number, string>([
    [1, '一'],
    [2, '两'],
    [3, '三'],
    [4, '四'],
    [5, '五'],
    [6, '六'],
    [7, '七'],
    [8, '八'],
    [9, '九'],
    [10, '十'],
  ])

  if (arabic !== null) {
    const chinese = chineseByNumber.get(arabic)
    return chinese ? `${chinese}个` : `${arabic}个`
  }

  if (normalized === '二') {
    return '两个'
  }

  if (/^[一两三四五六七八九十]+$/.test(normalized)) {
    return `${normalized}个`
  }

  return ''
}

const loadedQuantityPattern =
  /本车\s*(?:实装|装)\s*(\d+(?:\.\d+)?)\s*(?:箱|件)\s*[，,、；;\s]*(?:需要|需)\s*换纸箱\s*(\d+(?:\.\d+)?)\s*个?/g
const loadedQuantityTextPattern =
  /本车\s*(?:实装|装)\s*(?:\d+(?:\.\d+)?|\*)\s*(?:箱|件)\s*[，,、；;\s]*(?:需要|需)\s*换纸箱\s*(?:\d+(?:\.\d+)?|\*)\s*个?/g

function matchLoadedQuantity(source: string): string {
  loadedQuantityPattern.lastIndex = 0
  return loadedQuantityPattern.exec(source)?.[1] ?? ''
}

function stripLoadedQuantityText(source: string): string {
  loadedQuantityTextPattern.lastIndex = 0
  return source.replace(loadedQuantityTextPattern, '').trim()
}

function matchShipmentQuantity(source: string): string {
  return matchValue(source, /(\d+(?:\.\d+)?)[ \t]*(?:箱|件|吨|kg)(?!数)/i)
}

function matchLabeledShipmentQuantity(source: string): string {
  return matchValue(
    source,
    /^\s*(\d+(?:\.\d+)?)(?:[ \t]*(?:箱|件|吨|kg))?(?=\s|$)/i,
  ) || matchShipmentQuantity(source)
}

function matchPhone(source: string): string {
  return matchValue(source, /(?:^|\D)(1[3-9]\d{9})(?!\d)/)
}

function matchIdCard(source: string): string {
  return matchValue(source, /(?:^|\D)(\d{17}[\dXx])(?![\dXx])/)
}

function matchUnlabeledRoute(source: string): string {
  const sourceWithoutDates = source
    .replace(/\d{4}\s*[-/.年]\s*\d{1,2}\s*[-/.月]\s*\d{1,2}\s*日?/g, ' ')
    .replace(/\d{1,2}\s*月\s*\d{1,2}\s*日/g, ' ')
  const matches = sourceWithoutDates.matchAll(createRoutePattern('g'))

  for (const match of matches) {
    const origin = match[1] ?? ''
    const destination = match[2] ?? ''

    if (/[\u4e00-\u9fa5]/.test(origin) && /[\u4e00-\u9fa5]/.test(destination)) {
      return match[0]
    }
  }

  return ''
}

function normalizeRouteEndpoint(value: string): string {
  const compact = compactFieldValue(value)

  for (const cityName of prefectureLevelCityNames) {
    if (compact === cityName || compact === `${cityName}市`) {
      return cityName
    }

    if (!compact.startsWith(cityName)) {
      continue
    }

    const suffix = compact.slice(cityName.length).replace(/^市/, '')

    if (preservedRoutePlaceSuffixPattern.test(suffix)) {
      return compact
    }

    return cityName
  }

  return compact.replace(/市$/, '')
}

function normalizeRoute(value: string): string {
  const match = value.match(createRoutePattern())

  if (!match) {
    return ''
  }

  return `${normalizeRouteEndpoint(match[1])}-${normalizeRouteEndpoint(match[2])}`
}

function parseVehicleNumber(source: string, compact: string): string {
  const labeledVehicleNumber = matchLabeledField(source, vehicleNumberFieldLabels)
  const vehicleNumberSource = compactFieldValue(labeledVehicleNumber ?? compact).toUpperCase()

  return matchValue(
    vehicleNumberSource,
    /(?:车牌号|汽车号|车号|车牌|车辆)[:：]?\s*([京津沪渝冀豫云辽黑湘皖鲁新苏浙赣鄂桂甘晋蒙陕吉闽贵粤青藏川宁琼使领A-Z][A-Z0-9挂学警港澳]{5,7})/,
  ) || (
    labeledVehicleNumber !== null
      ? matchValue(vehicleNumberSource, /([京津沪渝冀豫云辽黑湘皖鲁新苏浙赣鄂桂甘晋蒙陕吉闽贵粤青藏川宁琼使领A-Z][A-Z0-9挂学警港澳]{5,7})/)
      : ''
  )
}

function parseRouteDestination(value: string): string {
  const match = value.match(createRoutePattern())

  return match?.[2] ? normalizeRouteEndpoint(match[2]) : ''
}

function parseLineItemFields(source: string): ParsedRawLineItem {
  const compact = source.replace(/\s+/g, ' ').trim()
  const labeledProduct = matchLabeledField(source, ['产品'])
  const labeledDestination = matchLabeledField(source, ['送达仓', '收货仓', '目的地'])
  const labeledRoute = matchLabeledField(source, routeFieldLabels)
  const labeledReceiverName = matchLabeledField(source, ['接收人', '收货人'])
  const labeledReceiverPhone = matchLabeledField(source, receiverPhoneFieldLabels)
  const labeledReceiverAddress = matchLabeledField(source, ['收货地址'])
  const labeledCustomerReceivingTime = matchLabeledField(source, ['客户收货时间'])
  const labeledShipmentQuantity = matchLabeledField(source, shipmentQuantityFieldLabels)
  const labeledVehicleType = matchLabeledField(source, ['车型'])
  const labeledDriverName = matchLabeledField(source, driverNameFieldLabels)
  const labeledPhone = matchLabeledField(source, driverPhoneFieldLabels)
  const labeledIdCard = matchLabeledField(source, driverIdCardFieldLabels)
  const labeledSealNumber = matchLabeledField(source, ['签封号', '铅封号', '签封', '铅封', '封号'])
  const labeledNotes = matchLabeledField(source, ['备注'])

  const destinationName = labeledDestination !== null
    ? normalizeRouteEndpoint(labeledDestination)
    : parseRouteDestination(labeledRoute ?? matchUnlabeledRoute(source))

  return {
    product: labeledProduct?.trim() ?? '',
    destinationName,
    receiverWarehouseName: destinationName,
    receiverName: labeledReceiverName?.trim() ?? '',
    receiverPhone:
      labeledReceiverPhone !== null
        ? matchValue(compactFieldValue(labeledReceiverPhone), /(1[3-9]\d{9})/)
        : '',
    receiverAddress: labeledReceiverAddress?.trim() ?? '',
    customerReceivingTime: labeledCustomerReceivingTime?.trim() ?? '',
    shipmentQuantity:
      labeledShipmentQuantity !== null
        ? matchLabeledShipmentQuantity(labeledShipmentQuantity)
        : matchShipmentQuantity(source),
    loadedQuantity: matchLoadedQuantity(source),
    vehicleNumber: parseVehicleNumber(source, compact),
    vehicleType: labeledVehicleType !== null ? labeledVehicleType : matchValue(compact, /(?:车型)[:：]?\s*([^\s]+)/),
    driverName:
      labeledDriverName !== null
        ? matchValue(compactFieldValue(labeledDriverName), /([\u4e00-\u9fa5]{2,4})/)
        : matchValue(compact, /(?:驾驶员姓名|司机姓名|驾驶员|司机)[:：]?\s*([\u4e00-\u9fa5]{2,4})/),
    phone:
      labeledPhone !== null
        ? matchPhone(compactFieldValue(labeledPhone))
        : labeledReceiverPhone !== null
          ? ''
          : matchPhone(compact),
    idCard:
      labeledIdCard !== null
        ? matchIdCard(compactFieldValue(labeledIdCard))
        : matchIdCard(compact),
    sealNumber: normalizeSealQuantity(
      labeledSealNumber !== null
        ? matchValue(labeledSealNumber, /[（(]?\s*([一二两三四五六七八九十\d]+)\s*(?:个|只|枚)?/)
        : matchValue(
            compact,
            /(?:签封号|铅封号|签封|铅封|封号)[:：]?\s*[（(]?\s*([一二两三四五六七八九十\d]+)\s*(?:个|只|枚)?/,
          ),
    ),
    notes: labeledNotes !== null ? stripLoadedQuantityText(labeledNotes) : '',
  }
}

function hasLineItemContent(item: ParsedRawLineItem): boolean {
  return Object.values(item).some((value) => value.trim())
}

function parseMultiVehicleLineItems(rawInput: string): ParsedRawLineItem[] {
  const markerPattern = /(?:^|\n)\s*第\s*([一二两三四五六七八九十\d]+)\s*车\s*[:：]?\s*/g
  const markers = Array.from(rawInput.matchAll(markerPattern))

  return markers
    .map((marker, index) => {
      const start = (marker.index ?? 0) + marker[0].length
      const end = markers[index + 1]?.index ?? rawInput.length

      return parseLineItemFields(rawInput.slice(start, end))
    })
    .filter(hasLineItemContent)
}

export function parseRawInput(rawInput: string): ParsedRawInput {
  const compact = rawInput.replace(/\s+/g, ' ').trim()
  const labeledDate = matchLabeledField(rawInput, ['日期'])
  const labeledPickupDate = matchLabeledField(rawInput, ['提货日期'])
  const labeledPickupWarehouse = matchLabeledField(rawInput, ['提货仓', '发货仓'])
  const labeledCustomer = matchLabeledField(rawInput, ['客户'])
  const labeledProduct = matchLabeledField(rawInput, ['产品'])
  const labeledRoute = matchLabeledField(rawInput, routeFieldLabels)
  const labeledShipmentQuantity = matchLabeledField(rawInput, shipmentQuantityFieldLabels)
  const labeledVehicleType = matchLabeledField(rawInput, ['车型'])
  const labeledDriverName = matchLabeledField(rawInput, driverNameFieldLabels)
  const labeledPhone = matchLabeledField(rawInput, driverPhoneFieldLabels)
  const labeledReceiverPhone = matchLabeledField(rawInput, receiverPhoneFieldLabels)
  const labeledIdCard = matchLabeledField(rawInput, driverIdCardFieldLabels)
  const labeledSealNumber = matchLabeledField(rawInput, ['签封号', '铅封号', '签封', '铅封', '封号'])
  const labeledContractNumber = matchLabeledField(rawInput, ['合同', '合同号', '合同编号'])
  const labeledNotes = matchLabeledField(rawInput, ['备注'])
  const loadedQuantity = matchLoadedQuantity(rawInput)
  const dateSource = compactFieldValue(labeledDate ?? labeledPickupDate ?? compact)
  const date =
    matchValue(dateSource, /(\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2}日?)/) ||
    matchValue(dateSource, /(\d{1,2}月\d{1,2}日)/)
  const phone =
    labeledPhone !== null
      ? matchPhone(compactFieldValue(labeledPhone))
      : labeledReceiverPhone !== null
        ? ''
        : matchPhone(compact)
  const idCard =
    labeledIdCard !== null
      ? matchIdCard(compactFieldValue(labeledIdCard))
      : matchIdCard(compact)
  const vehicleNumber = parseVehicleNumber(rawInput, compact)
  const vehicleType = labeledVehicleType !== null ? labeledVehicleType : matchValue(compact, /(?:车型)[:：]?\s*([^\s]+)/)
  const driverName =
    labeledDriverName !== null
      ? matchValue(compactFieldValue(labeledDriverName), /([\u4e00-\u9fa5]{2,4})/)
      : matchValue(compact, /(?:驾驶员姓名|司机姓名|驾驶员|司机)[:：]?\s*([\u4e00-\u9fa5]{2,4})/)
  const sealNumber = normalizeSealQuantity(
    labeledSealNumber !== null
      ? matchValue(labeledSealNumber, /[（(]?\s*([一二两三四五六七八九十\d]+)\s*(?:个|只|枚)?/)
      : matchValue(
          compact,
          /(?:签封号|铅封号|签封|铅封|封号)[:：]?\s*[（(]?\s*([一二两三四五六七八九十\d]+)\s*(?:个|只|枚)?/,
        ),
  )
  const shipmentQuantity =
    labeledShipmentQuantity !== null
      ? matchLabeledShipmentQuantity(labeledShipmentQuantity)
      : matchShipmentQuantity(rawInput)
  const routeSource = labeledRoute !== null ? compactFieldValue(labeledRoute) : matchUnlabeledRoute(rawInput)
  const route = normalizeRoute(routeSource)

  return {
    product: labeledProduct?.trim() ?? '',
    customer: labeledCustomer?.trim() ?? '',
    contractNumber:
      labeledContractNumber !== null
        ? matchValue(compactFieldValue(labeledContractNumber), /([A-Za-z0-9-]+)/)
        : matchValue(compactFieldValue(compact), /(?:合同|合同号|合同编号)[:：]?\s*([A-Za-z0-9-]+)/),
    date,
    pickupWarehouse: labeledPickupWarehouse?.trim() ?? '',
    route,
    shipmentQuantity,
    loadedQuantity,
    vehicleNumber,
    vehicleType,
    driverName,
    phone,
    idCard,
    sealNumber,
    notes: labeledNotes !== null ? stripLoadedQuantityText(labeledNotes) : '',
    lineItems: parseMultiVehicleLineItems(rawInput),
  }
}
