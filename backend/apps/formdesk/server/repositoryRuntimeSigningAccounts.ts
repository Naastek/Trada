import { randomBytes,randomUUID } from 'node:crypto'
import type { CreateUserInput,MasterDataResourceName,MasterDataSet,ServiceCompanyRecord,ServiceCompanyStampInput,SigningDocumentSide,SigningPresetDefaultLayers,SigningPresetInput,SigningPresetKind,SigningPresetRecord,UpdateUserInput,UserRecord } from '../shared/types.js'
import { HttpError } from './httpError.js'
import { createId,hashPassword,hashToken,nowIso,usesLegacyWeakInitialPassword,verifyPassword } from './repository.js'

import type { FormDeskRuntimeRepository } from './repositoryRuntime.js'
import { mapUser,validateName,validateUserRole,validateUsername } from './repositoryRuntimeHelpers.js'
import { warehouseTable } from './automaticFolioStorage.js'

export class RepositoryRuntimeSigningAccounts {
normalizeSigningServiceCompanyId(this: FormDeskRuntimeRepository, value: string | undefined): string {
    const serviceCompanyId = value?.trim() ?? ''

    if (!serviceCompanyId) {
      return ''
    }

    const existing =
      this.db.prepare('select id from service_companies where id = ?').get(serviceCompanyId) ||
      this.db
        .prepare("select folio_record_id from folio_source_bindings where resource_type = 'serviceCompanies' and folio_record_id = ?")
        .get(serviceCompanyId)

    if (!existing) {
      throw new HttpError(400, '关联抬头不存在')
    }

    return serviceCompanyId
  }

assertServiceCompanyStampAvailable(this: FormDeskRuntimeRepository, serviceCompanyId: string, excludedPresetId = '') {
    if (!serviceCompanyId) {
      return
    }

    const existing = this.db.prepare(
      `select id
       from signing_presets
       where kind = 'stamp' and service_company_id = ? and id <> ?
       limit 1`,
    ).get(serviceCompanyId, excludedPresetId)

    if (existing) {
      throw new HttpError(409, '该主体已绑定用章，请在主体编辑中维护')
    }
  }

isAdminUserRecord(this: FormDeskRuntimeRepository, user?: UserRecord): boolean {
    if (!user) return true
    return this.getUserModulePermissions(user.id).effectivePermissionKeys.includes('formdesk.customers.scopeAll')
  }

normalizeSigningPresetUserId(this: FormDeskRuntimeRepository,
    kind: SigningPresetKind,
    value: string | undefined,
    user?: UserRecord,
  ): string {
    if (kind !== 'signature') {
      return ''
    }

    if (user) {
      return user.id
    }

    const userId = value?.trim() ?? ''

    if (!userId) {
      return ''
    }

    if (!this.getUserById(userId)) {
      throw new HttpError(400, '关联用户不存在')
    }

    return userId
  }

assertSigningPresetMutationAccess(this: FormDeskRuntimeRepository,
    existing: SigningPresetRecord | null,
    kind: SigningPresetKind,
    user?: UserRecord,
  ) {
    if (!user) {
      return
    }

    if (kind !== 'signature') {
      if (!this.getUserModulePermissions(user.id).effectivePermissionKeys.includes('formdesk.signingAssets.manageAll')) {
        throw new HttpError(403, '仅管理员可管理公共签章')
      }
      return
    }

    if (existing && existing.userId !== user.id) {
      throw new HttpError(403, '无权调整其他用户的签名')
    }
  }

normalizeServiceCompanyId(this: FormDeskRuntimeRepository, value: string | undefined): string {
    return this.normalizeSigningServiceCompanyId(value)
  }

normalizeGeometryNumber(this: FormDeskRuntimeRepository, value: unknown, fallback: number): number {
    const numericValue = typeof value === 'number' ? value : Number.parseFloat(String(value ?? ''))
    return Number.isFinite(numericValue) ? Math.round(numericValue) : fallback
  }

normalizeSigningPresetDefaultLayers(this: FormDeskRuntimeRepository, value: SigningPresetInput['defaultLayers']): string {
    if (!value) {
      return ''
    }

    const normalizeSide = (side: keyof SigningPresetDefaultLayers) => ({
      x: this.normalizeGeometryNumber(value[side]?.x, 0),
      y: this.normalizeGeometryNumber(value[side]?.y, 0),
      width: Math.max(1, this.normalizeGeometryNumber(value[side]?.width, 1)),
      height: Math.max(1, this.normalizeGeometryNumber(value[side]?.height, 1)),
      rotation: this.normalizeGeometryNumber(value[side]?.rotation, 0),
    })

    return JSON.stringify({
      pickup: normalizeSide('pickup'),
      delivery: normalizeSide('delivery'),
    })
  }

normalizeSigningDocumentSides(this: FormDeskRuntimeRepository, value: SigningPresetInput['documentSides']): SigningDocumentSide[] {
    if (value === undefined) {
      return ['pickup', 'delivery']
    }

    if (!Array.isArray(value) || value.some((side) => side !== 'pickup' && side !== 'delivery')) {
      throw new HttpError(400, '用章单据范围不正确')
    }

    return (['pickup', 'delivery'] as SigningDocumentSide[]).filter((side) => value.includes(side))
  }

upsertServiceCompanyStamp(this: FormDeskRuntimeRepository,
    serviceCompanyId: string,
    companyName: string,
    input: ServiceCompanyStampInput | undefined,
  ) {
    if (!input) {
      return
    }

    const name = validateName(input.name || `${companyName}业务章`, '用章名称不能为空')
    const imageData = validateName(input.imageData, '请上传主体用章图片')
    const documentSides = this.normalizeSigningDocumentSides(input.documentSides)
    const existing = this.db.prepare(
      `select id
       from signing_presets
       where kind = 'stamp' and service_company_id = ?
       order by is_default desc, name asc
       limit 1`,
    ).get(serviceCompanyId) as { id: string } | undefined
    const timestamp = nowIso()

    if (existing) {
      this.db.prepare(
        `update signing_presets
         set name = ?, image_data = ?, document_sides = ?, updated_at = ?
         where id = ?`,
      ).run(name, imageData, JSON.stringify(documentSides), timestamp, existing.id)
      return
    }

    this.db.prepare(
      `insert into signing_presets(
         id, kind, name, image_data, user_id, service_company_id,
         document_sides, default_layers, is_default, created_at, updated_at
       ) values(?, 'stamp', ?, ?, '', ?, ?, '', 0, ?, ?)`,
    ).run(
      createId('signing-preset'),
      name,
      imageData,
      serviceCompanyId,
      JSON.stringify(documentSides),
      timestamp,
      timestamp,
    )
  }

parseSigningDocumentSides(this: FormDeskRuntimeRepository, value: string): SigningDocumentSide[] {
    try {
      return this.normalizeSigningDocumentSides(JSON.parse(value) as SigningPresetInput['documentSides'])
    } catch {
      return ['pickup', 'delivery']
    }
  }

parseSigningPresetDefaultLayers(this: FormDeskRuntimeRepository, value: string): SigningPresetDefaultLayers | undefined {
    if (!value.trim()) {
      return undefined
    }

    try {
      const parsed = JSON.parse(value) as Partial<SigningPresetDefaultLayers>
      const serialized = this.normalizeSigningPresetDefaultLayers(parsed as SigningPresetInput['defaultLayers'])
      return serialized ? JSON.parse(serialized) as SigningPresetDefaultLayers : undefined
    } catch {
      return undefined
    }
  }

ensureDefaultSigningPreset(this: FormDeskRuntimeRepository, kind: SigningPresetKind, userId: string) {
    const current = this.db
      .prepare('select id from signing_presets where kind = ? and user_id = ? and is_default = 1 limit 1')
      .get(kind, userId) as { id: string } | undefined

    if (current) {
      return
    }

    const nextDefault = this.db
      .prepare('select id from signing_presets where kind = ? and user_id = ? order by name asc limit 1')
      .get(kind, userId) as { id: string } | undefined

    if (nextDefault) {
      this.db.prepare('update signing_presets set is_default = 1, updated_at = ? where id = ?').run(
        nowIso(),
        nextDefault.id,
      )
    }
  }

syncUserSignaturePreset(this: FormDeskRuntimeRepository, user: Pick<UserRecord, 'id' | 'username' | 'name' | 'signatureImage'>) {
    const imageData = user.signatureImage?.trim() ?? ''

    if (!imageData) {
      return
    }

    const existing = this.db
      .prepare(
        `select id
         from signing_presets
         where kind = 'signature' and user_id = ?
         order by is_default desc, name asc
         limit 1`,
      )
      .get(user.id) as { id: string } | undefined
    const timestamp = nowIso()

    if (existing) {
      this.db.prepare(
        `update signing_presets
         set image_data = ?,
             updated_at = ?
         where id = ?`,
      ).run(imageData, timestamp, existing.id)
      this.ensureDefaultSigningPreset('signature', user.id)
      return
    }

    this.db.prepare(
      `insert into signing_presets(
         id,
         kind,
         name,
         image_data,
         user_id,
         service_company_id,
         default_layers,
         is_default,
         created_at,
         updated_at
       ) values(?, 'signature', ?, ?, ?, '', '', 1, ?, ?)`,
    ).run(
      createId('signing-preset'),
      `${user.name || user.username}签名`,
      imageData,
      user.id,
      timestamp,
      timestamp,
    )
    this.ensureDefaultSigningPreset('signature', user.id)
  }

projectFolioRecord<K extends MasterDataResourceName>(this: FormDeskRuntimeRepository,
    resource: K,
    id: string,
    expected: Record<string, unknown>,
    fields: Record<string, unknown>,
    fieldRecords: Record<string, string>,
  ): MasterDataSet[K][number] {
    this.db.exec('begin immediate')
    try {
      const current = this.listRecords(resource).find((record) => record.id === id)
      if (!current) throw new HttpError(404, 'Folio 来源记录不存在')
      const values = current as unknown as Record<string, unknown>
      if (Object.keys(fields).some((field) => values[field] !== expected[field])) throw new HttpError(409, '来源资料已变化，请重新核对')
      let updated: MasterDataSet[K][number]
      if (resource === 'serviceCompanies') {
        const next = { ...current, ...fields } as ServiceCompanyRecord
        this.db.prepare('update service_companies set name = ?, short_name = ? where id = ?').run(
          validateName(next.name, '我方抬头不能为空'), next.shortName?.trim() ?? '', id,
        )
        updated = this.listRecords(resource).find((record) => record.id === id)!
      } else if (resource === 'warehouses' && warehouseTable(this.db, id) === 'folio_shared_warehouses') {
        const next = { ...values, ...fields }
        this.db.prepare('update folio_shared_warehouses set warehouse_name=?,destination_name=?,receiver_name=?,receiver_phone=?,receiver_address=? where id=?').run(
          String(next.warehouseName), String(Object.hasOwn(fields, 'warehouseName') ? next.warehouseName : next.destinationName), String(next.receiverName), String(next.receiverPhone), String(next.receiverAddress), id,
        )
        updated = this.listRecords(resource).find(record => record.id === id)!
        this.bumpDataVersion()
      } else {
        const updateFields = resource === 'warehouses' && Object.hasOwn(fields, 'warehouseName')
          ? { ...fields, destinationName: fields.warehouseName }
          : fields
        updated = this.updateRecord(resource, id, { ...current, ...updateFields } as never)
      }
      this.db.prepare(`insert into folio_projection_audit_logs
        (id, service_identity, source_collection, source_id, field_records_json, created_at)
        values (?, ?, ?, ?, ?, ?)`).run(
        randomUUID(), 'folio:service', resource, id, JSON.stringify(fieldRecords), new Date().toISOString(),
      )
      this.db.exec('commit')
      if (resource === 'serviceCompanies') this.bumpDataVersion()
      return updated
    } catch (error) {
      this.db.exec('rollback')
      throw error
    }
  }

close(this: FormDeskRuntimeRepository): void {
      this.db.close()
    }

checkHealth(this: FormDeskRuntimeRepository): void {
      this.db.prepare('select 1').get()
    }

getDataVersion(this: FormDeskRuntimeRepository): number {
      return this.dataVersion
    }

authenticateUser(this: FormDeskRuntimeRepository, username: string, password: string): UserRecord | null {
      const normalizedUsername = username.trim()

      if (normalizedUsername.toLowerCase() === 'admin') {
        return null
      }

      const row = this.db
        .prepare(
          `select
             id,
             username,
             role,
             name,
             phone,
             signature_image as signatureImage,
             password_hash as passwordHash,
             created_at as createdAt,
             updated_at as updatedAt
           from users
           where username = ? and role in ('admin', 'user')`,
        )
        .get(normalizedUsername) as
        | {
            id: string
            username: string
            role: string
            name: string
            phone: string
            signatureImage: string
            passwordHash: string
            createdAt: string
            updatedAt: string
          }
        | undefined

      if (!row || !verifyPassword(password, row.passwordHash)) {
        return null
      }

      return mapUser(row, this.listCustomerIdsForUser(row.id), this.listFavoriteProductIdsForUser(row.id))
    }

createSession(this: FormDeskRuntimeRepository, userId: string): string {
      const user = this.getUserById(userId)

      if (!user) {
        throw new HttpError(404, '账号不存在')
      }

      const token = randomBytes(32).toString('base64url')
      const createdAt = nowIso()
      const expiresAt = new Date(Date.now() + 1000 * 60 * 60 * 24 * 30).toISOString()

      this.db.prepare(
        `update user_sessions
         set revoked_at = ?
         where user_id = ?
           and revoked_at is null
           and expires_at > ?`,
      ).run(createdAt, userId, createdAt)

      this.db.prepare(
        `insert into user_sessions(id, user_id, session_token_hash, created_at, expires_at)
         values(?, ?, ?, ?, ?)`,
      ).run(createId('session'), userId, hashToken(token), createdAt, expiresAt)

      return token
    }

revokeSession(this: FormDeskRuntimeRepository, token: string): void {
      this.db.prepare('update user_sessions set revoked_at = ? where session_token_hash = ?').run(
        nowIso(),
        hashToken(token),
      )
    }

getUserBySessionToken(this: FormDeskRuntimeRepository, token: string): UserRecord | null {
      if (!token) {
        return null
      }

      const row = this.db
        .prepare(
          `select
             users.id,
             users.username,
             users.role,
             users.name,
             users.phone,
             users.signature_image as signatureImage,
             users.created_at as createdAt,
             users.updated_at as updatedAt
           from user_sessions
           join users on users.id = user_sessions.user_id
           where user_sessions.session_token_hash = ?
             and user_sessions.revoked_at is null
             and user_sessions.expires_at > ?
             and users.role in ('admin', 'user')`,
        )
        .get(hashToken(token), nowIso()) as
        | {
            id: string
            username: string
            role: string
            name: string
            phone: string
            signatureImage: string
            createdAt: string
            updatedAt: string
          }
        | undefined

      return row ? mapUser(row, this.listCustomerIdsForUser(row.id), this.listFavoriteProductIdsForUser(row.id)) : null
    }

listUsers(this: FormDeskRuntimeRepository): UserRecord[] {
      return (
        this.db
          .prepare(
            `select
               id,
               username,
               role,
               name,
               phone,
               signature_image as signatureImage,
               created_at as createdAt,
               updated_at as updatedAt
             from users
             where role in ('admin', 'user')
             order by username asc`,
          )
          .all() as Array<{
          id: string
          username: string
          role: string
          name: string
          phone: string
          signatureImage: string
          createdAt: string
          updatedAt: string
        }>
      ).map((row) => mapUser(row, this.listCustomerIdsForUser(row.id), this.listFavoriteProductIdsForUser(row.id)))
    }

createUser(this: FormDeskRuntimeRepository, input: CreateUserInput): UserRecord {
      const username = validateUsername(input.username)
      const role = validateUserRole(input.role)
      const name = validateName(input.name, '姓名不能为空')
      const id = createId('user')
      const createdAt = nowIso()
      const initialPasswordHash = hashPassword(this.initialPasswordForUsername(username))

      try {
        this.db.prepare(
          `insert into users(
             id,
             username,
             role,
             name,
             phone,
             signature_image,
             password_hash,
             initial_password_hash,
             created_at,
             updated_at
           ) values(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          id,
          username,
          role,
          name,
          input.phone?.trim() ?? '',
          input.signatureImage?.trim() ?? '',
          initialPasswordHash,
          initialPasswordHash,
          createdAt,
          createdAt,
        )
      } catch (error) {
        if (error instanceof Error && error.message.includes('UNIQUE')) {
          throw new HttpError(409, '用户名已存在')
        }
        throw error
      }

      const user = this.getUserById(id)

      if (!user) {
        throw new HttpError(500, '账号创建失败')
      }

      this.replaceUserCustomerPermissions(user.id, input.customerIds)

      const savedUser = this.getUserById(id) ?? user
      this.syncUserSignaturePreset(savedUser)
      this.bumpDataVersion()

      return savedUser
    }

updateUser(this: FormDeskRuntimeRepository, id: string, input: UpdateUserInput): UserRecord {
      const username = validateUsername(input.username)
      const role = validateUserRole(input.role)
      const name = validateName(input.name, '姓名不能为空')

      const existing = this.getUserById(id)

      if (!existing) {
        throw new HttpError(404, '账号不存在')
      }

      const passwordState = this.getUserPasswordState(id)
      const nextInitialPasswordHash = hashPassword(this.initialPasswordForUsername(username))
      const currentPasswordUsesInitialPassword = passwordState
        ? Boolean(
            (passwordState.initialPasswordHash && passwordState.passwordHash === passwordState.initialPasswordHash) ||
            usesLegacyWeakInitialPassword(passwordState.passwordHash, [existing.username]),
          )
        : false
      const signatureImage =
        input.signatureImage === undefined ? existing.signatureImage ?? '' : input.signatureImage.trim()
      const updatedAt = nowIso()

      try {
        if (currentPasswordUsesInitialPassword) {
          this.db.prepare(
            `update users
             set username = ?,
                 role = ?,
                 name = ?,
                 phone = ?,
                 signature_image = ?,
                 password_hash = ?,
                 initial_password_hash = ?,
                 updated_at = ?
             where id = ?`,
          ).run(
            username,
            role,
            name,
            input.phone?.trim() ?? '',
            signatureImage,
            nextInitialPasswordHash,
            nextInitialPasswordHash,
            updatedAt,
            id,
          )
        } else {
          this.db.prepare(
            `update users
             set username = ?,
                 role = ?,
                 name = ?,
                 phone = ?,
                 signature_image = ?,
                 initial_password_hash = ?,
                 updated_at = ?
             where id = ?`,
          ).run(
            username,
            role,
            name,
            input.phone?.trim() ?? '',
            signatureImage,
            nextInitialPasswordHash,
            updatedAt,
            id,
          )
        }
      } catch (error) {
        if (error instanceof Error && error.message.includes('UNIQUE')) {
          throw new HttpError(409, '用户名已存在')
        }
        throw error
      }

      this.replaceUserCustomerPermissions(id, input.customerIds)

      const user = this.getUserById(id)

      if (!user) {
        throw new HttpError(404, '账号不存在')
      }

      this.syncUserSignaturePreset(user)
      this.bumpDataVersion()

      return user
    }
}
