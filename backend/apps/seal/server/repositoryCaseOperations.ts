import { DatabaseSync } from 'node:sqlite'
import type { ProvisionPlatformUserProfileInput,SealCaseInput,SealCaseRecord,SealProfile } from '../shared/types.js'
import { HttpError } from './httpError.js'
import { normalizePermissionOverrides } from './permissions.js'
import type { SealActor,SealPermissionState,SetPermissionOverridesInput,SetProfileStatusInput,SetSealRoleInput } from './repository.js'
import { CASE_BATCH_METADATA_COLUMNS,CASE_BATCH_METADATA_JOIN_CASES,indexCase,mapCase,mapCases,mapProfile,type CaseRow } from './repositoryCaseModel.js'

import type { SealRuntimeRepository } from './repositoryRuntime.js'
import { assertDraft,assertManualCase,createId,normalizeCaseInput,nowIso } from './repositoryRuntimeHelpers.js'

export function provisionPlatformUserProfile(this: SealRuntimeRepository, db: DatabaseSync, authUserId: string, input: ProvisionPlatformUserProfileInput): SealProfile {
      const normalizedAuthUserId = authUserId.trim()
      const username = input.username.trim()
      const displayName = input.displayName.trim() || username
      const timestamp = nowIso()

      if (!normalizedAuthUserId || !username) {
        throw new HttpError(400, 'Seal profile 初始化参数无效')
      }

      db.prepare(
        `insert into seal_profiles(auth_user_id, username, display_name, status, created_at, updated_at)
         values(?, ?, ?, 'active', ?, ?)
         on conflict(auth_user_id) do update set
           username = excluded.username,
           display_name = excluded.display_name,
           updated_at = excluded.updated_at`,
      ).run(normalizedAuthUserId, username, displayName, timestamp, timestamp)

      const profile = this.getProfileByAuthUserId(normalizedAuthUserId)
      if (!profile) {
        throw new HttpError(500, 'Seal profile 初始化失败')
      }

      return profile
    }

export function listProfiles(this: SealRuntimeRepository, db: DatabaseSync): SealProfile[] {
      const rows = db.prepare(
        `select auth_user_id as authUserId,
                username,
                display_name as displayName,
                role,
                status,
                created_at as createdAt,
                updated_at as updatedAt
           from seal_profiles
           order by status asc, display_name asc, username asc`,
      ).all() as unknown as Array<Omit<SealProfile, 'role' | 'status'> & { role: string; status: string }>
      const profiles: SealProfile[] = []
      for (const row of rows) profiles.push(mapProfile(row))
      return profiles
    }

export function setSealRole(this: SealRuntimeRepository, db: DatabaseSync, authUserId: string, input: SetSealRoleInput): SealPermissionState {
      if (input.isPlatformAdmin) {
        throw new HttpError(409, '平台管理员在 Seal 中始终是管理员')
      }
      const profile = this.findProfileByAuthUserId(authUserId)
      const timestamp = nowIso()
      db.prepare('update seal_profiles set role = ?, updated_at = ? where auth_user_id = ?').run(
        input.role,
        timestamp,
        profile.authUserId,
      )
      this.recordAuditLog('', input.actor, 'platform_role_updated', {
        targetAuthUserId: profile.authUserId,
        previousRole: profile.role,
        nextRole: input.role,
      })

      return this.permissionState(profile.authUserId)
    }

export function setProfileStatus(this: SealRuntimeRepository, db: DatabaseSync, authUserId: string, input: SetProfileStatusInput): SealPermissionState {
      if (input.isPlatformAdmin) {
        throw new HttpError(409, '平台管理员在 Seal 中始终启用')
      }
      const profile = this.findProfileByAuthUserId(authUserId)
      const timestamp = nowIso()

      db.exec('begin')
      try {
        db.prepare('update seal_profiles set status = ?, updated_at = ? where auth_user_id = ?').run(
          input.status,
          timestamp,
          profile.authUserId,
        )
        this.recordAuditLog('', input.actor, 'platform_profile_status_updated', {
          targetAuthUserId: profile.authUserId,
          previousStatus: profile.status,
          nextStatus: input.status,
        })
        db.exec('commit')
      } catch (error) {
        db.exec('rollback')
        throw error
      }

      return this.permissionState(profile.authUserId)
    }

export function setPermissionOverrides(this: SealRuntimeRepository, db: DatabaseSync, authUserId: string, input: SetPermissionOverridesInput): SealPermissionState {
      if (input.isPlatformAdmin) {
        throw new HttpError(409, '平台管理员始终拥有 Seal 全部权限')
      }
      const profile = this.findProfileByAuthUserId(authUserId)
      const nextOverrides = normalizePermissionOverrides(input.overrides)
      const previousOverrides = this.listPermissionOverrides(profile.authUserId)
      const timestamp = nowIso()

      db.exec('begin')
      try {
        db.prepare('delete from seal_permission_overrides where auth_user_id = ?').run(profile.authUserId)
        const insert = db.prepare(
          `insert into seal_permission_overrides(auth_user_id, permission_key, effect, created_at, updated_at)
           values(?, ?, ?, ?, ?)`,
        )
        for (const override of nextOverrides) {
          insert.run(profile.authUserId, override.key, override.effect, timestamp, timestamp)
        }
        db.prepare('update seal_profiles set updated_at = ? where auth_user_id = ?').run(timestamp, profile.authUserId)
        db.exec('commit')
      } catch (error) {
        db.exec('rollback')
        throw error
      }

      this.recordAuditLog('', input.actor, 'platform_permission_overrides_updated', {
        targetAuthUserId: profile.authUserId,
        previousOverrides,
        nextOverrides,
      })

      return this.permissionState(profile.authUserId)
    }

export function createCase(this: SealRuntimeRepository, db: DatabaseSync, input: SealCaseInput, actor: SealActor): SealCaseRecord {
      const normalized = normalizeCaseInput(input)
      const timestamp = nowIso()
      const id = createId('seal-case')

      db.prepare(
        `insert into seal_cases(
           id, title, seal_reason, status, operator_auth_user_id, operator_username, operator_display_name,
           oa_external_ref, created_at, updated_at
         ) values(?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        normalized.title,
        normalized.sealReason,
        actor.authUserId,
        actor.username,
        actor.displayName.trim() || actor.username,
        normalized.oaExternalRef,
        timestamp,
        timestamp,
      )

      const record = this.requireCase(id)
      indexCase(db, record)
      this.recordAuditLog(id, actor, 'case_created', { title: record.title })

      return record
    }

export function updateCaseInfo(this: SealRuntimeRepository, db: DatabaseSync, caseId: string, input: SealCaseInput, actor: SealActor): SealCaseRecord {
      const record = this.requireCaseForActor(caseId, actor, 'edit')
      assertDraft(record)
      assertManualCase(record)
      const normalized = normalizeCaseInput(input)
      db.prepare(
        `update seal_cases
         set title = ?,
             seal_reason = ?,
             oa_external_ref = ?,
             updated_at = ?
         where id = ?`,
      ).run(normalized.title, normalized.sealReason, normalized.oaExternalRef, nowIso(), record.id)

      const updated = this.requireCase(record.id)
      indexCase(db, updated)
      this.recordAuditLog(record.id, actor, 'case_info_updated', { title: updated.title })

      return updated
    }

export function transferInboxCase(this: SealRuntimeRepository, db: DatabaseSync, caseId: string, targetAuthUserId: string, actor: SealActor): SealCaseRecord {
      const record = this.requireCase(caseId)
      const isAdmin = this.hasGlobalCaseReadAccess(actor)
      const canTransfer = record.operatorAuthUserId === actor.authUserId || isAdmin
      if (!canTransfer) {
        throw new HttpError(403, '只有待办当前负责人或 Seal 管理员可以转交')
      }
      if (record.source !== 'feishu' || record.status === 'archived' || record.status === 'closed') {
        throw new HttpError(409, '只有收件箱内未归档的飞书待办可以转交')
      }
      const timestamp = nowIso()
      db.exec('begin immediate')
      try {
        const current = this.requireCase(record.id)
        const canStillTransfer = current.operatorAuthUserId === actor.authUserId || isAdmin
        if (!canStillTransfer) {
          throw new HttpError(409, '待办负责人已变更，请刷新收件箱后重试')
        }
        if (current.source !== 'feishu' || current.status === 'archived' || current.status === 'closed') {
          throw new HttpError(409, '待办状态已变更，请刷新收件箱后重试')
        }
        if (current.feishuBatchId) {
          const batch = db.prepare('select archive_status from seal_feishu_approval_batches where id = ?').get(current.feishuBatchId) as { archive_status: string } | undefined
          if (batch?.archive_status === 'finalizing') throw new HttpError(409, '该飞书批次正在批量归档，暂不能转交')
        }
        const target = this.findProfileByAuthUserId(targetAuthUserId)
        if (target.status !== 'active') {
          throw new HttpError(409, '目标用户未开通或已停用 Seal')
        }
        if (target.authUserId === current.operatorAuthUserId && !current.feishuBatchId) {
          throw new HttpError(409, '待办已在该用户的收件箱内')
        }
        const batchCases = current.feishuBatchId
          ? db.prepare(
              `select * from seal_cases
               where feishu_batch_id = ?
               order by rowid asc`,
            ).all(current.feishuBatchId) as unknown as CaseRow[]
          : [current as unknown as CaseRow]
        const batchRecords = batchCases.map(mapCase)
        const activeRecords = batchRecords.filter((item) => item.status !== 'archived' && item.status !== 'closed')
        if (current.feishuBatchId && activeRecords.length !== batchRecords.length) {
          throw new HttpError(409, '该飞书批次包含已归档或已关闭附件，不能只转交剩余待办')
        }
        if (activeRecords.length === 0 || activeRecords.some((item) => item.source !== 'feishu' || item.status === 'archived' || item.status === 'closed')) {
          throw new HttpError(409, '待办状态已变更，请刷新收件箱后重试')
        }
        if (!isAdmin && activeRecords.some((item) => item.operatorAuthUserId !== actor.authUserId)) {
          throw new HttpError(409, '该批次待办已被拆分，请联系 Seal 管理员统一转交')
        }
        const update = db.prepare(
          `update seal_cases
           set operator_auth_user_id = ?,
               operator_username = ?,
               operator_display_name = ?,
               updated_at = ?
           where id = ?`,
        )
        for (const item of activeRecords) {
          update.run(target.authUserId, target.username, target.displayName, timestamp, item.id)
          const updatedItem = this.requireCase(item.id)
          indexCase(db, updatedItem)
          this.recordAuditLog(item.id, actor, 'case_transferred', {
            previousAuthUserId: item.operatorAuthUserId,
            targetAuthUserId: target.authUserId,
            batchId: current.feishuBatchId,
          })
        }
        const updated = this.requireCase(current.id)
        db.exec('commit')
        return updated
      } catch (error) {
        db.exec('rollback')
        throw error
      }
    }

export function closeInboxCase(this: SealRuntimeRepository, caseId: string, actor: SealActor, reason: string): { case: SealCaseRecord; cases: SealCaseRecord[] } {
      return this.removeInboxTask(caseId, actor, reason, false)
    }

export function dismissInboxCase(this: SealRuntimeRepository, caseId: string, actor: SealActor): { case: SealCaseRecord; cases: SealCaseRecord[] } {
      return this.removeInboxTask(caseId, actor, '已完成，移出收件箱', true)
    }

export function removeInboxTask(this: SealRuntimeRepository, db: DatabaseSync, caseId: string, actor: SealActor, reason: string, requireCompleted: boolean): { case: SealCaseRecord; cases: SealCaseRecord[] } {
      this.requirePermission(actor, 'case.delete_draft')
      this.requirePermission(actor, 'page.drafts')
      const record = this.requireCase(caseId)
      const isAdmin = this.hasGlobalCaseReadAccess(actor)
      if (record.operatorAuthUserId !== actor.authUserId && !isAdmin) {
        throw new HttpError(403, '只有待办当前负责人或 Seal 管理员可以关闭该用印任务')
      }
      if (typeof reason !== 'string' || !reason.trim()) throw new HttpError(400, '请填写关闭原因')
      db.exec('begin immediate')
      try {
        this.requirePermission(actor, 'case.delete_draft')
        this.requirePermission(actor, 'page.drafts')
        const current = this.requireCase(caseId)
        if (current.operatorAuthUserId !== actor.authUserId && !this.hasGlobalCaseReadAccess(actor)) {
          throw new HttpError(409, '待办负责人已变更，请刷新收件箱后重试')
        }
        if (current.source !== 'feishu' || current.status === 'archived' || current.status === 'closed') {
          throw new HttpError(409, '只有收件箱内未归档的飞书待办可以关闭')
        }
        const rows = current.feishuBatchId ? this.batchRows(current.feishuBatchId) : []
        if (current.feishuBatchId) {
          const caseCount = db.prepare('select count(*) as count from seal_cases where feishu_batch_id = ?').get(current.feishuBatchId) as { count: number }
          if (rows.length !== caseCount.count || !rows.some((row) => row.id === current.id)) throw new HttpError(409, '待办附件已变更，请刷新收件箱后重试')
        }
        if (rows.some((row) => row.archive_status === 'finalizing')) throw new HttpError(409, '该飞书批次正在批量归档，暂不能关闭')
        const records = current.feishuBatchId ? rows.map(mapCase) : [current]
        if (rows.some((row) => row.archive_status === 'archived' || row.completion_status === 'archived') || records.some((item) => item.status === 'archived' || item.status === 'closed' || item.source !== 'feishu')) {
          throw new HttpError(409, '该飞书批次包含已归档或已关闭附件，不能关闭剩余待办')
        }
        if (!this.hasGlobalCaseReadAccess(actor) && records.some((item) => item.operatorAuthUserId !== actor.authUserId)) {
          throw new HttpError(403, '该批次待办已被拆分，请联系 Seal 管理员统一关闭')
        }
        if (requireCompleted && (!current.feishuBatchId || records.some((item) => item.feishuCompletionStatus !== 'completed'))) {
          throw new HttpError(409, '请先完成全部附件后再移出收件箱')
        }
        const timestamp = nowIso()
        for (const item of records) {
          const summary = { ...item.summaryJson, closeReason: reason.trim(), closedAt: timestamp, closedBy: actor.authUserId }
          db.prepare(`update seal_cases set status = 'closed', summary_json = ?, updated_at = ? where id = ?`)
            .run(JSON.stringify(summary), timestamp, item.id)
          const updated = this.requireCase(item.id)
          indexCase(db, updated)
          this.recordAuditLog(item.id, actor, requireCompleted ? 'case_dismissed' : 'case_closed', {
            batchId: current.feishuBatchId, feishuInstanceCode: item.feishuInstanceCode, previousStatus: item.status, closeReason: reason.trim(),
          })
        }
        const cases = records.map((item) => this.requireCase(item.id))
        const updated = cases.find((item) => item.id === caseId)!
        db.exec('commit')
        return { case: updated, cases }
      } catch (error) {
        db.exec('rollback')
        throw error
      }
    }

export function deleteCase(this: SealRuntimeRepository, db: DatabaseSync, caseId: string, actor: SealActor): { deletedCaseId: string } {
      const record = this.requireCaseForActor(caseId, actor, 'delete')
      if (record.source === 'feishu') {
        throw new HttpError(409, '飞书待办不能彻底删除，请关闭任务或将已完成任务移出收件箱')
      }
      if (record.status === 'archived') {
        throw new HttpError(409, '正式归档记录不能删除')
      }

      const quarantined = this.quarantineStoredPaths([
        record.approvalProofPath,
        record.sourceFilePath,
        record.normalizedPdfPath,
        record.previewPdfPath,
        record.archivedPdfPath,
      ], record.id)
      let transactionStarted = false
      try {
        db.exec('begin immediate')
        transactionStarted = true
        db.prepare('delete from seal_cases_fts where case_id = ?').run(record.id)
        db.prepare('delete from seal_cases where id = ?').run(record.id)
        this.recordAuditLog(record.id, actor, 'case_deleted', {
          sourceFileName: record.sourceFileName,
          status: record.status,
          title: record.title,
        })
        db.exec('commit')
      } catch (error) {
        if (transactionStarted) db.exec('rollback')
        quarantined.restore()
        throw error
      }
      try {
        quarantined.purge()
      } catch {
        // The manifest remains on disk and startup cleanup will retry.
      }

      return { deletedCaseId: record.id }
    }

export function listCases(this: SealRuntimeRepository, db: DatabaseSync, input: { query?: string; status?: string } = {}, actor?: SealActor): SealCaseRecord[] {
      const status = input.status?.trim()
      const query = input.query?.trim()
      const unrestricted = !actor || this.hasGlobalCaseReadAccess(actor)
      const annotateReeditEligibility = (records: SealCaseRecord[]) => {
        if (!actor) return records
        const canReeditPermission = this.hasPermission(actor, 'case.layers.manage') && this.hasPermission(actor, 'case.finalize')
        const recentIds = canReeditPermission ? this.recentEditableArchivedCaseIds(actor) : new Set<string>()
        return records.map((record) => ({
          ...record,
          canReeditArchived: Boolean(
            canReeditPermission
            && record.status === 'archived'
            && record.operatorAuthUserId === actor.authUserId
            && record.normalizedPdfPath
            && record.archivedPdfPath
            && recentIds.has(record.id),
          ),
        }))
      }
      if (query) {
        const ftsQuery = `${query.replaceAll('"', '""')}*`
        if (unrestricted) {
          const rows = db
            .prepare(
              `select seal_cases.*, ${CASE_BATCH_METADATA_COLUMNS}, i.attachment_index, i.completion_status, i.completed_layers_revision
               from seal_cases_fts
               join seal_cases on seal_cases.id = seal_cases_fts.case_id
               left join seal_feishu_batch_items i on i.case_id = seal_cases.id and i.batch_id = seal_cases.feishu_batch_id
               ${CASE_BATCH_METADATA_JOIN_CASES}
               where seal_cases_fts match ?
                 and (? = '' or seal_cases.status = ?)
               order by seal_cases.updated_at desc`,
            )
            .all(ftsQuery, status ?? '', status ?? '') as unknown as CaseRow[]

          return annotateReeditEligibility(mapCases(rows))
        }

        const rows = db
          .prepare(
            `select seal_cases.*, ${CASE_BATCH_METADATA_COLUMNS}, i.attachment_index, i.completion_status, i.completed_layers_revision
             from seal_cases_fts
             join seal_cases on seal_cases.id = seal_cases_fts.case_id
             left join seal_feishu_batch_items i on i.case_id = seal_cases.id and i.batch_id = seal_cases.feishu_batch_id
             ${CASE_BATCH_METADATA_JOIN_CASES}
             where seal_cases_fts match ?
               and (? = '' or seal_cases.status = ?)
               and (
                 seal_cases.operator_auth_user_id = ?
                 or (seal_cases.status not in ('archived', 'closed') and exists (
                   select 1
                   from seal_case_grants
                   where seal_case_grants.case_id = seal_cases.id
                     and seal_case_grants.grantee_auth_user_id = ?
                     and (seal_case_grants.can_read = 1 or seal_case_grants.can_write = 1)
                 ))
               )
             order by seal_cases.updated_at desc`,
          )
          .all(ftsQuery, status ?? '', status ?? '', actor.authUserId, actor.authUserId) as unknown as CaseRow[]

        return annotateReeditEligibility(mapCases(rows))
      }

      if (unrestricted) {
        const rows = db
          .prepare(
            `select seal_cases.*, ${CASE_BATCH_METADATA_COLUMNS}, i.attachment_index, i.completion_status, i.completed_layers_revision
             from seal_cases
             left join seal_feishu_batch_items i on i.case_id = seal_cases.id and i.batch_id = seal_cases.feishu_batch_id
             ${CASE_BATCH_METADATA_JOIN_CASES}
             where (? = '' or status = ?)
             order by updated_at desc`,
          )
          .all(status ?? '', status ?? '') as unknown as CaseRow[]

        return annotateReeditEligibility(mapCases(rows))
      }

      const rows = db
        .prepare(
          `select seal_cases.*, ${CASE_BATCH_METADATA_COLUMNS}, i.attachment_index, i.completion_status, i.completed_layers_revision
           from seal_cases
           left join seal_feishu_batch_items i on i.case_id = seal_cases.id and i.batch_id = seal_cases.feishu_batch_id
           ${CASE_BATCH_METADATA_JOIN_CASES}
           where (? = '' or status = ?)
             and (
               operator_auth_user_id = ?
               or (status not in ('archived', 'closed') and exists (
                 select 1
                 from seal_case_grants
                 where seal_case_grants.case_id = seal_cases.id
                   and seal_case_grants.grantee_auth_user_id = ?
                   and (seal_case_grants.can_read = 1 or seal_case_grants.can_write = 1)
               ))
             )
           order by updated_at desc`,
        )
        .all(status ?? '', status ?? '', actor.authUserId, actor.authUserId) as unknown as CaseRow[]

      return annotateReeditEligibility(mapCases(rows))
    }
