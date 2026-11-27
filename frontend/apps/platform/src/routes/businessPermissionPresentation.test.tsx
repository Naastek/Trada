import { describe, expect, it } from 'vitest'

import {
  FORMDESK_ROLE_OPTIONS, RICHER_ROLE_OPTIONS, SEAL_ROLE_OPTIONS, STOKA_ROLE_OPTIONS,
  formDeskRoleLabel, richerLocalStatusLabel, richerRoleLabel, sealRoleLabel,
  stokaLocalStatusLabel, stokaRoleDescription, stokaRoleLabel,
} from './businessPermissionPresentation'

describe('business permission presentation', () => {
  it('keeps role option order and the original labels', () => {
    expect(STOKA_ROLE_OPTIONS.map(({ value }) => value)).toEqual([
      'admin', 'planner', 'sales_assistant', 'key_account', 'upstream_china',
      'upstream_singapore', 'dashboard_viewer',
    ])
    expect(FORMDESK_ROLE_OPTIONS.map(({ value }) => value)).toEqual(['admin', 'user'])
    expect(SEAL_ROLE_OPTIONS.map(({ value }) => value)).toEqual(['admin', 'operator'])
    expect(RICHER_ROLE_OPTIONS.map(({ value }) => value)).toEqual(['admin', 'finance', 'sales'])
    expect(stokaRoleLabel('planner')).toBe('计划员')
    expect(richerRoleLabel('finance')).toBe('财务')
  })

  it('preserves missing and unknown role fallbacks without normalizing input', () => {
    expect(formDeskRoleLabel(undefined)).toBe('未返回')
    expect(sealRoleLabel(undefined)).toBe('未返回')
    expect(formDeskRoleLabel('')).toBe('')
    expect(sealRoleLabel('custom\r\nrole')).toBe('custom\r\nrole')
    expect(stokaRoleLabel('custom' as Parameters<typeof stokaRoleLabel>[0])).toBe('custom')
    expect(richerRoleLabel('custom' as Parameters<typeof richerRoleLabel>[0])).toBe('custom')
    expect(stokaRoleDescription(undefined)).toBe('角色权限由 Stoka 统一维护')
  })

  it('keeps local-status fallbacks and every Stoka description intact', () => {
    expect(stokaLocalStatusLabel('active')).toBe('启用')
    expect(stokaLocalStatusLabel('inactive')).toBe('停用')
    expect(richerLocalStatusLabel('active')).toBe('启用')
    expect(richerLocalStatusLabel('inactive')).toBe('停用')
    expect(stokaRoleDescription('dashboard_viewer')).toBe('只读查看总览、缺口、预警和 Stoka 设置')
  })
})
