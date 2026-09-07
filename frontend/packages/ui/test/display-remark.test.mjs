import assert from 'node:assert/strict'
import test from 'node:test'
import { tsImport } from 'tsx/esm/api'

const { displayRemark } = await tsImport('../src/displayRemark.ts', import.meta.url)

test('sidebar remarks suppress exact role duplicates without interpreting permissions', () => {
  for (const remark of ['admin', ' ADMIN ', '管理员', '平台管理员', '', '  ', null, undefined]) {
    assert.equal(displayRemark(remark, ['admin', '管理员', '平台管理员']), '')
  }
  assert.equal(displayRemark(' dashboard_viewer ', ['dashboard_viewer', '总览看板']), '')
  assert.equal(displayRemark(' 总览看板 ', ['dashboard_viewer', '总览看板']), '')
  assert.equal(displayRemark(' 制单审核 ', ['admin', '管理员']), '制单审核')
  assert.equal(displayRemark('用印管理员', ['admin', '管理员']), '用印管理员')
  assert.equal(displayRemark('admin', ['operator', '用印员']), 'admin')
  assert.equal(displayRemark('财务', ['unknown', '角色待确认']), '财务')
})
