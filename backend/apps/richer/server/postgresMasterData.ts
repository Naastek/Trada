import { randomUUID } from 'node:crypto'
import { type QueryResultRow } from 'pg'
import type { BusinessPortfolioInput,CreatePartyInput,CreateProductInput,CustomerGroupBusinessSettingsInput,CustomerGroupInput,CustomerTitleInput,OwnEntityBusinessSettingsInput,OwnEntityInput,PartyBusinessSettingsInput,ProductBusinessSettingsInput,UpdateBusinessPortfolioInput,UpdatePartyInput,UpdateProductInput } from './businessRepository.js'
import type { BusinessPortfolio,CustomerGroup,CustomerTitle,OwnEntity,Party,Product,RicherActor } from './domain.js'
import { HttpError } from './httpError.js'
import type { PostgresRicherBusinessRepository } from './postgresBusinessRepository.js'
import { nowIso } from './postgresDealRows.js'
import { audit,MasterDataRow,ownEntityFrom,partyFrom,partyQuery,PartyRow,productFrom,requireActiveCategory,required,visibleOwnerAuthUserIds,withTransaction } from './postgresRepositoryHelpers.js'
import { nextProductCode } from './productCode.js'

export async function repo_listParties(this: PostgresRicherBusinessRepository) {
    const [partyRows, roleRows, contactRows] = await Promise.all([
      this.pool.query<QueryResultRow & {
        id: string
        name: string
        tax_id: string | null
        customer_group_id: string | null
        customer_group_name: string | null
        status: 'active' | 'inactive'
        created_at: Date
        updated_at: Date
      }>(
        'select p.*, cg.name as customer_group_name from parties p left join customer_groups cg on cg.id = p.customer_group_id order by p.name',
      ),
      this.pool.query<{ party_id: string; role: string }>('select party_id, role from party_roles order by role'),
      this.pool.query<{ party_id: string; name: string; phone: string }>('select party_id, name, phone from party_contacts order by is_primary desc, created_at asc'),
    ])
    const rolesByPartyId = new Map<string, string[]>()
    for (const row of roleRows.rows) {
      const list = rolesByPartyId.get(row.party_id)
      if (list) list.push(row.role)
      else rolesByPartyId.set(row.party_id, [row.role])
    }
    const contactByPartyId = new Map<string, { name: string; phone: string }>()
    for (const row of contactRows.rows) {
      if (!contactByPartyId.has(row.party_id)) contactByPartyId.set(row.party_id, { name: row.name, phone: row.phone })
    }
    const localParties = partyRows.rows.map((row) => partyFrom({
      ...row,
      roles: rolesByPartyId.get(row.id) ?? [],
      contact_name: contactByPartyId.get(row.id)?.name ?? null,
      contact_phone: contactByPartyId.get(row.id)?.phone ?? null,
    }))
    const hasFolioRecords = await this.pool.query('select 1 from folio.records limit 0').then(() => true, () => false)
    if (!hasFolioRecords) return localParties

    const folioRows = (await this.pool.query<{
      id: string
      code: string | null
      fields: Record<string, unknown> | null
      availability: string | null
      created_at: Date
      updated_at: Date
    }>("select id, code, fields, availability, created_at, updated_at from folio.records where kind = 'entities'")).rows
    if (!folioRows.length) return localParties

    const hasBindingsTable = await this.pool.query('select 1 from folio_source_bindings limit 0').then(() => true, () => false)
    const boundPartyFolioIds = new Set<string>()
    const groupBindingByFolioId = new Map<string, string>()
    if (hasBindingsTable) {
      const bindings = (await this.pool.query<{ source_table: string; source_id: string; folio_record_id: string }>(
        "select source_table, source_id, folio_record_id from folio_source_bindings where source_table in ('parties', 'customer_groups')",
      )).rows
      for (const row of bindings) {
        if (row.source_table === 'parties') boundPartyFolioIds.add(row.folio_record_id)
        else if (row.source_table === 'customer_groups' && !groupBindingByFolioId.has(row.folio_record_id)) {
          groupBindingByFolioId.set(row.folio_record_id, row.source_id)
        }
      }
    }

    const customerGroups = (await this.pool.query<{ id: string; name: string }>('select id, name from customer_groups')).rows
    const groupNameById = new Map(customerGroups.map((group) => [group.id, group.name]))
    const localById = new Set(localParties.map((party) => party.id))
    const localByName = new Set(localParties.map((party) => party.name.trim()))
    const roleMap: Record<string, Party['roles'][number]> = { 客户: 'customer', 供应商: 'supplier', 物流商: 'carrier' }

    const merged: Party[] = [...localParties]
    for (const row of folioRows) {
      const fields = (row.fields ?? {}) as Record<string, unknown>
      const purposes = Array.isArray(fields['主体用途']) ? fields['主体用途'].map(String) : []
      const isCounterparty = purposes.length === 0 || purposes.includes('往来主体')
      if (!isCounterparty) continue

      const name = (typeof fields['全名'] === 'string' && fields['全名'].trim())
        || (typeof fields['简称'] === 'string' && fields['简称'].trim())
        || row.code?.trim()
        || row.id
      if (boundPartyFolioIds.has(row.id) || localById.has(row.id) || localByName.has(name.trim())) continue

      const status: Party['status'] = fields['资料状态'] === '归档' || row.availability === 'archived' ? 'inactive' : 'active'
      const taxId = typeof fields['税号'] === 'string' && fields['税号'].trim() ? fields['税号'].trim() : null
      const rawRoles = Array.isArray(fields['往来角色']) ? fields['往来角色'].map(String) : []
      const roles = [...new Set(rawRoles.map((item) => roleMap[item]).filter((item): item is Party['roles'][number] => Boolean(item)))]
      const folioGroupIds = Array.isArray(fields['所属集团']) ? fields['所属集团'].map(String).filter(Boolean) : []
      const firstFolioGroupId = folioGroupIds[0]
      const customerGroupId = firstFolioGroupId
        ? (groupBindingByFolioId.get(firstFolioGroupId) ?? (groupNameById.has(firstFolioGroupId) ? firstFolioGroupId : null))
        : null
      const customerGroupName = customerGroupId ? (groupNameById.get(customerGroupId) ?? null) : null

      merged.push({
        id: row.id,
        name,
        taxId,
        customerGroupId,
        customerGroupName,
        roles,
        contactName: null,
        contactPhone: null,
        status,
        createdAt: nowIso(row.created_at),
        updatedAt: nowIso(row.updated_at),
      })
      localById.add(row.id)
      localByName.add(name.trim())
    }
    return merged.sort((left, right) => left.name.localeCompare(right.name))
  }

export async function repo_listCustomerGroups(this: PostgresRicherBusinessRepository) {
    const rows = (await this.pool.query<{ id: string; name: string; status: CustomerGroup['status']; created_at: Date; updated_at: Date }>('select * from customer_groups order by name')).rows
    return rows.map((row): CustomerGroup => ({ id: row.id, name: row.name, status: row.status, createdAt: nowIso(row.created_at), updatedAt: nowIso(row.updated_at) }))
  }

export async function repo_createCustomerGroup(this: PostgresRicherBusinessRepository, input: CustomerGroupInput, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      const id = randomUUID()
      try { await client.query('insert into customer_groups(id,name) values($1,$2)', [id, required(input.name, '客户集团名称')]) }
      catch (error) { if ((error as { code?: string }).code === '23505') throw new HttpError(409, '客户集团名称已存在'); throw error }
      await audit(client, actor, 'customer_group.created', 'customer_group', id)
      const row = (await client.query<{ id: string; name: string; status: CustomerGroup['status']; created_at: Date; updated_at: Date }>('select * from customer_groups where id=$1', [id])).rows[0]!
      return { id: row.id, name: row.name, status: row.status, createdAt: nowIso(row.created_at), updatedAt: nowIso(row.updated_at) }
    })
  }

export async function repo_updateCustomerGroup(this: PostgresRicherBusinessRepository, id: string, input: CustomerGroupInput & { status: CustomerGroup['status'] }, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      if (!(await client.query('select 1 from customer_groups where id=$1 for update', [id])).rowCount) throw new HttpError(404, '客户集团不存在')
      if (!['active', 'inactive'].includes(input.status)) throw new HttpError(400, '客户集团状态无效')
      if (input.status === 'inactive' && (await client.query("select 1 from parties where customer_group_id=$1 and status='active' union all select 1 from business_portfolios where customer_group_id=$1 and status='active' union all select 1 from trade_deals where customer_group_id=$1 and status='active' limit 1", [id])).rowCount) throw new HttpError(409, '客户集团仍有关联的启用往来单位、启用业务组或进行中业务，不能停用')
      try { await client.query('update customer_groups set name=$2,status=$3,updated_at=now() where id=$1', [id, required(input.name, '客户集团名称'), input.status]) }
      catch (error) { if ((error as { code?: string }).code === '23505') throw new HttpError(409, '客户集团名称已存在'); throw error }
      await audit(client, actor, 'customer_group.updated', 'customer_group', id)
      const row = (await client.query<{ id: string; name: string; status: CustomerGroup['status']; created_at: Date; updated_at: Date }>('select * from customer_groups where id=$1', [id])).rows[0]!
      return { id: row.id, name: row.name, status: row.status, createdAt: nowIso(row.created_at), updatedAt: nowIso(row.updated_at) }
    })
  }

export async function repo_updateCustomerGroupBusinessSettings(this: PostgresRicherBusinessRepository, id: string, input: CustomerGroupBusinessSettingsInput, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      const current = (await client.query<{ status: CustomerGroup['status'] }>('select status from customer_groups where id=$1 for update', [id])).rows[0]
      if (!current) throw new HttpError(404, '客户集团不存在')
      const status = input.status ?? current.status
      if (!['active', 'inactive'].includes(status)) throw new HttpError(400, '客户集团状态无效')
      if (status === 'inactive' && (await client.query("select 1 from parties where customer_group_id=$1 and status='active' union all select 1 from business_portfolios where customer_group_id=$1 and status='active' union all select 1 from trade_deals where customer_group_id=$1 and status='active' limit 1", [id])).rowCount) throw new HttpError(409, '客户集团仍有关联的启用往来单位、启用业务组或进行中业务，不能停用')
      await client.query('update customer_groups set status=$2,updated_at=now() where id=$1', [id, status])
      await audit(client, actor, 'customer_group.updated', 'customer_group', id)
      const row = (await client.query<{ id: string; name: string; status: CustomerGroup['status']; created_at: Date; updated_at: Date }>('select * from customer_groups where id=$1', [id])).rows[0]!
      return { id: row.id, name: row.name, status: row.status, createdAt: nowIso(row.created_at), updatedAt: nowIso(row.updated_at) }
    })
  }

export async function repo_deleteCustomerGroup(this: PostgresRicherBusinessRepository, id: string, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      if (!(await client.query('select 1 from customer_groups where id=$1 for update', [id])).rowCount) throw new HttpError(404, '客户集团不存在')
      if ((await client.query('select 1 from parties where customer_group_id=$1 union all select 1 from business_portfolios where customer_group_id=$1 union all select 1 from trade_deals where customer_group_id=$1 limit 1', [id])).rowCount) throw new HttpError(409, '客户集团已有往来单位、业务组或业务引用，不能删除')
      await client.query('delete from customer_groups where id=$1', [id])
      await audit(client, actor, 'customer_group.deleted', 'customer_group', id)
    })
  }

export async function repo_listBusinessPortfolios(this: PostgresRicherBusinessRepository, actor: RicherActor) {
    const scope = actor.role === 'sales' ? ' and td.owner_auth_user_id=any($1::text[])' : ''
    const visibility = actor.role === 'sales' ? `where exists(select 1 from trade_deals visible_td where visible_td.business_portfolio_id=bp.id and visible_td.owner_auth_user_id=any($1::text[]))
       or (bp.created_by_auth_user_id=any($1::text[]) and not exists(select 1 from trade_deals any_td where any_td.business_portfolio_id=bp.id))` : ''
    const params = actor.role === 'sales' ? [visibleOwnerAuthUserIds(actor)] : []
    const rows = (await this.pool.query<QueryResultRow & {
      id: string; customer_group_id: string; customer_group_name: string; name: string; status: BusinessPortfolio['status']; created_by_auth_user_id: string; deal_count: number; active_deal_count: number; created_at: Date; updated_at: Date
    }>(`select bp.*,cg.name customer_group_name,count(td.id)::int deal_count,count(td.id) filter(where td.status='active')::int active_deal_count
       from business_portfolios bp join customer_groups cg on cg.id=bp.customer_group_id
       left join trade_deals td on td.business_portfolio_id=bp.id${scope}
       ${visibility}
       group by bp.id,cg.name order by bp.name,bp.id`, params)).rows
    return rows.map((row): BusinessPortfolio => ({ id: row.id, customerGroupId: row.customer_group_id, customerGroupName: row.customer_group_name, name: row.name, status: row.status, createdByAuthUserId: row.created_by_auth_user_id, dealCount: row.deal_count, activeDealCount: row.active_deal_count, createdAt: nowIso(row.created_at), updatedAt: nowIso(row.updated_at) }))
  }

export async function repo_createBusinessPortfolio(this: PostgresRicherBusinessRepository, input: BusinessPortfolioInput, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      const customerGroupId = required(input.customerGroupId, '客户集团', 120)
      const customerGroup = (await client.query<{ name: string }>("select name from customer_groups where id=$1 and status='active' for update", [customerGroupId])).rows[0]
      if (!customerGroup) throw new HttpError(400, '请选择启用的客户集团')
      await this.assertFolioSourceAvailable(client, 'customer_groups', customerGroupId)
      const id = randomUUID()
      try { await client.query('insert into business_portfolios(id,customer_group_id,name,created_by_auth_user_id) values($1,$2,$3,$4)', [id, customerGroupId, required(input.name, '业务组名称'), actor.authUserId]) }
      catch (error) { if ((error as { code?: string }).code === '23505') throw new HttpError(409, '该客户集团下业务组名称已存在'); throw error }
      await audit(client, actor, 'business_portfolio.created', 'business_portfolio', id)
      const row = (await client.query<{ name: string; status: BusinessPortfolio['status']; created_at: Date; updated_at: Date }>('select name,status,created_at,updated_at from business_portfolios where id=$1', [id])).rows[0]!
      return { id, customerGroupId, customerGroupName: customerGroup.name, name: row.name, status: row.status, createdByAuthUserId: actor.authUserId, dealCount: 0, activeDealCount: 0, createdAt: nowIso(row.created_at), updatedAt: nowIso(row.updated_at) }
    })
  }

export async function repo_updateBusinessPortfolio(this: PostgresRicherBusinessRepository, id: string, input: UpdateBusinessPortfolioInput, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      const current = (await client.query<{ customer_group_id: string; customer_group_name: string; customer_group_status: CustomerGroup['status']; created_by_auth_user_id: string; created_at: Date }>('select bp.customer_group_id,cg.name customer_group_name,cg.status customer_group_status,bp.created_by_auth_user_id,bp.created_at from business_portfolios bp join customer_groups cg on cg.id=bp.customer_group_id where bp.id=$1 for update of cg,bp', [id])).rows[0]
      if (!current) throw new HttpError(404, '业务组不存在')
      if (!['active', 'archived'].includes(input.status)) throw new HttpError(400, '业务组状态无效')
      if (input.status === 'active' && current.customer_group_status !== 'active') throw new HttpError(409, '停用客户集团下的业务组不能启用')
      if (input.status === 'active') await this.assertFolioSourceAvailable(client, 'customer_groups', current.customer_group_id)
      try { await client.query('update business_portfolios set name=$2,status=$3,updated_at=now() where id=$1', [id, required(input.name, '业务组名称'), input.status]) }
      catch (error) { if ((error as { code?: string }).code === '23505') throw new HttpError(409, '该客户集团下业务组名称已存在'); throw error }
      await audit(client, actor, 'business_portfolio.updated', 'business_portfolio', id)
      const row = (await client.query<{ name: string; status: BusinessPortfolio['status']; updated_at: Date; deal_count: number; active_deal_count: number }>(`select bp.name,bp.status,bp.updated_at,count(td.id)::int deal_count,count(td.id) filter(where td.status='active')::int active_deal_count from business_portfolios bp left join trade_deals td on td.business_portfolio_id=bp.id where bp.id=$1 group by bp.id`, [id])).rows[0]!
      return { id, customerGroupId: current.customer_group_id, customerGroupName: current.customer_group_name, name: row.name, status: row.status, createdByAuthUserId: current.created_by_auth_user_id, dealCount: row.deal_count, activeDealCount: row.active_deal_count, createdAt: nowIso(current.created_at), updatedAt: nowIso(row.updated_at) }
    })
  }

export async function repo_deleteBusinessPortfolio(this: PostgresRicherBusinessRepository, id: string, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      if (!(await client.query('select 1 from business_portfolios where id=$1 for update', [id])).rowCount) throw new HttpError(404, '业务组不存在')
      if ((await client.query('select 1 from trade_deals where business_portfolio_id=$1 limit 1', [id])).rowCount) throw new HttpError(409, '业务组已有业务引用，不能删除')
      await client.query('delete from business_portfolios where id=$1', [id])
      await audit(client, actor, 'business_portfolio.deleted', 'business_portfolio', id)
    })
  }

export async function repo_createParty(this: PostgresRicherBusinessRepository, input: CreatePartyInput, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      if (!Array.isArray(input.roles)) throw new HttpError(400, 'roles 必须是数组')
      const roles = [...new Set(input.roles)]
      if (!roles.length || roles.some(role => !['customer', 'supplier', 'carrier'].includes(role))) throw new HttpError(400, '至少选择一个有效往来单位角色')
      const id = randomUUID()
      const name = required(input.name, '往来单位名称')
      let customerGroupId = input.customerGroupId?.trim() || null
      if (roles.includes('customer')) {
        if (!customerGroupId) {
          const existing = (await client.query<{ id: string; status: CustomerGroup['status'] }>('select id,status from customer_groups where name=$1 for update', [name])).rows[0]
          customerGroupId = existing?.id ?? randomUUID()
          if (!existing) await client.query('insert into customer_groups(id,name) values($1,$2)', [customerGroupId, name])
        }
        if (!(await client.query("select 1 from customer_groups where id=$1 and status='active' for update", [customerGroupId])).rowCount) throw new HttpError(400, '客户往来单位必须归属启用的客户集团')
      } else if (customerGroupId) throw new HttpError(400, '只有客户往来单位可以归属客户集团')
      try {
        await client.query('insert into parties(id,name,tax_id,customer_group_id) values($1,$2,$3,$4)', [id, name, input.taxId?.trim() || null, customerGroupId])
      } catch (error) {
        if ((error as { code?: string }).code === '23505') throw new HttpError(409, '往来单位名称或税号已存在')
        throw error
      }
      for (const role of roles) await client.query('insert into party_roles(id,party_id,role) values($1,$2,$3)', [randomUUID(), id, role])
      if (input.contactName?.trim() || input.contactPhone?.trim()) await client.query('insert into party_contacts(id,party_id,name,phone) values($1,$2,$3,$4)', [randomUUID(), id, input.contactName?.trim() || '', input.contactPhone?.trim() || ''])
      await audit(client, actor, 'party.created', 'party', id)
      return partyFrom((await client.query<PartyRow>(`${partyQuery} where p.id=$1`, [id])).rows[0]!)
    })
  }

export async function repo_updateParty(this: PostgresRicherBusinessRepository, id: string, input: UpdatePartyInput, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      const current = (await client.query<PartyRow>(`${partyQuery} where p.id=$1 for update of p`, [id])).rows[0]
      if (!current) throw new HttpError(404, '往来单位不存在')
      const roles = [...new Set(input.roles)]
      if (!roles.length || roles.some(role => !['customer', 'supplier', 'carrier'].includes(role))) throw new HttpError(400, '至少选择一个有效往来单位角色')
      if (!['active', 'inactive'].includes(input.status)) throw new HttpError(400, '往来单位状态无效')
      const customerGroupId = input.customerGroupId?.trim() || null
      if (roles.includes('customer')) {
        if (!customerGroupId || !(await client.query("select 1 from customer_groups where id=$1 and status='active' for update", [customerGroupId])).rowCount) throw new HttpError(400, '客户往来单位必须归属启用的客户集团')
        if (customerGroupId !== current.customer_group_id) await this.assertFolioSourceAvailable(client, 'customer_groups', customerGroupId)
      } else if (customerGroupId) throw new HttpError(400, '只有客户往来单位可以归属客户集团')
      if (current.customer_group_id && current.customer_group_id !== customerGroupId && (await client.query("select 1 from legal_contracts where party_id=$1 and direction='sale' limit 1", [id])).rowCount) throw new HttpError(409, '该往来单位已有销售合同，不能更换客户集团')
      const referenced = (await client.query<{ role: Party['roles'][number] }>(`select distinct case when dlt.direction='purchase' then 'supplier' else 'customer' end role from deal_leg_terms dlt where dlt.party_id=$1 union select 'customer' role from trade_deals where customer_party_id=$1 union select 'customer' role from customer_titles where customer_party_id=$1 union select 'carrier' role from freight_orders where carrier_party_id=$1`, [id])).rows.map(row => row.role)
      if (referenced.some(role => !roles.includes(role))) throw new HttpError(409, '已被业务引用的单位角色不能移除')
      if (input.status === 'inactive') {
        const active = await client.query(`select 1 from trade_deals td where td.customer_party_id=$1 and td.status='active' union all select 1 from trade_deals td join deal_terms_versions dtv on dtv.deal_id=td.id join deal_leg_terms dlt on dlt.terms_version_id=dtv.id where dlt.party_id=$1 and td.status='active' union all select 1 from legal_contracts where party_id=$1 and status='effective' limit 1`, [id])
        if (active.rowCount) throw new HttpError(409, '存在进行中业务或生效合同，不能停用该单位')
      }
      try {
        await client.query('update parties set name=$2,tax_id=$3,customer_group_id=$4,status=$5,updated_at=now() where id=$1', [id, required(input.name, '往来单位名称'), input.taxId?.trim() || null, customerGroupId, input.status])
      } catch (error) {
        if ((error as { code?: string }).code === '23505') throw new HttpError(409, '往来单位名称或税号已存在')
        throw error
      }
      await client.query('delete from party_roles where party_id=$1 and not(role=any($2::text[]))', [id, roles])
      for (const role of roles) await client.query('insert into party_roles(id,party_id,role) values($1,$2,$3) on conflict(party_id,role) do nothing', [randomUUID(), id, role])
      const contact = await client.query<{ id: string }>('select id from party_contacts where party_id=$1 order by is_primary desc,created_at limit 1 for update', [id])
      if (contact.rows[0]) await client.query('update party_contacts set name=$2,phone=$3 where id=$1', [contact.rows[0].id, input.contactName?.trim() || '', input.contactPhone?.trim() || ''])
      else if (input.contactName?.trim() || input.contactPhone?.trim()) await client.query('insert into party_contacts(id,party_id,name,phone,is_primary) values($1,$2,$3,$4,1)', [randomUUID(), id, input.contactName?.trim() || '', input.contactPhone?.trim() || ''])
      await audit(client, actor, 'party.updated', 'party', id)
      return partyFrom((await client.query<PartyRow>(`${partyQuery} where p.id=$1`, [id])).rows[0]!)
    })
  }

export async function repo_updatePartyBusinessSettings(this: PostgresRicherBusinessRepository, id: string, input: PartyBusinessSettingsInput, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      const current = (await client.query<PartyRow>(`${partyQuery} where p.id=$1 for update of p`, [id])).rows[0]
      if (!current) throw new HttpError(404, '往来单位不存在')
      const roles = [...new Set(input.roles ?? current.roles)]
      if (!roles.length || roles.some(role => !['customer', 'supplier', 'carrier'].includes(role))) throw new HttpError(400, '至少选择一个有效往来单位角色')
      const customerGroupId = input.customerGroupId === undefined ? current.customer_group_id : input.customerGroupId
      if (roles.includes('customer')) {
        if (!customerGroupId || !(await client.query("select 1 from customer_groups where id=$1 and status='active' for update", [customerGroupId])).rowCount) throw new HttpError(400, '客户往来单位必须归属启用的客户集团')
        if (customerGroupId !== current.customer_group_id) await this.assertFolioSourceAvailable(client, 'customer_groups', customerGroupId)
      } else if (customerGroupId) throw new HttpError(400, '只有客户往来单位可以归属客户集团')
      if (current.customer_group_id && current.customer_group_id !== customerGroupId && (await client.query("select 1 from legal_contracts where party_id=$1 and direction='sale' limit 1", [id])).rowCount) throw new HttpError(409, '该往来单位已有销售合同，不能更换客户集团')
      const referenced = (await client.query<{ role: Party['roles'][number] }>(`select distinct case when dlt.direction='purchase' then 'supplier' else 'customer' end role from deal_leg_terms dlt where dlt.party_id=$1 union select 'customer' role from trade_deals where customer_party_id=$1 union select 'customer' role from customer_titles where customer_party_id=$1 union select 'carrier' role from freight_orders where carrier_party_id=$1`, [id])).rows.map(row => row.role)
      if (referenced.some(role => !roles.includes(role))) throw new HttpError(409, '已被业务引用的单位角色不能移除')
      const status = input.status ?? current.status
      if (!['active', 'inactive'].includes(status)) throw new HttpError(400, '往来单位状态无效')
      if (status === 'inactive') {
        const active = await client.query(`select 1 from trade_deals td where td.customer_party_id=$1 and td.status='active' union all select 1 from trade_deals td join deal_terms_versions dtv on dtv.deal_id=td.id join deal_leg_terms dlt on dlt.terms_version_id=dtv.id where dlt.party_id=$1 and td.status='active' union all select 1 from legal_contracts where party_id=$1 and status='effective' limit 1`, [id])
        if (active.rowCount) throw new HttpError(409, '存在进行中业务或生效合同，不能停用该单位')
      }
      await client.query('update parties set customer_group_id=$2,status=$3,updated_at=now() where id=$1', [id, customerGroupId, status])
      await client.query('delete from party_roles where party_id=$1 and not(role=any($2::text[]))', [id, roles])
      for (const role of roles) await client.query('insert into party_roles(id,party_id,role) values($1,$2,$3) on conflict(party_id,role) do nothing', [randomUUID(), id, role])
      const contactName = input.contactName === undefined ? current.contact_name : input.contactName
      const contactPhone = input.contactPhone === undefined ? current.contact_phone : input.contactPhone
      const contact = await client.query<{ id: string }>('select id from party_contacts where party_id=$1 order by is_primary desc,created_at limit 1 for update', [id])
      if (contact.rows[0]) await client.query('update party_contacts set name=$2,phone=$3 where id=$1', [contact.rows[0].id, contactName || '', contactPhone || ''])
      else if (contactName || contactPhone) await client.query('insert into party_contacts(id,party_id,name,phone,is_primary) values($1,$2,$3,$4,1)', [randomUUID(), id, contactName || '', contactPhone || ''])
      await audit(client, actor, 'party.updated', 'party', id)
      return partyFrom((await client.query<PartyRow>(`${partyQuery} where p.id=$1`, [id])).rows[0]!)
    })
  }

export async function repo_deleteParty(this: PostgresRicherBusinessRepository, id: string, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      if (!(await client.query('select 1 from parties where id=$1 for update', [id])).rowCount) throw new HttpError(404, '往来单位不存在')
      const referenced = await client.query(`
        select 1 from deal_leg_terms where party_id=$1
        union all select 1 from trade_deals where customer_party_id=$1
        union all select 1 from legal_contracts where party_id=$1
        union all select 1 from legal_contract_revisions where party_id=$1
        union all select 1 from freight_orders where carrier_party_id=$1
        union all select 1 from settlement_periods where party_id=$1
        union all select 1 from customer_titles where customer_party_id=$1
        union all select 1 from document_links where linked_type='party' and linked_id=$1
        limit 1
      `, [id])
      if (referenced.rowCount) throw new HttpError(409, '往来单位已有业务、合同、对账或文件引用，不能删除')
      await client.query('delete from party_contacts where party_id=$1', [id])
      await client.query('delete from party_roles where party_id=$1', [id])
      await client.query('delete from parties where id=$1', [id])
      await audit(client, actor, 'party.deleted', 'party', id)
    })
  }

export async function repo_listCustomerTitles(this: PostgresRicherBusinessRepository, _actor: RicherActor, customerPartyId?: string) {
    const rows = (await this.pool.query<QueryResultRow & { id: string; customer_party_id: string; name: string; tax_id: string | null; status: CustomerTitle['status']; created_at: Date; updated_at: Date }>(`select * from customer_titles${customerPartyId ? ' where customer_party_id=$1' : ''} order by name`, customerPartyId ? [customerPartyId] : [])).rows
    return rows.map((row): CustomerTitle => ({ id: row.id, customerPartyId: row.customer_party_id, name: row.name, taxId: row.tax_id, status: row.status, createdAt: nowIso(row.created_at), updatedAt: nowIso(row.updated_at) }))
  }

export async function repo_createCustomerTitle(this: PostgresRicherBusinessRepository, input: CustomerTitleInput, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      await this.requirePartyRole(client, required(input.customerPartyId, '客户'), 'customer')
      const id = randomUUID()
      try {
        await client.query('insert into customer_titles(id,customer_party_id,name,tax_id) values($1,$2,$3,$4)', [id, input.customerPartyId, required(input.name, '客户抬头'), input.taxId?.trim() || null])
      } catch (error) {
        if ((error as { code?: string }).code === '23505') throw new HttpError(409, '该客户抬头或税号已存在')
        throw error
      }
      await audit(client, actor, 'customer_title.created', 'customer_title', id)
      const now = new Date().toISOString()
      return { id, customerPartyId: input.customerPartyId, name: required(input.name, '客户抬头'), taxId: input.taxId?.trim() || null, status: 'active' as const, createdAt: now, updatedAt: now }
    })
  }

export async function repo_updateCustomerTitle(this: PostgresRicherBusinessRepository, id: string, input: CustomerTitleInput & { status: CustomerTitle['status'] }, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      const current = (await client.query<{ customer_party_id: string }>('select customer_party_id from customer_titles where id=$1 for update', [id])).rows[0]
      if (!current) throw new HttpError(404, '客户抬头不存在')
      if (input.customerPartyId !== current.customer_party_id) throw new HttpError(409, '客户抬头创建后不能改归属客户')
      if (!['active', 'inactive'].includes(input.status)) throw new HttpError(400, '客户抬头状态无效')
      if (input.status === 'inactive' && (await client.query("select 1 from legal_contracts where customer_title_id=$1 and status='effective' limit 1", [id])).rowCount) throw new HttpError(409, '客户抬头仍被生效合同使用，不能停用')
      const currentValues = (await client.query<{ name: string; tax_id: string | null }>('select name,tax_id from customer_titles where id=$1', [id])).rows[0]!
      const nextName = required(input.name, '客户抬头')
      const nextTaxId = input.taxId?.trim() || null
      if ((nextName !== currentValues.name || nextTaxId !== currentValues.tax_id) && (await client.query('select 1 from legal_contracts where customer_title_id=$1 limit 1', [id])).rowCount) throw new HttpError(409, '客户抬头已有合同引用，不能修改名称或税号；请新增抬头')
      try {
        await client.query('update customer_titles set name=$2,tax_id=$3,status=$4,updated_at=now() where id=$1', [id, nextName, nextTaxId, input.status])
      } catch (error) {
        if ((error as { code?: string }).code === '23505') throw new HttpError(409, '该客户抬头或税号已存在')
        throw error
      }
      await audit(client, actor, 'customer_title.updated', 'customer_title', id)
      const row = (await client.query<{ id: string; customer_party_id: string; name: string; tax_id: string | null; status: CustomerTitle['status']; created_at: Date; updated_at: Date }>('select * from customer_titles where id=$1', [id])).rows[0]!
      return { id: row.id, customerPartyId: row.customer_party_id, name: row.name, taxId: row.tax_id, status: row.status, createdAt: nowIso(row.created_at), updatedAt: nowIso(row.updated_at) }
    })
  }

export async function repo_deleteCustomerTitle(this: PostgresRicherBusinessRepository, id: string, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      if (!(await client.query('select 1 from customer_titles where id=$1 for update', [id])).rowCount) throw new HttpError(404, '客户抬头不存在')
      if ((await client.query('select 1 from legal_contracts where customer_title_id=$1 union all select 1 from legal_contract_revisions where customer_title_id=$1 limit 1', [id])).rowCount) throw new HttpError(409, '客户抬头已有合同引用，不能删除')
      await client.query('delete from customer_titles where id=$1', [id])
      await audit(client, actor, 'customer_title.deleted', 'customer_title', id)
    })
  }

export async function repo_listOwnEntities(this: PostgresRicherBusinessRepository) {
    const rows = (await this.pool.query<MasterDataRow>('select * from own_entities order by name')).rows
    return rows.map(ownEntityFrom)
  }

export async function repo_createOwnEntity(this: PostgresRicherBusinessRepository, input: OwnEntityInput, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      const id = randomUUID()
      try {
        await client.query('insert into own_entities(id,name,short_name,tax_id) values($1,$2,$3,$4)', [id, required(input.name, '主体名称'), input.shortName?.trim() || null, input.taxId?.trim() || null])
      } catch (error) {
        if ((error as { code?: string }).code === '23505') throw new HttpError(409, '自有主体名称或税号已存在')
        throw error
      }
      await audit(client, actor, 'own_entity.created', 'own_entity', id)
      return ownEntityFrom((await client.query<MasterDataRow>('select * from own_entities where id=$1', [id])).rows[0]!)
    })
  }

export async function repo_updateOwnEntity(this: PostgresRicherBusinessRepository, id: string, input: OwnEntityInput & { status: OwnEntity['status'] }, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      if (!['active', 'inactive'].includes(input.status)) throw new HttpError(400, '自有主体状态无效')
      if (input.status === 'inactive' && (await client.query("select 1 from legal_contracts where own_entity_id=$1 and status='effective' limit 1", [id])).rowCount) throw new HttpError(409, '自有主体仍被生效合同作为抬头使用，不能停用')
      try {
        const result = await client.query('update own_entities set name=$2,short_name=$3,tax_id=$4,status=$5,updated_at=now() where id=$1 returning id', [id, required(input.name, '主体名称'), input.shortName?.trim() || null, input.taxId?.trim() || null, input.status])
        if (!result.rowCount) throw new HttpError(404, '自有主体不存在')
      } catch (error) {
        if ((error as { code?: string }).code === '23505') throw new HttpError(409, '自有主体名称或税号已存在')
        throw error
      }
      await audit(client, actor, 'own_entity.updated', 'own_entity', id)
      return ownEntityFrom((await client.query<MasterDataRow>('select * from own_entities where id=$1', [id])).rows[0]!)
    })
  }

export async function repo_updateOwnEntityBusinessSettings(this: PostgresRicherBusinessRepository, id: string, input: OwnEntityBusinessSettingsInput, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      const current = (await client.query<{ status: OwnEntity['status'] }>('select status from own_entities where id=$1 for update', [id])).rows[0]
      if (!current) throw new HttpError(404, '自有主体不存在')
      const status = input.status ?? current.status
      if (!['active', 'inactive'].includes(status)) throw new HttpError(400, '自有主体状态无效')
      if (status === 'inactive' && (await client.query("select 1 from legal_contracts where own_entity_id=$1 and status='effective' limit 1", [id])).rowCount) throw new HttpError(409, '自有主体仍被生效合同作为抬头使用，不能停用')
      await client.query('update own_entities set status=$2,updated_at=now() where id=$1', [id, status])
      await audit(client, actor, 'own_entity.updated', 'own_entity', id)
      return ownEntityFrom((await client.query<MasterDataRow>('select * from own_entities where id=$1', [id])).rows[0]!)
    })
  }

export async function repo_deleteOwnEntity(this: PostgresRicherBusinessRepository, id: string, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      if (!(await client.query('select 1 from own_entities where id=$1 for update', [id])).rowCount) throw new HttpError(404, '自有主体不存在')
      if ((await client.query('select 1 from legal_contracts where own_entity_id=$1 union all select 1 from legal_contract_revisions where own_entity_id=$1 limit 1', [id])).rowCount) throw new HttpError(409, '自有主体已有合同引用，不能删除')
      await client.query('delete from own_entities where id=$1', [id])
      await audit(client, actor, 'own_entity.deleted', 'own_entity', id)
    })
  }

export async function repo_listProducts(this: PostgresRicherBusinessRepository) {
    const rows = (await this.pool.query<MasterDataRow>('select * from products order by code')).rows
    return rows.map(productFrom)
  }

export async function repo_createProduct(this: PostgresRicherBusinessRepository, input: CreateProductInput, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      await requireActiveCategory(client, input.categoryId)
      await client.query("select pg_advisory_xact_lock(hashtext('richer.product-code'))")
      const code = nextProductCode((await client.query<{ code: string }>("select code from products where code ~ '^PRD-[0-9]+$'")).rows.map((row) => row.code))
      const id = randomUUID()
      try {
        await client.query('insert into products(id,code,name,category_id,specification) values($1,$2,$3,$4,$5)', [id, code, required(input.name, '品名'), input.categoryId, input.specification?.trim() || null])
      } catch (error) {
        if ((error as { code?: string }).code === '23505') throw new HttpError(409, '产品编码已存在')
        throw error
      }
      await audit(client, actor, 'product.created', 'product', id)
      return productFrom((await client.query<MasterDataRow>('select * from products where id=$1', [id])).rows[0]!)
    })
  }

export async function repo_updateProduct(this: PostgresRicherBusinessRepository, id: string, input: UpdateProductInput, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      if (!['active', 'inactive'].includes(input.status)) throw new HttpError(400, '产品状态无效')
      await requireActiveCategory(client, input.categoryId)
      try {
        const result = await client.query('update products set name=$2,category_id=$3,specification=$4,status=$5,updated_at=now() where id=$1 returning id', [id, required(input.name, '品名'), input.categoryId, input.specification?.trim() || null, input.status])
        if (!result.rowCount) throw new HttpError(404, '产品不存在')
      } catch (error) {
        if ((error as { code?: string }).code === '23505') throw new HttpError(409, '产品编码已存在')
        throw error
      }
      await audit(client, actor, 'product.updated', 'product', id)
      return productFrom((await client.query<MasterDataRow>('select * from products where id=$1', [id])).rows[0]!)
    })
  }

export async function repo_updateProductBusinessSettings(this: PostgresRicherBusinessRepository, id: string, input: ProductBusinessSettingsInput, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      const current = (await client.query<{ category_id: string; status: Product['status'] }>('select category_id,status from products where id=$1 for update', [id])).rows[0]
      if (!current) throw new HttpError(404, '产品不存在')
      const categoryId = input.categoryId ?? current.category_id
      const status = input.status ?? current.status
      if (!['active', 'inactive'].includes(status)) throw new HttpError(400, '产品状态无效')
      await requireActiveCategory(client, categoryId)
      await client.query('update products set category_id=$2,status=$3,updated_at=now() where id=$1', [id, categoryId, status])
      await audit(client, actor, 'product.updated', 'product', id)
      return productFrom((await client.query<MasterDataRow>('select * from products where id=$1', [id])).rows[0]!)
    })
  }

export async function repo_deleteProduct(this: PostgresRicherBusinessRepository, id: string, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      if (!(await client.query('select 1 from products where id=$1 for update', [id])).rowCount) throw new HttpError(404, '产品不存在')
      if ((await client.query('select 1 from trade_deals where product_id=$1 union all select 1 from legal_contract_products where product_id=$1 union all select 1 from legal_contract_revision_products where product_id=$1 limit 1', [id])).rowCount) throw new HttpError(409, '产品已有业务或合同引用，不能删除')
      await client.query('delete from products where id=$1', [id])
      await audit(client, actor, 'product.deleted', 'product', id)
    })
  }

