#!/usr/bin/env node
// Read-only release gate: the source-side write guards must be exactly the
// field bindings already confirmed in Folio's prepared database.
import { DatabaseSync } from 'node:sqlite'
import { readFileSync, lstatSync, accessSync, constants } from 'node:fs'
import { isAbsolute } from 'node:path'
import { timingSafeEqual } from 'node:crypto'
import { pathToFileURL } from 'node:url'

const apps = ['formdesk', 'stoka', 'richer']
const allowed = {
  formdesk: { customers: ['name', 'shortName'], service_companies: ['name', 'shortName'], upstream_companies: ['name', 'shortName'], products: ['officialName', 'specification'], warehouses: ['warehouseName', 'receiverName', 'receiverPhone', 'receiverAddress'] },
  stoka: { customers: ['customerName'], products: ['productName'], warehouses: ['warehouseName', 'region'] },
  richer: { customer_groups: ['name'], own_entities: ['name', 'shortName', 'taxId'], parties: ['name', 'taxId'], products: ['name', 'specification'] },
}

function fail(reason) { throw new Error(`Folio projection preflight: ${reason}`) }
function object(value) { return value !== null && typeof value === 'object' && !Array.isArray(value) }
function privateFile(path, label) {
  if (!path || !isAbsolute(path)) fail(`${label} path is missing or not absolute`)
  const info = lstatSync(path)
  if (!info.isFile() || info.isSymbolicLink() || info.size === 0) fail(`${label} must be a nonempty regular file`)
  accessSync(path, constants.R_OK)
  return path
}
function equalToken(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string' || left.length < 24 || left.length !== right.length) return false
  return timingSafeEqual(Buffer.from(left), Buffer.from(right))
}
function sourceKey(app, table, sourceId) { return JSON.stringify([app, table, sourceId]) }
function parseManaged(path, app) {
  const raw = JSON.parse(readFileSync(privateFile(path, `${app} managed sources`), 'utf8'))
  if (!object(raw) || Object.hasOwn(raw, app)) fail(`${app} managed sources must use its own collection root`)
  const result = new Map()
  for (const [table, sources] of Object.entries(raw)) {
    if (!Object.hasOwn(allowed[app], table) || !object(sources)) fail(`${app} managed collection is invalid`)
    for (const [sourceId, fields] of Object.entries(sources)) {
      if (!sourceId.trim() || !object(fields) || Object.keys(fields).length === 0) fail(`${app} managed source is invalid`)
      const key = sourceKey(app, table, sourceId)
      if (result.has(key)) fail(`${app} managed source is duplicated`)
      for (const [field, recordId] of Object.entries(fields)) {
        if (!allowed[app][table].includes(field) || typeof recordId !== 'string' || !recordId.trim()) fail(`${app} managed field is invalid`)
      }
      result.set(key, fields)
    }
  }
  if (result.size === 0) fail(`${app} has no managed sources`)
  return result
}

export function verifyFolioProductionProjection({ sqlitePath, projectionConfigPath, appConfig }) {
  const projections = JSON.parse(readFileSync(privateFile(projectionConfigPath, 'Folio projections'), 'utf8'))
  if (!object(projections) || Object.keys(projections).sort().join(',') !== apps.slice().sort().join(',')) fail('projection target set differs from the three source apps')
  const managed = new Map()
  for (const app of apps) {
    const config = appConfig[app]
    if (!config || !equalToken(config.token, projections[app]?.token)) fail(`${app} projection token differs from its source service token`)
    for (const [key, fields] of parseManaged(config.managedPath, app)) managed.set(key, fields)
  }

  privateFile(sqlitePath, 'Folio SQLite')
  const db = new DatabaseSync(sqlitePath, { readOnly: true })
  try {
    if (db.prepare('pragma user_version').get().user_version !== 3) fail('Folio catalog v3 migration has not been applied')
    const integrity = db.prepare('pragma quick_check').all()
    if (integrity.length !== 1 || integrity[0].quick_check !== 'ok') fail('Folio SQLite integrity check failed')
    const mappings = db.prepare('select source_system,source_table,source_record_id,record_id,kind from folio_source_mappings').all()
    const baselines = db.prepare('select source_system,source_table,source_record_id,bindings_json from folio_projection_baselines').all()
    if (mappings.length === 0 || baselines.length === 0) fail('Folio source mappings or projection baselines are empty')
    const recordKinds = new Map(db.prepare('select id,kind from folio_records').all().map((row) => [row.id, row.kind]))
    const mapped = new Set(mappings.map((row) => {
      if (recordKinds.get(row.record_id) !== row.kind) fail('source mapping has no matching Folio record identity')
      return JSON.stringify([row.source_system, row.source_table, row.source_record_id, row.record_id])
    }))
    const expected = new Map()
    let bindingCount = 0
    for (const row of baselines) {
      if (!apps.includes(row.source_system) || typeof row.source_table !== 'string' || typeof row.source_record_id !== 'string') fail('projection baseline has an unknown source')
      const key = sourceKey(row.source_system, row.source_table, row.source_record_id)
      if (expected.has(key)) fail('projection baseline source is duplicated')
      const bindings = JSON.parse(row.bindings_json)
      if (!object(bindings) || Object.keys(bindings).length === 0) fail('projection baseline has no field bindings')
      const fields = {}
      for (const [field, binding] of Object.entries(bindings)) {
        if (!allowed[row.source_system][row.source_table]?.includes(field) || !object(binding) || typeof binding.recordId !== 'string' || !binding.recordId.trim() || typeof binding.fieldName !== 'string' || !binding.fieldName.trim()) fail('projection baseline field binding is invalid')
        if (!mapped.has(JSON.stringify([row.source_system, row.source_table, row.source_record_id, binding.recordId]))) fail('projection binding has no confirmed source mapping')
        fields[field] = binding.recordId
        bindingCount++
      }
      expected.set(key, fields)
    }
    if (expected.size !== managed.size) fail('managed source count differs from Folio baselines')
    for (const [key, fields] of expected) {
      const actual = managed.get(key)
      if (!actual || Object.keys(actual).length !== Object.keys(fields).length || Object.entries(fields).some(([field, id]) => actual[field] !== id)) fail('managed field UUIDs differ from Folio baselines')
    }
    return { sources: expected.size, bindings: bindingCount, mappings: mappings.length }
  } finally {
    db.close()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = verifyFolioProductionProjection({
      sqlitePath: process.argv[2],
      projectionConfigPath: process.env.FOLIO_PREFLIGHT_PROJECTIONS,
      appConfig: Object.fromEntries(apps.map((app) => [app, {
        token: process.env[`FOLIO_PREFLIGHT_${app.toUpperCase()}_TOKEN`],
        managedPath: process.env[`FOLIO_PREFLIGHT_${app.toUpperCase()}_MANAGED`],
      }])),
    })
    console.log(`Folio projection preflight verified: ${result.sources} sources, ${result.bindings} fields, ${result.mappings} mappings.`)
  } catch {
    console.error('Folio projection preflight failed; inspect prepared database and source config identities privately.')
    process.exitCode = 1
  }
}
