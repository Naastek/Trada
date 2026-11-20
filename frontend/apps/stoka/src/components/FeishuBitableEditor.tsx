import { ErrorState, LoadingState } from '@trada/ui/states'
import { type Dispatch, type SetStateAction } from 'react'
import { HelpTip } from '@trada/ui/surfaces'
import { RefreshCw, Save, Unplug } from 'lucide-react'
import { Button, FormActions, FormGrid, Modal, ModalActions, Stack } from './Primitives'
import { HelpInput, HelpSelect } from './FeishuBitableDisplay'
import { FOLIO_SYNC_FIELDS, usesOrderFolioNumber, PLAN_MAPPING_FIELDS, ORDER_MAPPING_FIELDS, type FeishuBitablePublicStatus } from '../feishuBitable'
import { panelHasFeishuDraft, type FeishuSettingsDraftSections } from '../feishuBitableDraft'
import { type FeishuSettingsPanel } from '../settingsQuery'
import { type MappingDetection } from './feishuBitablePanelModel'
import { fieldSelectOptions, mappingSelectValue } from './feishuBitablePanelModel'
import { useBitableMappingDraft } from '../hooks/useBitableMappingDraft'

type EditorProps = {
  panel: "credentials" | "tables" | "plan-mapping" | "order-mapping"
  status: FeishuBitablePublicStatus
  handleClosePanel: () => void
  appId: string
  setAppId: Dispatch<SetStateAction<string>>
  appSecret: string
  setAppSecret: Dispatch<SetStateAction<string>>
  bitableAppToken: string
  applyBitableLink: (raw: string) => void
  planTableId: string
  applyTableId: (raw: string, kind: "plan" | "order") => void
  orderTableId: string
  planOptions: { value: string; label: string; }[]
  selectPlanTable: (tableId: string) => void
  orderOptions: { value: string; label: string; }[]
  selectOrderTable: (tableId: string) => void
  busy: boolean
  probe: () => Promise<void>
  planFieldNames: string[]
  openPanel: (next: FeishuSettingsPanel) => void
  planMapping: Record<string, string>
  planActions: ReturnType<typeof useBitableMappingDraft>[1]
  weightOptions: Array<{ key: string; title: string; options: Array<{ value: string; label: string }> }>
  discoveredPlanCustomerOptions: string[]
  planCustomerMapping: Record<string, string>
  stokaCustomerSelectOptions: { value: string; label: string; }[]
  mappingDetectionError: string
  mappingDetection: MappingDetection | null
  pendingPlanProductMappings: { sourceValue: string; reason: "unmapped" | "target_unavailable"; }[]
  discoveredProductOptions: string[]
  planProductMapping: Record<string, string>
  stokaProductSelectOptions: { value: string; label: string; }[]
  discoveredPlanWarehouseOptions: string[]
  planWarehouseMapping: Record<string, string>
  stokaWarehouseSelectOptions: { value: string; label: string; }[]
  orderFieldNames: string[]
  orderMapping: Record<string, string>
  orderActions: ReturnType<typeof useBitableMappingDraft>[1]
  discoveredOrderCustomerOptions: string[]
  orderCustomerMapping: Record<string, string>
  pendingOrderProductMappings: { sourceValue: string; reason: "unmapped" | "target_unavailable"; }[]
  discoveredOrderProductOptions: string[]
  orderProductMapping: Record<string, string>
  discoveredOrderWarehouseOptions: string[]
  orderWarehouseMapping: Record<string, string>
  draftSections: FeishuSettingsDraftSections
  draftSavedAt: string
  editorSaveIssues: string[]
  discardPanelDraft: (nextPanel: FeishuSettingsPanel) => void
  feedbackAction: string
  setFeedbackAction: Dispatch<SetStateAction<string>>
  savePanel: (nextPanel: FeishuSettingsPanel) => Promise<boolean>
  saveTablesAndProbe: () => Promise<void>
}

export function FeishuBitableEditor({
  panel,
  status,
  handleClosePanel,
  appId,
  setAppId,
  appSecret,
  setAppSecret,
  bitableAppToken,
  applyBitableLink,
  planTableId,
  applyTableId,
  orderTableId,
  planOptions,
  selectPlanTable,
  orderOptions,
  selectOrderTable,
  busy,
  probe,
  planFieldNames,
  openPanel,
  planMapping,
  planActions,
  weightOptions,
  discoveredPlanCustomerOptions,
  planCustomerMapping,
  stokaCustomerSelectOptions,
  mappingDetectionError,
  mappingDetection,
  pendingPlanProductMappings,
  discoveredProductOptions,
  planProductMapping,
  stokaProductSelectOptions,
  discoveredPlanWarehouseOptions,
  planWarehouseMapping,
  stokaWarehouseSelectOptions,
  orderFieldNames,
  orderMapping,
  orderActions,
  discoveredOrderCustomerOptions,
  orderCustomerMapping,
  pendingOrderProductMappings,
  discoveredOrderProductOptions,
  orderProductMapping,
  discoveredOrderWarehouseOptions,
  orderWarehouseMapping,
  draftSections,
  draftSavedAt,
  editorSaveIssues,
  discardPanelDraft,
  feedbackAction,
  setFeedbackAction,
  savePanel,
  saveTablesAndProbe,
}: EditorProps) {
  return (
    <Modal
      open
      title={
        panel === 'credentials'
          ? '配置飞书应用凭证'
          : panel === 'tables'
            ? '配置多维表格'
            : panel === 'plan-mapping'
              ? '配置计划列映射'
              : '配置订单列映射'
      }
      onClose={handleClosePanel}
    >
      <Stack compact>
        {panel === 'credentials' ? (
          <>
            <div className="toolbar"><span>请使用 Stoka 专用飞书应用</span><HelpTip label="飞书凭证说明" content="从飞书开放平台的企业自建应用中复制 App ID 和 App Secret。密钥留空保留原值，保存后不回显明文，也不写入自动保存的草稿。" /></div>
            <FormGrid>
              <HelpInput
                label="App ID"
                value={appId}
                placeholder="cli_..."
                autoComplete="off"
                onChange={setAppId}
              />
              <HelpInput
                label="App Secret"
                value={appSecret}
                placeholder={status.appSecretConfigured ? '已保存；留空保持不变' : '从凭证与基础信息复制'}
                type="password"
                autoComplete="new-password"
                onChange={setAppSecret}
              />
            </FormGrid>
          </>
        ) : null}
        {panel === 'tables' ? (
          <>
            <HelpTip label="飞书表格连接说明" content="粘贴完整表格链接，计划表会自动识别，也可在试连接后选择。请先将 Stoka 应用加入表格；只同步计划时，订单表可留空。" />
            <FormGrid>
              <HelpInput
                label="飞书表格链接"
                value={bitableAppToken}
                placeholder={status.bitableAppTokenMasked ? `已保存 ${status.bitableAppTokenMasked}` : '粘贴飞书表格完整链接'}
                autoComplete="off"
                onChange={applyBitableLink}
              />
              <HelpInput
                label="计划表 ID"
                value={planTableId}
                placeholder="tbl..."
                autoComplete="off"
                onChange={(value) => applyTableId(value, 'plan')}
              />
              <HelpInput
                label="订单表 ID"
                value={orderTableId}
                placeholder="tbl..."
                autoComplete="off"
                onChange={(value) => applyTableId(value, 'order')}
              />
              {planOptions.length > 0 ? (
                <HelpSelect
                  label="从试连接结果选择计划表"
                    value={planTableId}
                  onChange={selectPlanTable}
                  options={planOptions}
                  emptyLabel="未选择"
                />
              ) : null}
              {orderOptions.length > 0 ? (
                <HelpSelect
                  label="从试连接结果选择订单表"
                    value={orderTableId}
                  onChange={selectOrderTable}
                  options={orderOptions}
                  emptyLabel="未选择"
                />
              ) : null}
            </FormGrid>
          </>
        ) : null}
        {panel === 'plan-mapping' ? (
          <>
            <div style={{ marginBottom: '1rem', padding: '0.75rem 1rem', background: 'var(--color-surface-subtle, #f8fafc)', borderRadius: '6px', border: '1px solid var(--color-border-subtle, #e2e8f0)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <span style={{ fontWeight: 600 }}>当前表格：</span>
                <span>{status.tables.plans.tableName || '客户计划表'}</span>
              </div>
              <Button icon={<RefreshCw size={13} />} disabled={busy} onClick={() => void probe()}>
                刷新飞书字段与选项
              </Button>
            </div>
            {planOptions.length > 1 ? (
              <div style={{ marginBottom: '1rem' }}>
                <HelpSelect
                  label="切换计划表"
                  value={planTableId}
                  onChange={selectPlanTable}
                  options={planOptions}
                  emptyLabel="请选择计划表"
                />
              </div>
            ) : null}
            {planFieldNames.length === 0 ? (
              <>
                <p>未读取到飞书计划表列。请先配置多维表格链接并执行试连接。</p>
                <FormActions inline>
                  <Button onClick={() => openPanel('tables')}>去配置多维表格</Button>
                  <Button disabled={busy} icon={<Unplug size={15} />} onClick={() => void probe()}>试连接</Button>
                </FormActions>
              </>
            ) : (
              <>
                <div style={{ marginBottom: '0.5rem' }}>
                  <span style={{ fontWeight: 600, fontSize: '0.95rem' }}>字段映射</span>
                </div>
                <FormGrid>
                  {PLAN_MAPPING_FIELDS.map((field) => (
                    <HelpSelect
                      key={`plan-${field.key}`}
                      label={field.title}
                      value={mappingSelectValue(planMapping[field.key], planFieldNames)}
                      onChange={(value) => planActions.selectField(field.key, value)}
                      options={fieldSelectOptions(planFieldNames)}
                      emptyLabel="请选择飞书列"
                      required={field.required}
                    />
                  ))}
                  {weightOptions.map(field => (
                    <HelpSelect key={field.key} label={field.title} value={planMapping[field.key] ?? ''}
                      onChange={value => planActions.selectField(field.key, value)}
                      options={field.options} emptyLabel="请选择飞书字段" />
                  ))}
                </FormGrid>
                {planMapping.customer === FOLIO_SYNC_FIELDS.customer ? (
                  <p className="muted">按 Folio 集团编号匹配。</p>
                ) : (
                  <div style={{ marginTop: '1.25rem', borderTop: '1px solid var(--border-subtle, #e2e8f0)', paddingTop: '1rem' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.5rem' }}>
                      <div>
                        <span style={{ fontWeight: 600, fontSize: '0.95rem' }}>客户映射</span>
                        <span className="muted" style={{ fontSize: '0.8125rem', marginLeft: '0.5rem' }}>
                          匹配飞书「{planMapping.customer || '客户'}」选项至系统客户
                        </span>
                      </div>
                    </div>
                    {discoveredPlanCustomerOptions.length > 0 ? (
                      <FormGrid>
                        {discoveredPlanCustomerOptions.map((optName) => (
                          <HelpSelect
                            key={`plan-cust-opt-${optName}`}
                            label={optName}
                            value={planCustomerMapping[optName] ?? ''}
                            onChange={(val) => planActions.mapEntity('customer', optName, val)}
                            options={stokaCustomerSelectOptions}
                            emptyLabel="请选择 Stoka 客户"
                            required
                          />
                        ))}
                      </FormGrid>
                    ) : (
                      <p className="muted" style={{ fontSize: '0.875rem' }}>
                        未读取到客户选项。请点击上方「刷新飞书字段与选项」，并检查所选飞书客户列。
                      </p>
                    )}
                  </div>
                )}
                {planMapping.product === FOLIO_SYNC_FIELDS.product ? (
                  <p className="muted">按 Folio 产品编号匹配。</p>
                ) : (
                  <div style={{ marginTop: '1.25rem', borderTop: '1px solid var(--border-subtle, #e2e8f0)', paddingTop: '1rem' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.5rem' }}>
                      <div>
                        <span style={{ fontWeight: 600, fontSize: '0.95rem' }}>产品映射</span>
                        <span className="muted" style={{ fontSize: '0.8125rem', marginLeft: '0.5rem' }}>
                          匹配飞书「{planMapping.product || '产品'}」选项至系统产品
                        </span>
                      </div>
                    </div>
                    {mappingDetectionError ? <p className="muted">待匹配产品检测失败：{mappingDetectionError}</p> : null}
                    {mappingDetection?.tables.plans.error ? <p className="muted">计划表产品检测：{mappingDetection.tables.plans.error}</p> : null}
                    {pendingPlanProductMappings.length ? <p className="muted">检测到 {pendingPlanProductMappings.length} 个待处理产品：{pendingPlanProductMappings.map((item) => `${item.sourceValue}${item.reason === 'target_unavailable' ? '（原 SKU 已停用或不存在）' : ''}`).join('、')}。请在下方逐项选择 Stoka SKU。</p> : null}
                    {discoveredProductOptions.length > 0 ? (
                      <FormGrid>
                        {discoveredProductOptions.map((optName) => (
                          <HelpSelect
                            key={`prod-opt-${optName}`}
                            label={optName}
                            value={planProductMapping[optName] ?? ''}
                            onChange={(val) => planActions.mapEntity('product', optName, val)}
                            options={stokaProductSelectOptions}
                            emptyLabel="请选择 Stoka 产品"
                            required
                          />
                        ))}
                      </FormGrid>
                    ) : (
                      <p className="muted" style={{ fontSize: '0.875rem' }}>
                        未读取到产品选项。请点击上方「刷新飞书字段与选项」，并检查所选飞书产品列。
                      </p>
                    )}
                  </div>
                )}
                    {planMapping.warehouse === FOLIO_SYNC_FIELDS.warehouse ? (
                      <p className="muted">按发货仓编号匹配。</p>
                    ) : (
                      <div style={{ marginTop: '1.25rem', borderTop: '1px solid var(--border-subtle, #e2e8f0)', paddingTop: '1rem' }}>
                        <span style={{ fontWeight: 600, fontSize: '0.95rem' }}>港口大仓映射</span>
                        {discoveredPlanWarehouseOptions.length ? <FormGrid>{discoveredPlanWarehouseOptions.map((name) => <HelpSelect key={`plan-wh-${name}`} label={name} value={planWarehouseMapping[name] ?? ''} onChange={(value) => planActions.mapEntity('warehouse', name, value)} options={stokaWarehouseSelectOptions} emptyLabel="请选择 Stoka 港口大仓" required />)}</FormGrid> : <p className="muted">未读取到仓库选项。请点击上方「刷新飞书字段与选项」，并检查所选飞书仓库列。</p>}
                      </div>
                    )}
                <div className="toolbar"><span>数量单位：箱</span><HelpTip label="飞书数量换算说明" content="按产品管理中的每箱净重换算为吨数；每个来源产品和仓库须匹配至系统记录。" /></div>
              </>
            )}
          </>
        ) : null}
        {panel === 'order-mapping' ? (
          <>
            <div style={{ marginBottom: '1rem', padding: '0.75rem 1rem', background: 'var(--color-surface-subtle, #f8fafc)', borderRadius: '6px', border: '1px solid var(--color-border-subtle, #e2e8f0)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <span style={{ fontWeight: 600 }}>当前表格：</span>
                <span>{status.tables.orders.tableName || '客户订单表'}</span>
              </div>
              <Button icon={<RefreshCw size={13} />} disabled={busy} onClick={() => void probe()}>
                刷新飞书字段与选项
              </Button>
            </div>
            {orderOptions.length > 1 ? (
              <div style={{ marginBottom: '1rem' }}>
                <HelpSelect
                  label="切换订单表"
                  value={orderTableId}
                  onChange={selectOrderTable}
                  options={orderOptions}
                  emptyLabel="请选择订单表"
                />
              </div>
            ) : null}
            {orderFieldNames.length === 0 ? (
              <>
                <p>未读取到飞书订单表列。请先配置多维表格链接并执行试连接。</p>
                <FormActions inline>
                  <Button onClick={() => openPanel('tables')}>去配置多维表格</Button>
                  <Button disabled={busy} icon={<Unplug size={15} />} onClick={() => void probe()}>试连接</Button>
                </FormActions>
              </>
            ) : (
              <>
                <div style={{ marginBottom: '0.5rem' }}>
                  <span style={{ fontWeight: 600, fontSize: '0.95rem' }}>字段映射</span>
                </div>
                <FormGrid>
                  {ORDER_MAPPING_FIELDS.map((field) => (
                    <HelpSelect
                      key={`order-${field.key}`}
                      label={field.title}
                      value={mappingSelectValue(
                        field.key === 'customer' && orderMapping.customer === '合同资料'
                          && !orderFieldNames.includes('合同资料') && orderFieldNames.includes('合同')
                          ? '合同'
                          : orderMapping[field.key],
                        orderFieldNames,
                      )}
                      onChange={(value) => orderActions.selectField(field.key, value)}
                      options={fieldSelectOptions(field.key === 'arrivalDate' ? orderFieldNames.filter(name => name !== '出货日期') : orderFieldNames)}
                      emptyLabel="请选择飞书列"
                      required={field.required}
                    />
                  ))}
                </FormGrid>
                {usesOrderFolioNumber('customer', orderMapping.customer) ? (
                  <p className="muted">按 Folio 集团编号匹配。</p>
                ) : (
                  <div style={{ marginTop: '1.25rem', borderTop: '1px solid var(--border-subtle, #e2e8f0)', paddingTop: '1rem' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.5rem' }}>
                      <div>
                        <span style={{ fontWeight: 600, fontSize: '0.95rem' }}>客户映射</span>
                        <span className="muted" style={{ fontSize: '0.8125rem', marginLeft: '0.5rem' }}>
                          匹配飞书「{orderMapping.customer || '客户'}」选项至系统客户
                        </span>
                      </div>
                      {Object.keys(planCustomerMapping).length > 0 ? (
                        <Button
                          onClick={() => {
                            orderActions.inheritEntities('customer', planCustomerMapping)
                          }}
                        >
                          从计划表继承匹配
                        </Button>
                      ) : null}
                    </div>
                    {discoveredOrderCustomerOptions.length > 0 ? (
                      <FormGrid>
                        {discoveredOrderCustomerOptions.map((optName) => (
                          <HelpSelect
                            key={`order-cust-opt-${optName}`}
                            label={optName}
                            value={orderCustomerMapping[optName] ?? ''}
                            onChange={(val) => orderActions.mapEntity('customer', optName, val)}
                            options={stokaCustomerSelectOptions}
                            emptyLabel="请选择 Stoka 客户"
                            required
                          />
                        ))}
                      </FormGrid>
                    ) : (
                      <p className="muted" style={{ fontSize: '0.875rem' }}>
                        未读取到客户选项。请点击上方「刷新飞书字段与选项」，并检查所选飞书客户列。
                      </p>
                    )}
                  </div>
                )}
                {usesOrderFolioNumber('product', orderMapping.product) ? (
                  <p className="muted">按 Folio 产品编号匹配。</p>
                ) : (
                  <div style={{ marginTop: '1.25rem', borderTop: '1px solid var(--border-subtle, #e2e8f0)', paddingTop: '1rem' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.5rem' }}>
                      <div>
                        <span style={{ fontWeight: 600, fontSize: '0.95rem' }}>产品映射</span>
                        <span className="muted" style={{ fontSize: '0.8125rem', marginLeft: '0.5rem' }}>
                          匹配飞书「{orderMapping.product || '产品'}」选项至系统产品
                        </span>
                      </div>
                      {Object.keys(planProductMapping).length > 0 ? (
                        <Button
                          onClick={() => {
                            orderActions.inheritEntities('product', planProductMapping)
                          }}
                        >
                          从计划表继承匹配
                        </Button>
                      ) : null}
                    </div>
                    {mappingDetectionError ? <p className="muted">待匹配产品检测失败：{mappingDetectionError}</p> : null}
                    {mappingDetection?.tables.orders.error ? <p className="muted">订单表产品检测：{mappingDetection.tables.orders.error}</p> : null}
                    {pendingOrderProductMappings.length ? <p className="muted">检测到 {pendingOrderProductMappings.length} 个待处理产品：{pendingOrderProductMappings.map((item) => `${item.sourceValue}${item.reason === 'target_unavailable' ? '（原 SKU 已停用或不存在）' : ''}`).join('、')}。请在下方逐项选择 Stoka SKU。</p> : null}
                    {discoveredOrderProductOptions.length > 0 ? (
                      <FormGrid>
                        {discoveredOrderProductOptions.map((optName) => (
                          <HelpSelect
                            key={`order-prod-opt-${optName}`}
                            label={optName}
                            value={orderProductMapping[optName] ?? ''}
                            onChange={(val) => orderActions.mapEntity('product', optName, val)}
                            options={stokaProductSelectOptions}
                            emptyLabel="请选择 Stoka 产品"
                            required
                          />
                        ))}
                      </FormGrid>
                    ) : (
                      <p className="muted" style={{ fontSize: '0.875rem' }}>
                        未读取到产品选项。请点击上方「刷新飞书字段与选项」，并检查所选飞书产品列。
                      </p>
                    )}
                  </div>
                )}
                    {usesOrderFolioNumber('warehouse', orderMapping.warehouse) ? (
                      <p className="muted">按发货仓编号匹配。</p>
                    ) : (
                      <div style={{ marginTop: '1.25rem', borderTop: '1px solid var(--border-subtle, #e2e8f0)', paddingTop: '1rem' }}>
                        <span style={{ fontWeight: 600, fontSize: '0.95rem' }}>港口大仓映射</span>
                        {discoveredOrderWarehouseOptions.length ? <FormGrid>{discoveredOrderWarehouseOptions.map((name) => <HelpSelect key={`order-wh-${name}`} label={name} value={orderWarehouseMapping[name] ?? ''} onChange={(value) => orderActions.mapEntity('warehouse', name, value)} options={stokaWarehouseSelectOptions} emptyLabel="请选择 Stoka 港口大仓" required />)}</FormGrid> : <p className="muted">未读取到仓库选项。请点击上方「刷新飞书字段与选项」，并检查所选飞书仓库列。</p>}
                      </div>
                    )}
                <div className="toolbar"><span>数量单位：箱</span><HelpTip label="飞书数量换算说明" content="按产品管理中的每箱净重换算为吨数；每个来源产品和仓库须匹配至系统记录。" /></div>
              </>
            )}
          </>
        ) : null}
        <p className="muted" style={{ fontSize: '0.8125rem' }}>
          {panelHasFeishuDraft(panel, draftSections)
            ? `草稿已自动保存${draftSavedAt ? ` (${draftSavedAt.slice(11, 19)})` : ''}`
            : null}
        </p>
        {busy ? <LoadingState message="正在处理飞书配置，请稍候。" /> : editorSaveIssues.length ? (
          <ErrorState title="映射尚未完成，暂时无法保存" message={editorSaveIssues.join(' ')} />
        ) : null}
        <ModalActions>
          {panelHasFeishuDraft(panel, draftSections) ? (
            <Button onClick={() => discardPanelDraft(panel)}>放弃草稿</Button>
          ) : null}
          <Button
            icon={<Save size={15} />}
            disabled={
              busy
              || editorSaveIssues.length > 0
            }
            variant="primary"
            loading={busy && feedbackAction === 'panel'} onClick={() => { setFeedbackAction('panel'); void savePanel(panel); }}
          >
            {panel === 'credentials'
              ? '保存应用凭证'
              : panel === 'tables'
                ? '保存表格'
                : panel === 'plan-mapping'
                  ? '保存计划列映射'
                  : '保存订单列映射'}
          </Button>
          {panel === 'tables' ? (
            <Button disabled={busy} icon={<Unplug size={15} />} loading={busy && feedbackAction === 'tables'} onClick={() => { setFeedbackAction('tables'); void saveTablesAndProbe(); }}>保存并试连接</Button>
          ) : null}
        </ModalActions>
      </Stack>
    </Modal>
  )
}
