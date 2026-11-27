import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { defaultBatchTarget, resolveDefaultFeishuConnection } from './feishuBatchTarget.js'
import type { FeishuConnection, FeishuIdentityLink } from './feishuIntegration.js'

const databases: DatabaseSync[] = []
afterEach(() => { for (const db of databases.splice(0)) db.close() })
function fixture(policy: unknown = 'guanghui') {
  const db = new DatabaseSync(':memory:'); databases.push(db)
  db.exec(`create table expenses_settings(key text primary key,value_json text);
    create table expenses_feishu_user_defaults(auth_user_id text primary key,connection_id text,updated_at text)`)
  if (policy !== undefined) db.prepare('insert into expenses_settings values(?,?)').run('feishu_default_connection', JSON.stringify(policy))
  const connections = ['primary', 'guanghui'].map((id) => ({ id, enabled: true, approvalCode: `${id}-approval` }) as FeishuConnection)
  const bound = new Set(['primary', 'guanghui'])
  const identity = (authUserId: string, connectionId: string) => bound.has(connectionId) ? { authUserId, connectionId } as FeishuIdentityLink : null
  const resolve = (user = 'user-1') => resolveDefaultFeishuConnection(db, user, connections, identity, () => '2026-10-25T06:00:00.000Z')
  return { db, connections, bound, identity, resolve }
}
describe('system default Feishu connection', () => {
  it('prefills Guanghui for each new bound user when both connections are available', () => {
    const { resolve, db } = fixture()
    expect(resolve()).toEqual({ connectionId: 'guanghui', resolution: 'auto_assigned' })
    expect(resolve('user-2')).toEqual({ connectionId: 'guanghui', resolution: 'auto_assigned' })
    expect(resolve()).toEqual({ connectionId: 'guanghui', resolution: 'saved' })
    expect(db.prepare('select count(*) as count from expenses_feishu_user_defaults').get()?.count).toBe(2)
  })
  it('preserves a subsequent personal choice', () => {
    const { resolve, db } = fixture()
    resolve()
    db.prepare('update expenses_feishu_user_defaults set connection_id=?').run('primary')
    expect(resolve()).toEqual({ connectionId: 'primary', resolution: 'saved' })
  })
  it.each(['disabled', 'unbound', 'missing', 'malformed'])('does not fall back to Shanghai when the configured default is %s', (reason) => {
    const { resolve, connections, bound, db } = fixture()
    if (reason === 'disabled') connections[1]!.enabled = false
    if (reason === 'unbound') bound.delete('guanghui')
    if (reason === 'missing') connections.pop()
    if (reason === 'malformed') db.prepare('update expenses_settings set value_json=?').run('{invalid')
    expect(resolve()).toEqual({ connectionId: '', resolution: 'selection_required' })
    expect(db.prepare('select count(*) as count from expenses_feishu_user_defaults').get()?.count).toBe(0)
  })
  it('assigns Guanghui after binding without persisting a premature Shanghai default', () => {
    const { resolve, bound, connections, identity } = fixture()
    bound.delete('guanghui')
    expect(resolve().connectionId).toBe('')
    expect(defaultBatchTarget(connections[1]!, 'user-1', identity)).toBeUndefined()
    bound.add('guanghui')
    expect(resolve().connectionId).toBe('guanghui')
    expect(defaultBatchTarget(connections[1]!, 'user-1', identity)).toEqual({ connectionId: 'guanghui', approvalCode: 'guanghui-approval' })
  })
  it('keeps existing selection rules when no system default is configured', () => {
    const { resolve, db, bound } = fixture()
    db.prepare('delete from expenses_settings').run()
    expect(resolve()).toEqual({ connectionId: '', resolution: 'selection_required' })
    bound.delete('primary')
    expect(resolve()).toEqual({ connectionId: 'guanghui', resolution: 'auto_assigned' })
  })
  it.each([null, {}, []])('rejects a non-string system default %j without selecting another organization', (policy) => {
    const { resolve } = fixture(policy)
    expect(resolve()).toEqual({ connectionId: '', resolution: 'selection_required' })
  })
  it('keeps an invalid personal default unresolved', () => {
    const { resolve, db } = fixture()
    db.prepare('insert into expenses_feishu_user_defaults values(?,?,?)').run('user-1', 'retired', 'before')
    expect(resolve()).toEqual({ connectionId: '', resolution: 'selection_required' })
  })
  it('assigns the sole enabled connection to new batches even before the user binds Feishu', () => {
    const guanghui = { id: 'guanghui', enabled: true, approvalCode: 'guanghui-approval' } as FeishuConnection
    const unbound = () => null
    expect(defaultBatchTarget(null, 'user-1', unbound, [guanghui])).toEqual({
      connectionId: 'guanghui',
      approvalCode: 'guanghui-approval',
    })
  })
})
