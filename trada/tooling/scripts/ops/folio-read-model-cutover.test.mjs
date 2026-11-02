import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { prepare, preparePrimary, prepareNext, prepareFailedCommit, recovery, secureDirectory, installFence, advance, assertStart, readJournal } from './folio-read-model-cutover.mjs'
const helper = fileURLToPath(new URL('./folio-read-model-cutover.mjs', import.meta.url))
function fixture(fn) {
 const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'folio-cutover-')))
 try {
  const releasePath=path.join(root,'candidate'),previousRelease=path.join(root,'previous');fs.mkdirSync(releasePath);fs.mkdirSync(previousRelease)
  const binding={releasePath,previousRelease,sqlitePath:path.join(root,'db.sqlite'),commit:'a'.repeat(40),sourceIdentity:'b'.repeat(64),backupDigest:'c'.repeat(64),mode:'read-model'}
  fs.writeFileSync(path.join(releasePath,'.trada-release.json'),JSON.stringify({source:{commit:binding.commit,dirty:false}}))
  fn(path.join(root,'journal.json'),binding)
 } finally { fs.rmSync(root,{recursive:true,force:true}) }
}
test('missing permission, durable phases and opaque binding are fail closed',()=>fixture((file,b)=>{
 assert.throws(()=>assertStart(file,b),/missing/)
 prepare(file,b);assert.throws(()=>assertStart(file,b),/not permitted/)
 assert.deepEqual(prepare(file,b),readJournal(file));assert.throws(()=>prepare(file,{...b,commit:'d'.repeat(40)}),/mismatch/)
 advance(file,'prepared','initializing');assertStart(file,b)
 assert.throws(()=>assertStart(file,{...b,mode:'legacy'}),/fenced/)
 assert.throws(()=>assertStart(file,{...b,sourceIdentity:'d'.repeat(64)}),/mismatch/)
 assert.throws(()=>advance(file,'prepared','active'),/changed/)
 advance(file,'initializing','validating');advance(file,'validating','active');advance(file,'validating','active')
 advance(file,'active','recovery-required');assert.throws(()=>assertStart(file,b),/not permitted/)
 assert.equal(readJournal(file).history.length,5)
}))
test('interrupted lock preserves journal and blocks competing mutation',()=>fixture((file,b)=>{
 prepare(file,b);const before=fs.readFileSync(file,'utf8');fs.mkdirSync(`${file}.lock`)
 assert.throws(()=>advance(file,'prepared','initializing'));assert.equal(fs.readFileSync(file,'utf8'),before)
 fs.rmdirSync(`${file}.lock`);advance(file,'prepared','initializing')
 fs.writeFileSync(`${file}.abandoned.tmp`,'partial');assertStart(file,b)
}))
test('wrong actual release is refused by independent startup CLI',()=>fixture((file,b)=>{
 prepare(file,b);advance(file,'prepared','initializing')
 const args=[helper,'assert-start','--journal',file,'--mode','read-model','--database',b.sqlitePath,'--source',b.sourceIdentity,'--release',b.releasePath,'--commit',b.commit]
 assert.equal(spawnSync(process.execPath,args,{cwd:b.releasePath}).status,0)
 assert.notEqual(spawnSync(process.execPath,args,{cwd:b.previousRelease}).status,0)
 fs.writeFileSync(path.join(b.releasePath,'.trada-release.json'),JSON.stringify({source:{commit:'d'.repeat(40),dirty:false}}))
 assert.throws(()=>assertStart(file,b),/identity mismatch/)
}))
test('journal symlink, truncation and wrong database cannot authorize startup',()=>fixture((file,b)=>{
 prepare(file,b);advance(file,'prepared','initializing');assert.throws(()=>assertStart(file,{...b,sqlitePath:path.join(b.releasePath,'other.sqlite')}),/mismatch/)
 fs.renameSync(file,`${file}.saved`);fs.symlinkSync(`${file}.saved`,file);assert.throws(()=>assertStart(file,b),/Unsafe|symbolic|ELOOP/)
 fs.unlinkSync(file);fs.writeFileSync(file,'{');assert.throws(()=>assertStart(file,b));assert.ok(fs.existsSync(`${file}.saved`))
}))
test('rejects dangling journal, writable journal and inconsistent history',()=>fixture((file,b)=>{
 fs.symlinkSync(`${file}.missing`,file);assert.throws(()=>prepare(file,b));assert.ok(fs.lstatSync(file).isSymbolicLink());fs.unlinkSync(file)
 prepare(file,b);assert.equal(fs.statSync(file).mode & 0o777,0o644)
 fs.chmodSync(file,0o666);assert.throws(()=>readJournal(file),/Unsafe/);fs.chmodSync(file,0o644)
 advance(file,'prepared','initializing');const j=readJournal(file);j.phase='prepared';fs.writeFileSync(file,JSON.stringify(j))
 assert.throws(()=>assertStart(file,{...b,mode:'legacy'}),/history/)
}))

test('forward upgrade preserves irreversible writer fence and previous binding',()=>fixture((file,b)=>{
 prepare(file,b);advance(file,'prepared','initializing');advance(file,'initializing','validating');advance(file,'validating','active')
 const releasePath=path.join(path.dirname(file),'next');fs.mkdirSync(releasePath)
 const next={...b,releasePath,commit:'d'.repeat(40)}
 fs.writeFileSync(path.join(releasePath,'.trada-release.json'),JSON.stringify({source:{commit:next.commit,dirty:false}}))
 assert.throws(()=>prepareNext(file,{...next,commit:b.commit},b.commit))
 assert.throws(()=>prepareNext(file,next,'e'.repeat(40)))
 prepareNext(file,next,b.commit);assert.equal(readJournal(file).previousBindings[0].commit,b.commit)
 assert.throws(()=>assertStart(file,{...next,mode:'legacy'}),/fenced/)
 advance(file,'prepared','initializing');assertStart(file,next)
 advance(file,'initializing','recovery-required');assert.throws(()=>prepareNext(file,b,next.commit),/active/)
}))

test('failed-commit forward recovery requires a fresh verified candidate and preserves failed binding',()=>fixture((file,b)=>{
 prepare(file,b);advance(file,'prepared','initializing');recovery(file)
 const failed=readJournal(file)
 const releasePath=path.join(path.dirname(file),'repaired');fs.mkdirSync(releasePath)
 const next={...b,releasePath,commit:'d'.repeat(40),backupDigest:'e'.repeat(64)}
 fs.writeFileSync(path.join(releasePath,'.trada-release.json'),JSON.stringify({source:{commit:next.commit,dirty:false}}))
 assert.throws(()=>prepareFailedCommit(file,next,'f'.repeat(40)),/matching failed/)
 assert.throws(()=>prepareFailedCommit(file,{...next,backupDigest:b.backupDigest},b.commit),/fresh backup/)
 assert.throws(()=>prepareFailedCommit(file,{...next,sourceIdentity:'f'.repeat(64)},b.commit),/cannot change/)
 assert.throws(()=>advance(file,'recovery-required','prepared'),/Invalid phase/)
 assert.deepEqual(readJournal(file),failed)
 prepareFailedCommit(file,next,b.commit)
 const j=readJournal(file)
 assert.equal(j.phase,'prepared');assert.equal(j.commit,next.commit)
 assert.equal(j.previousBindings.at(-1).commit,b.commit)
 assert.equal(j.previousBindings.at(-1).phase,'recovery-required')
 assert.equal(j.previousRelease,b.previousRelease)
 assert.throws(()=>assertStart(file,{...next,mode:'legacy'}),/fenced/)
 assert.throws(()=>assertStart(file,next),/not permitted/)
 advance(file,'prepared','initializing');assertStart(file,next)
 recovery(file)
 const retryPath=path.join(path.dirname(file),'retry');fs.mkdirSync(retryPath)
 const retry={...next,releasePath:retryPath,commit:'f'.repeat(40),backupDigest:'1'.repeat(64)}
 fs.writeFileSync(path.join(retryPath,'.trada-release.json'),JSON.stringify({source:{commit:retry.commit,dirty:false}}))
 prepareFailedCommit(file,retry,next.commit)
 assert.equal(readJournal(file).previousRelease,b.previousRelease)
 assert.deepEqual(readJournal(file).previousBindings.map(item=>item.commit),[b.commit,next.commit])
}))
test('recovery is atomic and idempotent; inspect exposes only release status',()=>fixture((file,b)=>{
 prepare(file,b);recovery(file);const before=readJournal(file);recovery(file);assert.deepEqual(readJournal(file),before)
 assert.throws(()=>assertStart(file,b),/not permitted/)
 const result=spawnSync(process.execPath,[helper,'inspect','--journal',file],{encoding:'utf8'})
 assert.equal(result.status,0);assert.deepEqual(JSON.parse(result.stdout),{phase:'recovery-required',commit:b.commit,releasePath:b.releasePath})
}))

test('secure fence installer writes independent artifacts and rejects unsafe paths',()=>fixture((file,b)=>{
 prepare(file,b)
 const root=path.dirname(file),trust={root,uid:process.getuid(),gid:process.getgid()}
 const options={journal:file,guard:path.join(root,'state','guard.mjs'),runtimeEnv:path.join(root,'state','runtime.env'),dropIn:path.join(root,'systemd','trada-folio.service.d','90-read-model-fence.conf'),database:b.sqlitePath,source:b.sourceIdentity}
 installFence(options,trust)
 for(const target of [options.guard,options.runtimeEnv,options.dropIn]) { assert.equal(fs.statSync(target).mode & 0o777,0o644);assert.equal(fs.statSync(target).uid,trust.uid) }
 assert.match(fs.readFileSync(options.dropIn,'utf8'),/ExecStartPre=\/usr\/bin\/node/)
 installFence(options,trust)
 assert.throws(()=>installFence({...options,source:'d'.repeat(64)},trust),/binding/)
 assert.throws(()=>installFence({...options,dropIn:path.join(root,'bad%unit')},trust),/Unsafe systemd/)
 fs.unlinkSync(options.runtimeEnv);fs.symlinkSync(path.join(root,'missing'),options.runtimeEnv)
 assert.throws(()=>installFence(options,trust),/Unsafe installation target/)
 fs.unlinkSync(options.runtimeEnv);fs.linkSync(options.guard,options.runtimeEnv)
 assert.throws(()=>installFence(options,trust),/Unsafe installation target/)
}))
test('secure directory rejects symlink ancestors and writable parents before mutation',()=>fixture((file)=>{
 const root=path.dirname(file),trust={root,uid:process.getuid(),gid:process.getgid()}
 const unsafe=path.join(root,'unsafe');fs.mkdirSync(unsafe);fs.chmodSync(unsafe,0o777)
 assert.throws(()=>secureDirectory(path.join(unsafe,'new'),trust),/Unsafe/);assert.equal(fs.existsSync(path.join(unsafe,'new')),false)
 const link=path.join(root,'linked');fs.symlinkSync(unsafe,link)
 assert.throws(()=>secureDirectory(path.join(link,'new'),trust),/Unsafe/)
 assert.throws(()=>secureDirectory(path.join(root,'good'),{...trust,uid:trust.uid+1}),/Unsafe/)
}))

test('primary cutover preserves the old binding and future upgrades cannot restore read-model',()=>fixture((file,b)=>{
 prepare(file,b);advance(file,'prepared','initializing');advance(file,'initializing','validating');advance(file,'validating','active')
 const next=path.join(path.dirname(b.releasePath),'primary');fs.mkdirSync(next)
 const primary={...b,releasePath:next,commit:'d'.repeat(40),backupDigest:'e'.repeat(64),mode:'primary'}
 fs.writeFileSync(path.join(next,'.trada-release.json'),JSON.stringify({source:{commit:primary.commit,dirty:false}}))
 const j=preparePrimary(file,primary,b.commit);assert.equal(j.runtimeMode,'primary');assert.equal(j.previousBindings[0].commit,b.commit)
 advance(file,'prepared','initializing');assertStart(file,primary)
 assert.throws(()=>assertStart(file,{...primary,mode:'read-model'}),/mode differs/)
 advance(file,'initializing','validating');advance(file,'validating','active')
 const upgrade=path.join(path.dirname(next),'upgrade');fs.mkdirSync(upgrade)
 fs.writeFileSync(path.join(upgrade,'.trada-release.json'),JSON.stringify({source:{commit:'f'.repeat(40),dirty:false}}))
 prepareNext(file,{...primary,releasePath:upgrade,commit:'f'.repeat(40)},primary.commit)
 assert.equal(readJournal(file).runtimeMode,'primary')
}))
