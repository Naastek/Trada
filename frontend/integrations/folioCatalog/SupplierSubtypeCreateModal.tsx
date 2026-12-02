import { useState } from 'react'
import { Button } from '@trada/ui/controls'
import { Field } from '@trada/ui/form'
import { Modal, ModalActions } from '@trada/ui/surfaces'
import { ApiError, folioApi } from './api'

export function SupplierSubtypeCreateModal({
  open,
  onClose,
  onCreated,
}: {
  open: boolean
  onClose: () => void
  onCreated: (result: { option: string; options: string[]; created: boolean }) => void
}) {
  const [name, setName] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  function handleClose() {
    if (saving) return
    setName('')
    setError('')
    onClose()
  }

  async function handleSubmit() {
    const trimmed = name.trim()
    if (!trimmed) {
      setError('请输入供应商细分名称')
      return
    }
    setSaving(true)
    setError('')
    try {
      const result = await folioApi.addSupplierSubtype(trimmed)
      setName('')
      onCreated(result)
      onClose()
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : '新增供应商细分失败，请重试。')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal open={open} title="新增供应商细分" onClose={handleClose}>
      <Field
        label="细分名称"
        placeholder="例如：报关、包材、检测"
        value={name}
        maxLength={24}
        disabled={saving}
        error={error}
        description="核心项为「货品 / 物流 / 仓储」；新增后全站供应商细分下拉立即可选。"
        onChange={(next) => {
          setName(next)
          if (error) setError('')
        }}
      />
      <ModalActions>
        <Button disabled={saving} onClick={handleClose}>
          取消
        </Button>
        <Button variant="primary" loading={saving} disabled={!name.trim() || saving} onClick={() => void handleSubmit()}>
          确认新增
        </Button>
      </ModalActions>
    </Modal>
  )
}
