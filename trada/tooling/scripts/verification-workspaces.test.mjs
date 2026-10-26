import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { workspacePreparation } from './verification-workspaces.mjs'

test('Calculator prepares its declared closure once without other App packages', () => {
  const commands = workspacePreparation(['frontend/apps/calculator','backend/apps/calculator'])
    .map(([cmd,args]) => [cmd,...args].join(' '))
  assert.deepEqual(commands, [
    'npm --workspace ./trada/foundation/shared run build',
    'npm --workspace ./trada/design-system run build',
    'npm --workspace ./trada/foundation/backend-kit run build',
  ])
  assert.deepEqual(workspacePreparation([]), [])
})

test('missing local dependencies, cycles and escaped dependencies cannot yield a successful plan', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(),'trada-workspace-plan-'))
  const put = async (workspace,pkg) => {
    await mkdir(path.join(root,workspace),{recursive:true})
    await writeFile(path.join(root,workspace,'package.json'),JSON.stringify(pkg))
  }
  try {
    await put('a',{dependencies:{b:'file:../b'}})
    assert.throws(()=>workspacePreparation(['a'],{root}),/ENOENT/)
    await put('b',{dependencies:{a:'file:../a'}})
    assert.throws(()=>workspacePreparation(['a'],{root}),/cycle/)
    await put('a',{dependencies:{outside:'file:../../outside'}})
    assert.throws(()=>workspacePreparation(['a'],{root}),/escapes repository/)
  } finally { await rm(root,{recursive:true,force:true}) }
})
