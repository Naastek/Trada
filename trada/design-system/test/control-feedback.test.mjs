import assert from 'node:assert/strict'
import test, { beforeEach, afterEach } from 'node:test'
import React, { act } from 'react'
import { JSDOM } from 'jsdom'
import { tsImport } from 'tsx/esm/api'
import { computeAccessibleName, computeAccessibleDescription } from 'dom-accessibility-api'
const initial = new JSDOM('<!doctype html>')
globalThis.window = initial.window
globalThis.document = initial.window.document
const { createRoot } = await import('react-dom/client')
const { Button } = await tsImport('../src/controls.tsx', import.meta.url)
const { EvidenceMarker } = await tsImport('../src/evidence.tsx', import.meta.url)
const { Field, TextAreaField, SelectField, FileInput } = await tsImport('../src/form.tsx', import.meta.url)
const h = React.createElement
globalThis.React = React
let dom, root
beforeEach(() => {
  dom = new JSDOM('<!doctype html><div id="root"></div>', { pretendToBeVisual: true })
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  for (const name of ['window', 'document', 'HTMLElement', 'Element', 'Node']) globalThis[name] = name === 'window' ? dom.window : dom.window[name]
  root = createRoot(document.getElementById('root'))
})
afterEach(async () => { await act(async () => root.unmount()); dom.window.close() })
const render = async node => act(async () => root.render(node))

test('loading preserves focus and suppresses clicks and submit until caller confirms completion', async () => {
  let clicks = 0, submissions = 0
  const button = loading => h('form', { onSubmit: event => { event.preventDefault(); submissions++ } },
    h(Button, { type: 'submit', loading, loadingLabel: '正在保存', onClick: () => clicks++ }, '保存资料'))
  await render(button(false))
  const control = document.querySelector('button'); control.focus()
  await render(button(true))
  assert.equal(control, document.activeElement)
  assert.equal(control.disabled, false)
  assert.equal(control.getAttribute('aria-busy'), 'true')
  assert.equal(control.getAttribute('aria-disabled'), 'true')
  await act(async () => { control.click(); control.click() })
  assert.equal(clicks, 0); assert.equal(submissions, 0)
  await render(button(false))
  assert.equal(control.getAttribute('aria-busy'), null)
  await act(async () => control.click())
  assert.equal(clicks, 1); assert.equal(submissions, 1)
})

test('explicit disabled remains native disabled and caller busy semantics are preserved', async () => {
  let clicks = 0
  await render(h(Button, { loading: false, disabled: true, onClick: () => clicks++ }, '保存'))
  document.querySelector('button').click(); assert.equal(clicks, 0)
  await render(h(Button, { 'aria-busy': true }, '导出'))
  assert.equal(document.querySelector('button').getAttribute('aria-busy'), 'true')
})

test('source markers work independently of either App and never submit their parent form', async () => {
  let selections = 0, submissions = 0
  await render(h('form', { onSubmit: event => { event.preventDefault(); submissions++ } },
    h(EvidenceMarker, { label: '第 2 页金额原文', active: true, onActivate: () => selections++ }, '48.00')))
  const marker = document.querySelector('button')
  assert.equal(computeAccessibleName(marker), '第 2 页金额原文')
  assert.equal(marker.getAttribute('aria-pressed'), 'true')
  await act(async () => marker.click())
  assert.equal(selections, 1); assert.equal(submissions, 0)
})

for (const type of ['text', 'date', 'month', 'textarea']) {
  test(`${type} links explanation and error to the actual control without changing its value`, async () => {
    const Component = type === 'textarea' ? TextAreaField : Field
    const props = { type, label: '业务日期', id: 'business-date', name: 'businessDate', value: type === 'month' ? '2026-10' : '2026-10-25', onChange() {}, description: '以原件为准', error: '请核对日期' }
    await render(h(Component, props))
    const control = document.querySelector('input,textarea')
    assert.equal(control.id, 'business-date'); assert.equal(control.name, 'businessDate')
    assert.equal(control.value, props.value); assert.equal(control.getAttribute('aria-invalid'), 'true')
    assert.equal(computeAccessibleName(control), '业务日期')
    assert.equal(computeAccessibleDescription(control), '以原件为准 请核对日期')
    const ids = control.getAttribute('aria-describedby').split(' ')
    assert.deepEqual(ids.map(id => document.getElementById(id)?.textContent), ['以原件为准', '请核对日期'])
    assert.equal(document.getElementById(ids[1]).getAttribute('role'), 'alert')
    await render(h(Component, { ...props, error: undefined }))
    assert.equal(control.getAttribute('aria-invalid'), null)
    assert.equal(control.getAttribute('aria-describedby'), ids[0])
    assert.equal(computeAccessibleName(control), '业务日期')
    assert.equal(computeAccessibleDescription(control), '以原件为准')
  })
}

test('multiple fields get distinct stable message IDs and no dangling legacy association', async () => {
  await render(h('div', null, h(Field, { label: '名称', value: '', onChange() {}, error: '请填写名称' }), h(Field, { label: '电话', value: '', onChange() {}, error: '请填写电话' })))
  const ids = [...document.querySelectorAll('input')].map(node => node.getAttribute('aria-describedby'))
  assert.notEqual(ids[0], ids[1])
  await render(h(Field, { label: '名称', value: '', onChange() {} }))
  assert.equal(document.querySelector('input').getAttribute('aria-describedby'), null)
})

test('selection and upload errors are associated with the real keyboard targets', async () => {
  await render(h('div', null,
    h(SelectField, { label: '所属主体', value: '', options: [], onChange() {}, error: '请选择主体。', description: '来自资料中心' }),
    h(FileInput, { label: '原件', placeholder: '选择文件', onFileSelect() {}, error: '请上传原件。' })))
  const select = document.querySelector('[role="combobox"]')
  const upload = document.querySelector('.file-input-control')
  assert.equal(computeAccessibleName(select), '选择所属主体')
  assert.equal(computeAccessibleDescription(select), '来自资料中心 请选择主体。')
  assert.equal(computeAccessibleName(upload), '原件上传区')
  assert.match(computeAccessibleDescription(upload), /请上传原件。/)
  for (const control of [select, upload]) {
    assert.equal(control.getAttribute('aria-invalid'), 'true')
    control.focus(); assert.equal(document.activeElement, control)
  }
})
