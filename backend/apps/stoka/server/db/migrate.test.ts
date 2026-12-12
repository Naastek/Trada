import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { applySchema, rewriteStokaMigrationSqlForSchema } from './migrate.js'
import type { TransactionCapable } from '../shared/types.js'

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

  it('[V2 Wave 1B] executes BEGIN/ROLLBACK on a dedicated checked-out pool client and always releases it', async () => {
    const poolQueries: string[] = []
    const clientQueries: string[] = []
    let connectCount = 0
    let releaseCount = 0

    const stubPool: TransactionCapable = {
      query: async (text: string) => {
        poolQueries.push(text)
        return { rows: [], rowCount: 0 } as never
      },
      connect: async () => {
        connectCount += 1
        return {
          query: async (text: string) => {
            clientQueries.push(text.trim().toLowerCase())
            if (text.trim().toLowerCase().startsWith('create table "alerts"')) {
              throw new Error('simulated ddl failure mid-migration')
            }
            return { rows: [], rowCount: 0 } as never
          },
          release: () => {
            releaseCount += 1
          },
        }
      },
    }

    await expect(applySchema(stubPool, { maxMigrationIndex: 0 })).rejects.toThrow(/simulated ddl failure/)
    expect(connectCount).toBeGreaterThanOrEqual(1)
    expect(releaseCount).toBe(connectCount)
    // Never issues BEGIN / COMMIT / ROLLBACK directly on pool!
    expect(poolQueries.some((q) => /^\s*(begin|commit|rollback)\b/i.test(q))).toBe(false)
    expect(clientQueries).toContain('begin')
    expect(clientQueries).toContain('rollback')
  })
})
