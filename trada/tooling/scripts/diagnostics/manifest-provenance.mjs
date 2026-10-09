import assert from 'node:assert/strict'
import {cp,mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
const sourceRoot=path.resolve(process.argv[2] || '.');
assert.equal(process.platform,'linux');assert.equal(process.arch,'x64')
const {writeAppManifestArtifacts,regenerateAppManifestArtifacts}=await import(new URL('file://'+path.join(sourceRoot,'trada/foundation/shared/scripts/generate-app-manifest.mjs')))
const sharedRoot=path.join(sourceRoot,'trada/foundation/shared');const hash=s=>createHash('sha256').update(s).digest('hex')
for(let iteration=0;iteration<3;iteration++){
 const start=Date.now();const root=await mkdtemp(path.join(os.tmpdir(),'trada-provenance-control-'));const contractsRoot=path.join(root,'contracts')
 try{
  await cp(path.join(sharedRoot,'src'),path.join(root,'src'),{recursive:true});await cp(path.join(sharedRoot,'tsconfig.json'),path.join(root,'tsconfig.json'))
  await cp(path.join(sharedRoot,'../contracts/src'),path.join(contractsRoot,'src'),{recursive:true});await cp(path.join(sharedRoot,'../contracts/tsconfig.json'),path.join(contractsRoot,'tsconfig.json'))
  await writeAppManifestArtifacts(root,{contractsRoot})
  const old=await Promise.all([readFile(path.join(root,'dist/appManifest.generated.js'),'utf8'),readFile(path.join(contractsRoot,'dist/appManifest.generated.js'),'utf8')])
  await writeFile(path.join(root,'dist/obsolete.js'),'shared obsolete\n');await writeFile(path.join(contractsRoot,'dist/obsolete.js'),'contracts obsolete\n')
  const m=path.join(root,'src/app-manifest.json');const v=JSON.parse(await readFile(m,'utf8'));v.apps[0].grantable=!v.apps[0].grantable;await writeFile(m,JSON.stringify(v,null,2)+'\n')
  await regenerateAppManifestArtifacts(root,{contractsRoot})
  const entries=await readdir(path.join(root,'.codex-local/manifest-generator-terminal'))
  const expected=[['shared','dist%2FappManifest.generated.js','old',hash(old[0]),'old'],['contracts','dist%2FappManifest.generated.js','old',hash(old[1]),'old'],['shared','dist%2Fobsolete.js','retired',hash('shared obsolete\n'),'superseded'],['contracts','dist%2Fobsolete.js','retired',hash('contracts obsolete\n'),'superseded']]
  const ids=new Set()
  for(const [role,encoded,disposition,digest,suffix]of expected){const prefix=`${role}--${encoded}--${disposition}--${digest}--`;const matches=entries.filter(e=>e.startsWith(prefix)&&e.endsWith(`.${suffix}`));assert.equal(matches.length,1);const id=matches[0].slice(prefix.length,-`.${suffix}`.length);assert.match(id,/^[0-9a-f]{16}$/);ids.add(id)}
  assert.equal(ids.size,1);console.log(JSON.stringify({iteration,passed:true,seconds:(Date.now()-start)/1000,arch:process.arch,node:process.version}))
 }finally{await rm(root,{recursive:true,force:true})}
}
