import { DatabaseSync } from 'node:sqlite'
import { rm } from 'node:fs/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { refreshSubmittedStatuses, resumeQueuedEvents } from './feishuEventMaintenance.js'
import { createFeishuStateRefresher } from './feishuIntegration.js'
import { createFeishuIntegrationFixture } from '../tests/fixtures/feishuIntegrationFixture.js'

const { directories, testServers } = createFeishuIntegrationFixture()
afterEach(async () => { await testServers.closeAll(); await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true, force: true }))) })

describe('Expenses Feishu state refresher', () => {
  it('coalesces overlapping refresh rounds and allows the next scheduled round', async () => {
    let release!: () => void
    const pending = new Promise<void>((resolvePending) => { release = resolvePending })
    const source = {
      resumeQueuedEvents: vi.fn(() => pending),
      refreshSubmittedStatuses: vi.fn(() => pending),
    }
    const onError = vi.fn()
    const refresh = createFeishuStateRefresher(source, onError)

    const first = refresh()
    const overlapping = refresh()

    expect(overlapping).toBe(first)
    await vi.waitFor(() => {
      expect(source.resumeQueuedEvents).toHaveBeenCalledTimes(1)
      expect(source.refreshSubmittedStatuses).toHaveBeenCalledTimes(1)
    })
    release()
    await first
    await refresh()

    expect(source.resumeQueuedEvents).toHaveBeenCalledTimes(2)
    expect(source.refreshSubmittedStatuses).toHaveBeenCalledTimes(2)
    expect(onError).not.toHaveBeenCalled()
  })

  it('skips pending submissions and queued events belonging to retired/deleted connections', async () => {
    const db = new DatabaseSync(':memory:')
    try {
      db.exec(`
        CREATE TABLE expenses_feishu_connections (id TEXT PRIMARY KEY);
        CREATE TABLE expenses_feishu_submissions (id TEXT PRIMARY KEY, connection_id TEXT, instance_code TEXT, status TEXT, owner_auth_user_id TEXT, feishu_user_id TEXT, app_id TEXT DEFAULT '', updated_at TEXT);
        CREATE TABLE expenses_feishu_events_v2 (id TEXT PRIMARY KEY, connection_id TEXT, instance_code TEXT, applicant_feishu_user_id TEXT, event_status TEXT, status TEXT, attempts INTEGER, error_message TEXT, created_at TEXT, updated_at TEXT);
        CREATE TABLE expenses_feishu_verified_event_inbox (queue_event_id TEXT);
        CREATE TABLE expenses_feishu_canonical_metadata (connection_id TEXT, app_id TEXT);
      `)
      db.prepare('INSERT INTO expenses_feishu_connections VALUES (?)').run('guanghui')
      db.prepare('INSERT INTO expenses_feishu_submissions VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run('sub-retired', 'primary', 'inst-retired', 'submitted', 'u1', 'fu1', '', '2026-10-25T00:00:00.000Z')
      db.prepare('INSERT INTO expenses_feishu_events_v2 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run('evt-retired', 'primary', 'inst-retired', 'fu1', 'PENDING', 'pending', 0, '', '2026-10-25T00:00:00.000Z', '2026-10-25T00:00:00.000Z')

      const submittedReader = vi.fn()
      const getApprovalInstance = vi.fn()
      const host = {
        db,
        codec: {} as never,
        timestamp: () => '2026-11-27T00:00:00.000Z',
        now: () => new Date('2026-11-27T00:00:00.000Z'),
        connectionForScope: vi.fn(),
        submittedReader,
        getApprovalInstance,
        returnedTaskSnapshot: vi.fn(() => null),
      }

      await refreshSubmittedStatuses(host)
      await resumeQueuedEvents(host)

      expect(submittedReader).not.toHaveBeenCalled()
      expect(getApprovalInstance).not.toHaveBeenCalled()
    } finally { db.close() }
  })
})
