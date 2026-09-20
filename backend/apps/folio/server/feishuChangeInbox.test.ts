import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { createFeishuChangeInbox } from './feishuChangeInbox.js'
import { FOLIO_KINDS, type FeishuClient, type FeishuConfig } from './feishuClient.js'
import type { VerifiedFeishuRecordChange } from './feishuDeletionEvents.js'
import { createRepository, type Repository } from './repository.js'

const config: FeishuConfig = {
  appId: 'cli_abcdefgh', appSecret: 'synthetic-secret', appToken: 'bascatalog001',
  tables: Object.fromEntries(FOLIO_KINDS.map((kind) => [kind, { tableId: `tbl_${kind}`, codeFieldId: `fld_${kind}`, fields: kind === 'groups' ? { 集团名称: 'fld_group_name' } : {} }])) as FeishuConfig['tables'],
}

describe('Feishu change inbox', () => {
  let directory = ''; let repository: Repository
  beforeEach(async () => { directory = await mkdtemp(join(tmpdir(), 'folio-change-inbox-')); repository = createRepository(join(directory, 'folio.sqlite')) })
  afterEach(async () => { repository.close(); await rm(directory, { recursive: true, force: true }) })

  it('deduplicates a verified callback and attaches it by external identity instead of name', async () => {
    const fields = { 集团名称: '当前集团', 集团类型: null, 简称: null, 资料状态: '使用中' }
    const record = repository.upsertSyncRecord({ kind: 'groups', externalId: 'rec_stable_001', fields, baseline: fields, actorAuthUserId: 'system:feishu' })
    const client = { resolveUserName: async () => ({ openId: 'ou-editor-1', name: '飞书编辑者' }) } as unknown as FeishuClient
    const inbox = createFeishuChangeInbox(join(directory, 'folio.sqlite'), repository, client, config)
    const change: VerifiedFeishuRecordChange = { eventId: 'evt-edit-001', actionIndex: 2, appToken: config.appToken, kind: 'groups', tableId: config.tables.groups.tableId, recordId: 'rec_stable_001', action: 'record_edited', operator: { openId: 'ou-editor-1' }, updateTime: 1_726_000_001, beforeValue: [{ fieldId: 'fld_group_name', fieldValue: '["旧集团"]' }], afterValue: [{ fieldId: 'fld_group_name', fieldValue: '["新集团"]' }] }
    inbox.enqueue(change); inbox.enqueue(change)
    await inbox.process(); await inbox.close()
    const events = repository.listRecordChanges('groups', record.id).filter((item) => item.evidence.eventId === change.eventId)
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ actor: { externalUserId: { openId: 'ou-editor-1' }, displayName: '飞书编辑者' }, occurredAt: new Date(1_726_000_001 * 1000).toISOString(), fieldChanges: [{ field: '集团名称', before: '旧集团', after: '新集团', beforeKnown: true, afterKnown: true }], evidence: { kind: 'event', exactFieldEvidence: true } })
  })
  it('normalizes decimal strings in signed numeric snapshots without losing exact evidence', async () => {
    const product = repository.createRecord({kind:'products',fields:{产品名称:'QA 数字产品'},actorAuthUserId:'qa'})
    const sku = repository.upsertSyncRecord({kind:'skus',externalId:'rec_numeric',fields:{所属产品:[product.id],每包装净含量:12.5,计量单位:'kg',包装单位:'箱',每包装净重:12.5,净重单位:'kg',资料状态:'使用中'},actorAuthUserId:'system:feishu'})
    const numericConfig: FeishuConfig = {...config,tables:{...config.tables,skus:{...config.tables.skus,fields:{每包装净含量:'fld_amount'}}}}
    const inbox = createFeishuChangeInbox(join(directory,'folio.sqlite'),repository,{resolveUserName:async()=>null} as unknown as FeishuClient,numericConfig)
    inbox.enqueue({eventId:'evt-numeric',actionIndex:0,appToken:config.appToken,kind:'skus',tableId:config.tables.skus.tableId,recordId:'rec_numeric',action:'record_edited',operator:null,updateTime:null,beforeValue:[{fieldId:'fld_amount',fieldValue:JSON.stringify('12.5')}],afterValue:[{fieldId:'fld_amount',fieldValue:JSON.stringify('13.5')}]})
    await inbox.process(); await inbox.close()
    expect(repository.listRecordChanges('skus',sku.id).find(item=>item.evidence.eventId==='evt-numeric')).toMatchObject({fieldChanges:[{field:'每包装净含量',before:12.5,after:13.5,beforeKnown:true,afterKnown:true}],evidence:{exactFieldEvidence:true}})
  })

})
