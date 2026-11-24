import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { rewriteStokaMigrationSqlForSchema } from './migrate.js'

describe('Stoka schema DDL rewrite for unified Core PostgreSQL', () => {
  it('rewrites all explicit "public". foreign-key references in 0000 migration to "stoka".', async () => {
    const sqlPath = path.resolve(process.cwd(), 'drizzle/0000_clumsy_thunderball.sql')
    const original = await readFile(sqlPath, 'utf8')
    expect(original).toContain('REFERENCES "public"."calculation_runs"("id")')

    const rewritten = rewriteStokaMigrationSqlForSchema(original, 'stoka')
    expect(rewritten).not.toContain('"public".')
    expect(rewritten).toContain('REFERENCES "stoka"."calculation_runs"("id")')
    expect(rewritten).toContain('REFERENCES "stoka"."customers"("id")')
    expect(rewritten).toContain('REFERENCES "stoka"."users"("id")')
  })

  it('rejects invalid schema identifiers', () => {
    expect(() => rewriteStokaMigrationSqlForSchema('select 1', 'bad;drop')).toThrow(/Invalid Stoka DB schema/)
  })
})
