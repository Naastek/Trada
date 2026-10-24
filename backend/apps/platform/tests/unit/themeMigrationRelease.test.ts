import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

// Published before account themes; keep this DDL fixed so a fresh database and
// an upgraded database both receive the new fields through additive migration.
const publishedAccountTable = `create table if not exists shared_accounts (
  id text primary key,
  username text not null unique,
  display_name text not null default '',
  platform_display_label text not null default '',
  password_hash text not null,
  status text not null check (status in ('active', 'disabled')),
  is_platform_admin integer not null default 0,
  must_change_password integer not null default 0,
  created_at text not null,
  updated_at text not null
);`
const accountTable = /create table if not exists shared_accounts \([\s\S]*?\n\);/
const schemaPath = 'backend/apps/platform/server/db/schema.ts'
const migratePath = 'backend/apps/platform/server/db/migrate.ts'
const repositoryRoot = fileURLToPath(new URL('../../../../../', import.meta.url))
const verifier = new URL('../../../../../trada/tooling/scripts/ops/verify-forward-compatible-schema.mjs', import.meta.url).href
const runVerifier = `const { verifyForwardCompatibleSqliteSchema } = await import(process.argv[1]);
console.log(JSON.stringify(verifyForwardCompatibleSqliteSchema(process.argv[2], process.argv[3])))`

it('admits the actual theme schema through the production forward-only gate without rewriting published DDL', () => {
  const directory = mkdtempSync(join(tmpdir(), 'passauth-theme-release-'))
  const previous = join(directory, 'previous')
  const release = join(directory, 'release')
  const schema = readFileSync(join(repositoryRoot, schemaPath), 'utf8')
  const migration = readFileSync(join(repositoryRoot, migratePath), 'utf8')
  const write = (root: string, relative: string, contents: string) => {
    const filename = join(root, relative)
    mkdirSync(dirname(filename), { recursive: true })
    writeFileSync(filename, contents)
  }
  const verify = () => spawnSync(process.execPath, ['--input-type=module', '-e', runVerifier, verifier, previous, release], { encoding: 'utf8' })
  try {
    expect(schema).toMatch(accountTable)
    write(previous, schemaPath, schema.replace(accountTable, publishedAccountTable))
    write(previous, migratePath, migration.split('\n').filter(line => !/ensureColumn\(db, 'shared_accounts', 'theme_(?:preference|revision)'/.test(line)).join('\n'))
    write(release, schemaPath, schema)
    write(release, migratePath, migration)
    // The gate also visits these App entrypoints. They are identical empty
    // fixtures here; this regression owns only PassAuth's published DDL.
    for (const root of [previous, release]) {
      for (const app of ['formdesk', 'seal']) {
        write(root, `backend/apps/${app}/server/repository.ts`, 'export function createRepository() {}\n')
      }
    }
    const admitted = verify()
    expect(admitted.status, admitted.stderr).toBe(0)
    expect(JSON.parse(admitted.stdout)).toEqual({
      compatibility: 'forward-only-additive-sqlite',
      additions: [
        { database: 'passauth', statement: "alter table shared_accounts add column theme_preference text not null default 'turquoise'" },
        { database: 'passauth', statement: 'alter table shared_accounts add column theme_revision integer not null default 0' },
      ],
    })

    write(release, schemaPath, schema.replace(accountTable, publishedAccountTable.replace(
      '  created_at text not null,',
      "  theme_preference text not null default 'turquoise',\n  theme_revision integer not null default 0,\n  created_at text not null,",
    )))
    const rewritten = verify()
    expect(rewritten.status).not.toBe(0)
    expect(rewritten.stderr).toContain('Forward-only passauth schema removed or rewrote existing DDL')
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
