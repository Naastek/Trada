import { describe, expect, it } from 'vitest'
import {
  extractFolioProductSpecification,
  folioEntityName,
  folioEntityShortName,
  folioGroupName,
  folioLinkedGroupIds,
  folioLocationName,
  folioLocationRegion,
  folioProductName,
  isFolioCustomerEntity,
  isFolioCustomerGroup,
  isFolioOwnEntity,
  isFolioRecordActive,
  isFolioSupplierEntity,
  isFolioSupplierOnlyGroup,
} from './folioFields.js'

describe('folioFields shared parsers', () => {
  it('evaluates record availability and 资料状态 consistently', () => {
    expect(isFolioRecordActive({ availability: 'available', fields: {} })).toBe(true)
    expect(isFolioRecordActive({ availability: 'available', fields: { 资料状态: '正常' } })).toBe(true)
    expect(isFolioRecordActive({ availability: 'available', fields: { 资料状态: '停用' } })).toBe(false)
    expect(isFolioRecordActive({ availability: 'available', fields: { 资料状态: '归档' } })).toBe(false)
    expect(isFolioRecordActive({ availability: 'archived', fields: { 资料状态: '正常' } })).toBe(false)
  })

  it('classifies entities and groups by 主体用途 and 往来角色', () => {
    const customerEntity = { kind: 'entities', fields: { 主体用途: ['往来主体'], 往来角色: ['客户'], 全名: '客户甲', 简称: '甲' } }
    const ownEntity = { kind: 'entities', fields: { 主体用途: ['我方主体'], 全名: '我方主体' } }
    const supplierEntity = { kind: 'entities', fields: { 主体用途: ['往来主体'], 往来角色: ['供应商'], 全名: '供应商乙' } }
    const customerGroup = { kind: 'groups', fields: { 往来角色: ['客户'], 集团名称: '集团A' } }
    const supplierOnlyGroup = { kind: 'groups', fields: { 往来角色: ['供应商'], 集团名称: '供应集团' } }

    expect(isFolioCustomerEntity(customerEntity)).toBe(true)
    expect(isFolioOwnEntity(customerEntity)).toBe(false)
    expect(isFolioOwnEntity(ownEntity)).toBe(true)
    expect(isFolioSupplierEntity(supplierEntity)).toBe(true)
    expect(isFolioCustomerGroup(customerGroup)).toBe(true)
    expect(isFolioSupplierOnlyGroup(supplierOnlyGroup)).toBe(true)
    expect(isFolioSupplierOnlyGroup(customerGroup)).toBe(false)

    expect(folioEntityName(customerEntity.fields)).toBe('客户甲')
    expect(folioEntityShortName(customerEntity.fields)).toBe('甲')
    expect(folioEntityShortName(ownEntity.fields)).toBe('我方主体')
    expect(folioGroupName(customerGroup.fields)).toBe('集团A')
  })

  it('derives product specifications and location fields', () => {
    expect(extractFolioProductSpecification({ 规格名称: '1L*12/箱' })).toBe('1L*12/箱')
    expect(extractFolioProductSpecification({ 规格名称: '待完善规格', 每包装净含量: 25, 计量单位: 'kg', 包装单位: '袋' })).toBe('25 kg/袋')
    expect(extractFolioProductSpecification({ 每包装净重: 10, 净重单位: 'kg', 包装单位: '箱' })).toBe('10 kg/箱')
    expect(extractFolioProductSpecification({ 规格型号: '老规格' })).toBe('老规格')
    expect(folioProductName({ 产品全名: '黄油A' })).toBe('黄油A')
    expect(folioLocationName({ 仓库名称: '上海冷库' })).toBe('上海冷库')
    expect(folioLocationRegion({ 所在地区: '华东' })).toBe('华东')
    expect(folioLinkedGroupIds({ 所属集团: ['g1', '  ', 'g2'] })).toEqual(['g1', 'g2'])
  })
})
