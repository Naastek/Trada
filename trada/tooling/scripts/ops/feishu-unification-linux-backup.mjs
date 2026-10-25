import { constants, copyFileSync, existsSync, lstatSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { backupSqliteDatabaseOnline, backupFeishuIdentityDatabaseOnline } from './create-deploy-backups.mjs'
import { verifyFeishuIdentityDatabase, verifyFeishuIdentityInitializationMarker } from './feishu-identity-storage.mjs'
import { LINUX_PATHS, sha256File, snapshotConfig, writePrivateJsonExclusive } from './feishu-unification-linux-fs.mjs'
import { assertSameFingerprint, fingerprintSqlite } from './feishu-unification-linux-backup-proof.mjs'

const TABLES = Object.freeze({ passauth: 'shared_accounts', seal: 'seal_cases', expenses: 'custom_rule_categories' })
const DATABASES = ['passauth', 'seal', 'expenses']

/** The scope is exactly three service DBs, the identity sidecar when present, and three env files. */
export async function snapshotAndRestoreScope({ phase, operationId, state, paths = LINUX_PATHS, ownerUid = 0 }) {
  if (!['baseline', 'disabled-existing', 'post-promotion'].includes(phase) ||
      !['disabled-uninitialized', 'disabled-existing'].includes(state)) throw new Error('invalid snapshot phase or identity state')
  const root = path.join(paths.backups, operationId)
  if (!existsSync(paths.backups)) mkdirSync(paths.backups, { mode: 0o700 })
  const parent = lstatSync(paths.backups)
  if (!parent.isDirectory() || parent.isSymbolicLink() || parent.uid !== ownerUid || (parent.mode & 0o777) !== 0o700) throw new Error('unsafe dedicated backup root')
  if (!existsSync(root)) mkdirSync(root, { mode: 0o700 })
  const operationDir = lstatSync(root)
  if (!operationDir.isDirectory() || operationDir.isSymbolicLink() || operationDir.uid !== ownerUid || (operationDir.mode & 0o777) !== 0o700) throw new Error('unsafe backup operation directory')
  const phaseDir = path.join(root, phase)
  mkdirSync(phaseDir, { mode: 0o700 })
  const restoreDir = path.join(phaseDir, 'isolated-restore')
  mkdirSync(restoreDir, { mode: 0o700 })
  const artifacts = []
  for (const app of DATABASES) {
    const sourceBefore = fingerprintSqlite(paths.db[app], app)
    const destination = path.join(phaseDir, `${app}.sqlite`)
    const receipt = await backupSqliteDatabaseOnline({
      source: paths.db[app], destination, databaseIdentity: app, requiredTable: TABLES[app],
    })
    const restored = path.join(restoreDir, `${app}.sqlite`)
    copyFileSync(destination, restored, constants.COPYFILE_EXCL)
    const sourceAfter = fingerprintSqlite(paths.db[app], app)
    const backup = fingerprintSqlite(destination, app)
    const isolated = fingerprintSqlite(restored, app)
    assertSameFingerprint(sourceBefore, sourceAfter, sourceAfter, `${app} source stability`)
    assertSameFingerprint(sourceAfter, backup, isolated, app)
    if (sha256File(destination) !== sha256File(restored)) throw new Error('isolated restored SQLite bytes differ')
    artifacts.push({ app, filename: destination, receipt, sha256: sha256File(destination), fingerprint: backup })
  }
  if (state === 'disabled-existing') {
    const sourceBefore = fingerprintSqlite(paths.db.identity, 'identity')
    const sidecar = path.join(phaseDir, 'feishu-identity.sqlite')
    const receipt = await backupFeishuIdentityDatabaseOnline({ source: paths.db.identity, destination: sidecar })
    const restored = path.join(restoreDir, 'feishu-identity.sqlite')
    copyFileSync(sidecar, restored, constants.COPYFILE_EXCL)
    const sourceAfter = fingerprintSqlite(paths.db.identity, 'identity')
    const backup = fingerprintSqlite(sidecar, 'identity')
    const isolated = fingerprintSqlite(restored, 'identity')
    assertSameFingerprint(sourceBefore, sourceAfter, sourceAfter, 'identity source stability')
    assertSameFingerprint(sourceAfter, backup, isolated, 'identity')
    verifyFeishuIdentityDatabase(restored)
    const markerSource = path.join(phaseDir, '.feishu-identity-initialized.json')
    const markerRestore = path.join(restoreDir, '.feishu-identity-initialized.json')
    copyFileSync(markerSource, markerRestore, constants.COPYFILE_EXCL)
    verifyFeishuIdentityInitializationMarker({ path: markerRestore, expectedUid: 0 })
    const sourceMarker = path.join(path.dirname(paths.db.identity), '.feishu-identity-initialized.json')
    if (sha256File(sourceMarker) !== sha256File(markerSource) || sha256File(markerSource) !== sha256File(markerRestore)) {
      throw new Error('identity initialization marker differs across source, backup and isolated restore')
    }
    artifacts.push({ app: 'identity', filename: sidecar, receipt, sha256: sha256File(sidecar), fingerprint: backup,
      markerSha256: sha256File(markerRestore) })
  } else {
    const marker = path.join(path.dirname(paths.db.identity), '.feishu-identity-initialized.json')
    if (existsSync(paths.db.identity) || existsSync(marker)) throw new Error('uninitialized identity artifacts appeared before bootstrap')
  }
  const configs = DATABASES.map((app) => ({ app, ...snapshotConfig(paths.env[app], path.join(phaseDir, `${app}.env`)) }))
  const receipt = {
    schemaVersion: 1, operationId, phase, scope: 'passauth-seal-expenses',
    storageState: state, createdAt: new Date().toISOString(), artifacts, configs,
    restoreDirectory: restoreDir,
  }
  writePrivateJsonExclusive(path.join(phaseDir, 'receipt.json'), receipt)
  return {
    phase, scope: 'passauth-seal-expenses', storageState: state, databaseCount: 3,
    configSnapshotsVerified: configs.length === 3, sqliteOnlineBackup: true,
    identityArtifactPresent: state === 'disabled-existing', quickCheck: true,
    hashVerified: true, isolatedRestore: true, privateReceipt: true,
  }
}
