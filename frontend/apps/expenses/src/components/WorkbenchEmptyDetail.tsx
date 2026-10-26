import { SelectField, TextAreaControl } from '@trada/ui/form'

/** Keep the invoice workspace legible before a file is selected, without an editable fake draft. */
export function WorkbenchEmptyDetail({ categories }: { categories: string[] }) {
  return <>
    <div className="workbench-detail__placeholder">选择发票后显示预览</div>
    <div className="workbench-detail__form">
      <SelectField ariaLabel="报销类目 *" disabled emptyLabel="请选择" label="报销类目 *" options={categories.map((category) => ({ value: category, label: category }))} value="" onChange={() => {}} />
      <label><span>金额（元）*</span><input aria-label="金额（元）*" disabled value="" /></label>
      <SelectField ariaLabel="发票类型 *" disabled emptyLabel="请选择" label="发票类型 *" options={[{ value: '普通发票', label: '普通发票' }, { value: '增值税专用发票', label: '增值税专用发票' }]} value="" onChange={() => {}} />
      <label><span>备注</span><TextAreaControl aria-label="备注" disabled rows={4} value="" /></label>
    </div>
  </>
}
