import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { loadGitReleaseDependencyContext, loadReleaseDependencyContext, captureReleaseDependencySources, validateReleaseDependencySources } from './release-dependency-context.mjs'

test('dependency context accepts exact inventory blobs and ignores dirty source or linked substitutes',t=>{
  const root=realpathSync(mkdtempSync(path.join(tmpdir(),'trada-dependency-context-')))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const git=(...args)=>execFileSync('git',['-C',root,...args],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim()
  git('init','-q')
  mkdirSync(path.join(root,'frontend/apps/calculator'),{recursive:true})
  mkdirSync(path.join(root,'backend/apps/calculator'),{recursive:true})
  const values={'package.json':{private:true},'package-lock.json':{lockfileVersion:3,packages:{'':{}}},'frontend/apps/calculator/package.json':{name:'calculator'},'backend/apps/calculator/package.json':{name:'calculator-api'}}
  for(const [file,value]of Object.entries(values))writeFileSync(path.join(root,file),JSON.stringify(value))
  git('add','.')
  const inventory={files:Object.fromEntries(Object.keys(values).map(file=>[file,'100644:'+git('rev-parse',':'+file)]))}
  const manifest={apps:[{frontend:{workspace:'frontend/apps/calculator'},backend:{workspace:'backend/apps/calculator'}}]}
  const read=()=>loadReleaseDependencyContext(inventory,inventory,manifest,{baselineRoots:[root],candidateRoot:root})
  assert.equal(read().baseLock.lockfileVersion,3)
  const saved=captureReleaseDependencySources(root,inventory,manifest)
  assert.deepEqual(validateReleaseDependencySources(inventory,saved),saved)
  writeFileSync(path.join(root,'package.json'),'{"scripts":{"postinstall":"unexpected"}}')
  assert.ok(loadReleaseDependencyContext(inventory,{...inventory},manifest,{baselineRoots:[],candidateRoot:root,baselineSources:saved})===null,'dirty candidate remains rejected')
  assert.throws(()=>validateReleaseDependencySources(inventory,{...saved,'package.json':'{}'}),/differs from inventory/)
  assert.equal(read(),null)
  writeFileSync(path.join(root,'package.json'),saved['package.json'])
  const ctx=loadReleaseDependencyContext(inventory,{...inventory},manifest,{baselineRoots:[],candidateRoot:root,baselineSources:saved})
  assert.deepEqual(ctx.baseLock,values['package-lock.json'],'previous frontend tree can be removed while exact dependency inputs remain available')
  writeFileSync(path.join(root,'package.json'),'{"scripts":{"postinstall":"unexpected"}}')
  assert.deepEqual(loadGitReleaseDependencyContext(root,inventory,inventory,manifest).basePackage,values['package.json'])
  rmSync(path.join(root,'package.json'))
  writeFileSync(path.join(root,'outside.json'),JSON.stringify(values['package.json']))
  symlinkSync('outside.json',path.join(root,'package.json'))
  assert.equal(read(),null)
  const unavailable=structuredClone(inventory)
  unavailable.files['package-lock.json']='100644:'+'a'.repeat(40)
  assert.equal(loadGitReleaseDependencyContext(root,unavailable,inventory,manifest),null)
})
