import { useState } from 'react'
import { Button } from '@trada/ui/controls'
import { Field as TextField, FormGrid, SelectField } from '@trada/ui/form'
import { Modal, ModalActions } from '@trada/ui/surfaces'

import type { FolioCategoryOption, FolioCreateKind, FolioCreateValues, FolioCustomerGroupOption } from './types'
import { emptyFolioCreateValues } from './types'

const titles: Record<FolioCreateKind, string> = {
  customers: '新建客户',
  upstreamCompanies: '新建上游',
  serviceCompanies: '新建主体',
  products: '新建产品',
}

export function FolioCreateModal({
  kind,
  open,
  categories,
  customerGroups,
  onClose,
  onSubmit,
}: {
  kind: FolioCreateKind
  open: boolean
  categories: FolioCategoryOption[]
  customerGroups: FolioCustomerGroupOption[]
  onClose: () => void
  onSubmit: (values: FolioCreateValues) => Promise<void>
}) {
  const [values, setValues] = useState<FolioCreateValues>(emptyFolioCreateValues)
  const [saving, setSaving] = useState(false)

  function resetAndClose() {
    setValues(emptyFolioCreateValues())
    onClose()
  }

  async function handleSubmit() {
    setSaving(true)
    try {
      await onSubmit(values)
      setValues(emptyFolioCreateValues())
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal open={open} title={titles[kind]} onClose={resetAndClose}>
      <FormGrid
        onSubmit={(event) => {
          event.preventDefault()
          void handleSubmit()
        }}
      >
        {kind === 'products' ? (
          <>
            <TextField
              highlight="required"
              label="产品名称"
              required
              value={values.name}
              onChange={(name) => setValues((current) => ({ ...current, name }))}
            />
            <SelectField
              ariaLabel="品类"
              emptyLabel="请选择"
              highlight="required"
              label="品类"
              options={categories.map((category) => ({ value: category.id, label: category.name }))}
              sortOptions={false}
              value={values.categoryId}
              onChange={(categoryId) => setValues((current) => ({ ...current, categoryId, newCategoryName: '' }))}
            />
            <TextField
              label="新品类"
              value={values.newCategoryName}
              onChange={(newCategoryName) => setValues((current) => ({ ...current, newCategoryName, categoryId: newCategoryName ? '' : current.categoryId }))}
            />
            <TextField
              label="规格"
              value={values.specification}
              onChange={(specification) => setValues((current) => ({ ...current, specification }))}
            />
          </>
        ) : null}
        {kind === 'serviceCompanies' ? (
          <>
            <TextField
              highlight="required"
              label="单位名称"
              required
              value={values.name}
              onChange={(name) => setValues((current) => ({ ...current, name }))}
            />
            <TextField
              label="简称"
              value={values.shortName}
              onChange={(shortName) => setValues((current) => ({ ...current, shortName }))}
            />
            <TextField
              label="税号"
              value={values.taxId}
              onChange={(taxId) => setValues((current) => ({ ...current, taxId }))}
            />
          </>
        ) : null}
        {kind === 'customers' || kind === 'upstreamCompanies' ? (
          <>
            <TextField
              highlight="required"
              label="单位名称"
              required
              value={values.name}
              onChange={(name) => setValues((current) => ({ ...current, name }))}
            />
            <TextField
              label="税号"
              value={values.taxId}
              onChange={(taxId) => setValues((current) => ({ ...current, taxId }))}
            />
            <SelectField
              ariaLabel="往来集团"
              emptyLabel="不指定"
              label="往来集团"
              options={customerGroups.map((group) => ({ value: group.id, label: group.name }))}
              sortOptions={false}
              value={values.customerGroupId}
              onChange={(customerGroupId) => setValues((current) => ({ ...current, customerGroupId, newCustomerGroupName: '' }))}
            />
            <TextField
              label="新建往来集团"
              value={values.newCustomerGroupName}
              onChange={(newCustomerGroupName) => setValues((current) => ({ ...current, newCustomerGroupName, customerGroupId: newCustomerGroupName ? '' : current.customerGroupId }))}
            />
            <TextField
              label="联系人"
              value={values.contactName}
              onChange={(contactName) => setValues((current) => ({ ...current, contactName }))}
            />
            <TextField
              label="联系电话"
              value={values.contactPhone}
              onChange={(contactPhone) => setValues((current) => ({ ...current, contactPhone }))}
            />
          </>
        ) : null}
        <ModalActions>
          <Button disabled={saving} type="button" onClick={resetAndClose}>
            取消
          </Button>
          <Button disabled={saving} type="submit" variant="primary">
            保存
          </Button>
        </ModalActions>
      </FormGrid>
    </Modal>
  )
}
