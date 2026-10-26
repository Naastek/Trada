import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Field, FileInput, FormGrid, SelectField } from '../../src/form'
import { ChoiceSelectField } from '../../src/choiceSelect'
import { Button } from '../../src/controls'
import { Page, Panel } from '../../src/surfaces'
import '../../src/motion.css'
import '../../src/styles.css'

function Fixture() {
  const [name, setName] = useState('')
  const [subject, setSubject] = useState('')
  const [roles, setRoles] = useState<string[]>([])
  const [file, setFile] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  return <main style={{ padding: 20 }}><Page title="表单反馈验收" showTitle description="真实共享控件，文件只在本页内存中选择，不上传。"><Panel title="字段与状态">
    <FormGrid noValidate onSubmit={event => event.preventDefault()}>
      <Field label="名称" required value={name} onChange={setName} error={name ? undefined : '请填写名称。'} description="说明和错误只作为描述，不进入字段名称。" />
      <SelectField label="所属主体" required value={subject} onChange={setSubject} error={subject ? undefined : '请选择主体。'} options={[{ value: 'fixture-subject', label: '本地主体样例' }]} />
      <ChoiceSelectField label="往来角色" required allowMultiSelect selectedValues={roles} onSelectedValuesChange={setRoles} error={roles.length ? undefined : '请选择角色。'} options={[{ value: 'customer', label: '客户' }, { value: 'supplier', label: '供应商' }]} />
      <FileInput label="原件" file={file} placeholder="选择 PDF 文件" accept=".pdf" onFileSelect={setFile} formats={['PDF']} />
      <Field label="只读值" value="原值保留" onChange={() => undefined} readOnly />
      <Field label="不可用值" value="无权限编辑" onChange={() => undefined} disabled />
      <Button loading={busy} loadingLabel="正在保存…" variant="primary" onClick={async () => { setBusy(true); await new Promise(resolve => setTimeout(resolve, 500)); setBusy(false) }}>保存样例</Button>
    </FormGrid>
  </Panel></Page></main>
}
const root = createRoot(document.getElementById('root')!)
root.render(<Fixture />)
if (import.meta.hot) import.meta.hot.dispose(() => root.unmount())
