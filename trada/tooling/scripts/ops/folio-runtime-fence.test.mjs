import test from 'node:test'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { prepare, advance, recovery, rebindScopedRelease, restoreScopedRelease, prepareNext, readJournal } from './folio-read-model-cutover.mjs'
import { captureBackend, verifyBackendEntries, readBackends } from './app-release-runtime.mjs'
import { recoveryCompatibility } from './folio-runtime-fence.mjs'
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
function fixture(t, mode = 'read-model') {
 const temp=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'folio-fence-runtime-')));t.after(()=>fs.rmSync(temp,{recursive:true,force:true}))
 const deploy=path.join(temp,'deploy'),root=path.join(deploy,'releases/candidate'),previous=path.join(deploy,'releases/previous'),state=path.join(temp,'fence'),unitDir=path.join(temp,'units'),commit='a'.repeat(40),source='b'.repeat(64)
 const save=(p,s)=>{fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,s)}
 for(const p of [previous,state,unitDir])fs.mkdirSync(p,{recursive:true})
 const config={unitDir,envFile:path.join(temp,'folio.env'),project:'',staticParent:'',imageName:'',sqlitePath:path.join(temp,'folio.sqlite'),storageDir:path.join(temp,'data'),backupDir:''}
 save(path.join(root,'.trada-release.json'),JSON.stringify({source:{commit,dirty:false}}));save(path.join(root,'package.json'),'{}');save(path.join(root,'package-lock.json'),'{}')
 save(path.join(root,'backend/apps/folio/package.json'),'{}');save(path.join(root,'backend/apps/folio/dist-server/server/index.js'),'export const ok=true')
 const guard=fs.readFileSync(new URL('./folio-read-model-cutover.mjs',import.meta.url))
 save(path.join(root,'trada/tooling/scripts/ops/folio-read-model-cutover.mjs'),guard)
 const backup=path.join(deploy,'backups/candidate-quiesced/backup-manifest.json');save(backup,'synthetic backup manifest')
 const journal=path.join(state,'pending.json'),installed=path.join(state,'guard.mjs'),env=path.join(state,'runtime.env'),drop=path.join(unitDir,'trada-folio.service.d/90-read-model-fence.conf'),unit=path.join(unitDir,'trada-folio.service')
 prepare(journal,{releasePath:root,previousRelease:previous,sqlitePath:config.sqlitePath,commit,sourceIdentity:source,backupDigest:hash(fs.readFileSync(backup))})
 advance(journal,'prepared','initializing');advance(journal,'initializing','validating');advance(journal,'validating','active')
 if(mode==='primary')save(journal,JSON.stringify({...JSON.parse(fs.readFileSync(journal,'utf8')),runtimeMode:mode}))
 save(installed,guard);save(env,`FOLIO_RUNTIME_MODE=${mode}\nFOLIO_BACKGROUND_MODE=active\nFOLIO_READ_MODEL_JOURNAL=${journal}\n`)
 save(drop,`[Service]\nEnvironmentFile=${env}\nExecStartPre=/usr/bin/node ${installed} assert-start --journal ${journal} --mode ${mode} --database ${config.sqlitePath} --source ${source}\n`)
 save(unit,['[Service]',`WorkingDirectory=${root}`,'ExecStart=/usr/bin/npm --workspace ./backend/apps/folio run start','User=ubuntu','Group=ubuntu','UMask=0077','Environment=NODE_ENV=production','Environment=HOST=127.0.0.1','Environment=PORT=8797','Environment=PLATFORM_AUTH_MODE=required','Environment=PLATFORM_AUTH_VERIFY_URL=http://127.0.0.1:5176','Environment=PLATFORM_SESSION_COOKIE_NAME=passauth_session','NoNewPrivileges=true','PrivateTmp=true','ProtectSystem=full',`EnvironmentFile=${config.envFile}`,`Environment="SQLITE_PATH=${config.sqlitePath}"`,`ReadWritePaths="${config.storageDir}" /tmp`,''].join('\n'))
 const live={drop,source,cwd:root,active:'active',env:'private-fixture-value'}
 const run=(cmd,args)=>{
  assert.equal(cmd,'sudo')
  if(args[0]==='cat')return live.env
  if(args[0]==='bash')return live.source
  if(args[0]==='readlink')return live.cwd
  if(args[0]==='systemctl')return {FragmentPath:unit,DropInPaths:live.drop,WorkingDirectory:live.cwd,ActiveState:live.active,MainPID:'101',ExecStart:'{ path=/usr/bin/npm ; argv[]=/usr/bin/npm --workspace ./backend/apps/folio run start ; }'}[args.find(x=>x.startsWith('--property=')).slice(11)]
  throw new Error('Unexpected fixture command')
 }
 const options={fenceUid:process.getuid()}
 return {root,deploy,config,commit,journal,installed,env,drop,unit,backup,live,save,run,options,capture:()=>captureBackend(root,'folio',commit,config,run,options)}
}
test('exact persistent fence is captured truthfully and existing recovery baseline fields remain compatible',t=>{
 const f=fixture(t),entry=f.capture()
 assert.deepEqual(entry.readModelFence.dropInPaths,[f.drop]);assert.equal(entry.readModelFence.journalBinding.phase,'active')
 assert.ok(!JSON.stringify(entry).includes(f.live.env))
 verifyBackendEntries({folio:entry},f.deploy,f.run,f.options)
 f.save(path.join(f.root,'.trada-backends.json'),JSON.stringify({schemaVersion:1,recoveryCompatibility,backends:{folio:entry}}))
 assert.deepEqual(readBackends(f.root).folio,entry)
 f.save(path.join(f.root,'.trada-backends.json'),JSON.stringify({schemaVersion:1,recoveryCompatibility:{adapter:'unknown'},backends:{folio:entry}}))
 assert.throws(()=>readBackends(f.root),/compatibility/)
})
for(const change of ['extra-dropin','guard','runtime','backup','source','cwd','inactive','unit-override','symlink','writable','recovery'])test('reject persistent fence drift: '+change,t=>{
 const f=fixture(t),entry=f.capture()
 if(change==='extra-dropin')f.live.drop+=' /tmp/unapproved.conf'
 if(change==='guard')fs.appendFileSync(f.installed,'\n// changed')
 if(change==='runtime')fs.appendFileSync(f.env,'UNEXPECTED=1\n')
 if(change==='backup')fs.appendFileSync(f.backup,'changed')
 if(change==='source')f.live.source='c'.repeat(64)
 if(change==='cwd')f.live.cwd=path.dirname(f.root)
 if(change==='inactive')f.live.active='inactive'
 if(change==='unit-override')fs.appendFileSync(f.unit,'NoNewPrivileges=false\n')
 if(change==='symlink'){fs.renameSync(f.env,f.env+'.saved');fs.symlinkSync(f.env+'.saved',f.env)}
 if(change==='writable')fs.chmodSync(f.env,0o666)
 if(change==='recovery')recovery(f.journal)
 assert.throws(()=>verifyBackendEntries({folio:entry},f.deploy,f.run,f.options))
})


test('every default capture and verification crosses the privileged read boundary without changing baseline ownership', t => {
 const f=fixture(t),expected=f.capture(),calls=[]
 const run=(cmd,args)=>{
  if(cmd==='sudo' && args[0]==='node'){
   calls.push(args)
   assert.ok(args[1].endsWith('/folio-runtime-fence.mjs'))
   assert.deepEqual(args.slice(2,5),['capture',f.root,f.commit])
   assert.deepEqual(JSON.parse(args[5]),f.config)
   return JSON.stringify(expected.readModelFence)
  }
  return f.run(cmd,args)
 }
 // Regular controller cannot assume it owns or can traverse root-only state.
 assert.deepEqual(captureBackend(f.root,'folio',f.commit,f.config,run),expected)
 verifyBackendEntries({folio:expected},f.deploy,run)
 assert.equal(calls.length,2)
 assert.ok(!JSON.stringify(calls).includes(f.live.env))
})


test('Linux non-owner reads root-only fence through the real privileged CLI', {
 skip: process.platform !== 'linux' || process.env.TRADA_PROTOCOL_PRIVILEGE_FIXTURE !== '1',
}, t => {
 assert.notEqual(process.getuid(),0,'Run controller as an ordinary CI user')
 let cleanup
 const f=fixture({after:fn=>{cleanup=fn}}),expected=f.capture(),state=path.dirname(f.journal),temporary=path.dirname(state),bin=path.join(temporary,'bin')
 fs.chmodSync(temporary,0o755);fs.mkdirSync(bin)
 f.save(f.config.envFile,'TRADA_INTERNAL_TOKEN=private-fixture-never-printed\n')
 f.save(path.join(f.root,'backend/apps/folio/package.json'),'{"type":"module"}')
 f.save(path.join(f.root,'backend/apps/folio/dist-server/server/feishuClient.js'),'export const loadFeishuConfig=()=>({})')
 f.save(path.join(f.root,'backend/apps/folio/dist-server/server/feishuReadClient.js'),`export const feishuSourceIdentity=()=>${JSON.stringify(f.live.source)}`)
 const props={DropInPaths:f.drop,ExecStart:'/usr/bin/npm --workspace ./backend/apps/folio run start'}
 f.save(path.join(bin,'systemctl'),`#!/usr/bin/env node\nconst values=${JSON.stringify(props)}; console.log(values[process.argv.find(x=>x.startsWith('--property=')).slice(11)] ?? '')\n`)
 fs.chmodSync(path.join(bin,'systemctl'),0o755)
 const rootPaths=[state,path.dirname(f.backup),f.unit,path.dirname(f.drop)]
 t.after(()=>{execFileSync('sudo',['chown','-R',`${process.getuid()}:${process.getgid()}`,...rootPaths]);cleanup()})
 execFileSync('sudo',['chown','-R','0:0',...rootPaths])
 execFileSync('sudo',['chmod','700',state,path.dirname(f.backup)])
 execFileSync('sudo',['chmod','600',f.env,f.journal,f.backup])
 assert.throws(()=>fs.readFileSync(f.journal),{code:'EACCES'})
 const run=(cmd,args)=>{
  if(cmd==='sudo' && args[0]==='node')return execFileSync('sudo',['env',`PATH=${bin}:${process.env.PATH}`,process.execPath,...args.slice(1)],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim()
  return f.run(cmd,args)
 }
 const entry=captureBackend(f.root,'folio',f.commit,f.config,run)
 assert.deepEqual(entry.readModelFence,expected.readModelFence)
 assert.ok(!JSON.stringify(entry).includes('private-fixture-never-printed'))
 const baseline=path.join(temporary,'baseline.json');fs.writeFileSync(baseline,JSON.stringify(entry),{mode:0o600})
 assert.equal(fs.statSync(baseline).uid,process.getuid())
 assert.equal(fs.statSync(baseline).mode&0o777,0o600)
 execFileSync('sudo',['chmod','666',f.env])
 assert.throws(()=>captureBackend(f.root,'folio',f.commit,f.config,run), error=>{
  assert.match(error.stderr.toString(),/^Folio privileged runtime fence verification failed\n$/)
  assert.ok(!error.stdout.toString().includes('private-fixture-never-printed'))
  return true
 })
})

test('primary runtime fence is captured and verified using its durable mode', t => {
 const f=fixture(t,'primary')
 const captured=f.capture()
 assert.ok(captured.readModelFence)
 verifyBackendEntries({folio:captured},f.deploy,f.run,f.options)
 f.save(f.env,fs.readFileSync(f.env,'utf8').replace('FOLIO_RUNTIME_MODE=primary','FOLIO_RUNTIME_MODE=read-model'))
 assert.throws(()=>f.capture(),/runtime environment drift/)
})

test('scoped Folio release binds the actual startup directory and can restore the original fence', t => {
 const f=fixture(t,'primary')
 const original=f.capture()
 const previous=original.readModelFence.journalBinding
 const next=path.join(f.deploy,'releases','scoped')
 const commit='c'.repeat(40)
 const snapshot=path.join(f.root,'previous-journal.json')
 const backup=path.join(f.deploy,'backups','scoped','backup-manifest.json')
 f.save(snapshot,fs.readFileSync(f.journal))
 f.save(backup,'verified scoped backup')
 for(const file of ['package.json','package-lock.json','backend/apps/folio/package.json','backend/apps/folio/dist-server/server/index.js','trada/tooling/scripts/ops/folio-read-model-cutover.mjs']) {
  f.save(path.join(next,file),fs.readFileSync(path.join(f.root,file)))
 }
 f.save(path.join(next,'.trada-release.json'),JSON.stringify({source:{commit,dirty:false}}))
 const start=(directory)=>execFileSync(process.execPath,[f.installed,'assert-start','--journal',f.journal,'--mode','primary','--database',f.config.sqlitePath,'--source',f.live.source],{cwd:directory,stdio:'pipe'})
 assert.throws(()=>start(next), /Actual release identity mismatch/)
 assert.throws(()=>rebindScopedRelease(f.journal,{...previous,commit:'d'.repeat(40)},next,hash(fs.readFileSync(backup))),/Invalid scoped/)
 rebindScopedRelease(f.journal,previous,next,hash(fs.readFileSync(backup)))
 assert.throws(()=>start(f.root), /Actual release identity mismatch/)
 assert.doesNotThrow(()=>start(next))
 f.save(f.unit,fs.readFileSync(f.unit,'utf8').replace(f.root,next))
 f.live.cwd=next
 const scoped=captureBackend(next,'folio',commit,f.config,f.run,f.options)
 assert.equal(scoped.readModelFence.journalBinding.releasePath,next)
 verifyBackendEntries({folio:scoped},f.deploy,f.run,f.options)
 const full=path.join(f.deploy,'releases','full')
 const fullCommit='e'.repeat(40)
 f.save(path.join(full,'.trada-release.json'),JSON.stringify({source:{commit:fullCommit,dirty:false}}))
 const afterScoped=path.join(f.root,'full-upgrade-journal.json')
 f.save(afterScoped,fs.readFileSync(f.journal))
 prepareNext(afterScoped,{...previous,previousRelease:f.root,releasePath:full,commit:fullCommit},commit)
 assert.equal(readJournal(afterScoped).previousRelease,f.root)
 assert.equal(readJournal(afterScoped).scopedBackup,undefined)
 restoreScopedRelease(f.journal,snapshot,next)
 assert.deepEqual(readJournal(f.journal),readJournal(snapshot))
 assert.throws(()=>start(next), /Actual release identity mismatch/)
 assert.doesNotThrow(()=>start(f.root))
 f.save(f.unit,fs.readFileSync(f.unit,'utf8').replace(next,f.root))
 f.live.cwd=f.root
 verifyBackendEntries({folio:original},f.deploy,f.run,f.options)
})

test('persistent fence accepts direct node ExecStart and rejects mismatch between unit and loaded executable', t => {
  const f = fixture(t, 'primary')
  const directExec = 'ExecStart=/usr/bin/node ./backend/apps/folio/dist-server/server/index.js'
  f.save(f.unit, fs.readFileSync(f.unit, 'utf8').replace('ExecStart=/usr/bin/npm --workspace ./backend/apps/folio run start', directExec))
  assert.throws(() => f.capture(), /loaded executable drift/)
  const directRun = (cmd, args) => {
    if (cmd === 'sudo' && args[0] === 'systemctl' && args.includes('--property=ExecStart')) {
      return '{ path=/usr/bin/node ; argv[]=/usr/bin/node ./backend/apps/folio/dist-server/server/index.js ; }'
    }
    return f.run(cmd, args)
  }
  const entry = captureBackend(f.root, 'folio', f.commit, f.config, directRun, f.options)
  verifyBackendEntries({ folio: entry }, f.deploy, directRun, f.options)
})
