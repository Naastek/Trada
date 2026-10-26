import { SAMPLE_ROWS } from './fixtures/catalog'
import { createRoot } from 'react-dom/client'
import { useEffect, useState } from 'react'
import zhCN from 'antd/es/locale/zh_CN'
// Benchmark-only alias provided by the task Vite config. No production dependency.
import { Button, ConfigProvider, Form, Input, Modal, Table } from 'antd'

function Benchmark() {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [form] = Form.useForm()
  const [rows, setRows] = useState(SAMPLE_ROWS)
  const [selectedId, setSelectedId] = useState('')
  useEffect(() => { performance.mark('ant-ready') }, [])
  const [notice, setNotice] = useState('')
  return <ConfigProvider locale={zhCN} theme={{ token: { colorPrimary: '#1c4a3f', borderRadius: 6, controlHeight: 32, fontSize: 13 } }}>
    <main style={{ maxWidth: 1000, margin: '32px auto', padding: 16 }}>
      <h1>Ant 原生任务比较</h1><p>锁定 antd 6.6.7，合成数据，仅内存；本页不是生产功能。</p><a href="./synthesis.html">返回 Trada 比较</a>
      <Table pagination={false} rowKey="id" dataSource={rows} columns={[{ title: '编号', dataIndex: 'code' }, { title: '集团名称', dataIndex: 'name', sorter: (a, b) => a.name.localeCompare(b.name) }, { title: '同步状态', render: () => '已同步' }, { title: '操作', render: (_, row) => <Button onClick={() => { form.setFieldsValue({ name: row.name }); setSelectedId(row.id); setOpen(true) }}>编辑</Button> }]} />
      <p role="status">{notice}</p>
      <Modal title="编辑往来集团" open={open} onCancel={() => setOpen(false)} confirmLoading={busy} onOk={() => form.submit()}>
        <Form form={form} layout="vertical" scrollToFirstError={{ focus: true }} onFinish={async values => { if (busy) return; setBusy(true); await new Promise(resolve => setTimeout(resolve, 600)); setRows(current => current.map(row => row.id === selectedId ? { ...row, name: values.name } : row)); setBusy(false); setOpen(false); setNotice('示例资料已更新，仅本页内存有效。') }}>
          <Form.Item label="集团名称" name="name" rules={[{ required: true, whitespace: true, message: '请填写集团名称。' }]}><Input disabled={busy} /></Form.Item>
        </Form>
      </Modal>
    </main>
  </ConfigProvider>
}
const root = createRoot(document.getElementById('root')!)
root.render(<Benchmark />)
if (import.meta.hot) import.meta.hot.dispose(() => root.unmount())
