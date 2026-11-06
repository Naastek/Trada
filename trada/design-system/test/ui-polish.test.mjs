import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import test, { beforeEach, afterEach } from 'node:test'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { JSDOM } from 'jsdom'
import { tsImport } from 'tsx/esm/api'
import { collectCssRules } from './css-test-utils.mjs'

const { FileInput } = await tsImport('../src/form.tsx', import.meta.url)
const h = React.createElement
let dom, root
beforeEach(() => {
  dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost', pretendToBeVisual: true })
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  for (const name of ['window', 'document', 'HTMLElement', 'Element', 'Node', 'File', 'KeyboardEvent']) {
    globalThis[name] = name === 'window' ? dom.window : dom.window[name]
  }
  root = createRoot(document.getElementById('root'))
})
afterEach(async () => { await act(async () => root.unmount()); dom.window.close() })

test('upload keeps formats, filename, description and rejection visible without changing its accessible name', async () => {
  const file = new File(['sample'], '很长的示例发票文件名称.pdf', { type: 'application/pdf' })
  let selections = 0
  await act(async () => root.render(h(FileInput, {
    label: '发票', placeholder: '选择发票', file, formats: ['PDF', 'PNG', 'JPEG'],
    description: '只使用示例文件，支持拖拽或粘贴。', accept: '.pdf', onFileSelect: () => { selections += 1 },
  })))
  const control = document.querySelector('[role="button"]')
  const input = document.querySelector('input[type="file"]')
  assert.equal(control.getAttribute('aria-label'), '发票上传区')
  assert.equal(document.querySelector('.file-input-name').textContent, file.name)
  assert.equal(document.querySelector('.file-input-formats').textContent, '支持格式PDFPNGJPEG')
  for (const id of control.getAttribute('aria-describedby').split(' ')) assert.ok(document.getElementById(id))
  let pickerCalls = 0
  input.click = () => { pickerCalls += 1 }
  for (const key of ['Enter', ' ']) {
    await act(async () => control.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })))
  }
  assert.equal(pickerCalls, 2)
  const drop = new window.Event('drop', { bubbles: true, cancelable: true })
  Object.defineProperty(drop, 'dataTransfer', { value: { files: [new File(['sample'], 'example.exe')] } })
  await act(async () => control.dispatchEvent(drop))
  assert.equal(selections, 0)
  assert.equal(document.querySelector('[role="alert"]').textContent, '文件格式不支持。')
  assert.ok(document.querySelector('.file-input-formats'))
  assert.equal(document.querySelector('.file-input-name').textContent, file.name)
})

test('disabled upload does not open a picker from click or keyboard', async () => {
  await act(async () => root.render(h(FileInput, { label: '附件', placeholder: '选择附件', disabled: true })))
  const control = document.querySelector('[role="button"]')
  assert.equal(control.tabIndex, -1)
  assert.equal(control.getAttribute('aria-disabled'), 'true')
  let pickerCalls = 0
  document.querySelector('input[type="file"]').click = () => { pickerCalls += 1 }
  await act(async () => {
    control.click()
    control.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })
  assert.equal(pickerCalls, 0)
})

test('shared screen styles keep auxiliary text at least 12px', () => {
  const base = new URL('../src/', import.meta.url)
  const cssFiles = readdirSync(base, { recursive: true }).filter((name) => name.endsWith('.css'))
  for (const file of cssFiles) {
    const css = readFileSync(new URL(file, base), 'utf8')
    for (const rule of collectCssRules(css)) for (const declaration of rule.body.split(';')) {
      const [property, value] = declaration.split(':').map(part => part.trim())
      if (property !== 'font-size') continue
      const match = /^(\d*\.?\d+)px$/.exec(value)
      if (match) assert.ok(Number(match[1]) >= 12, `${file} has ${value} screen text`)
    }
  }
})
