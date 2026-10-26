import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { realpathSync,mkdtempSync,writeFileSync,rmSync,mkdirSync,symlinkSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import test from 'node:test'
import { createVerificationReceipt, reusableVerificationTask, reserveVerificationReport } from './verification-receipt.mjs'

test('explicit receipts bind commands, source, generated inputs and environment; builds/ops/DB never reuse',t=>{
 const root=realpathSync(mkdtempSync(path.join(os.tmpdir(),'trada-receipt-')))
 t.after(()=>rmSync(root,{recursive:true,force:true}))
 const git=(...args)=>execFileSync('git',args,{cwd:root,stdio:'ignore'})
 git('init','-q');writeFileSync(path.join(root,'.gitignore'),'dist/\n');writeFileSync(path.join(root,'source.ts'),'export const value=1');git('add','.')
 git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','-c','commit.gpgsign=false','-c','core.hooksPath=/dev/null','commit','-qm','fixture')
 const environment={node:'fixture',os:'fixture',arch:'fixture',flags:{}}
 const command=['npm',['--workspace','./frontend/apps/calculator','run','lint']]
 const first=createVerificationReceipt(root,{environment});const task=first.before(command,0);first.after(task,{status:0,signal:null,durationMs:1});const saved=first.finish(true)
 const next=options=>createVerificationReceipt(root,{environment,reuse:saved,...options}).before(command,0)
 assert.equal(next().reused,true)
 assert.equal(next({reuse:{...saved,ok:false}}).reused,false)
 assert.equal(next({environment:{...environment,node:'different'}}).reused,false)
 assert.equal(createVerificationReceipt(root,{environment,reuse:saved}).before(['npm',['--workspace','./frontend/apps/calculator','run','lint','--fix']],0).reused,false)
 mkdirSync(path.join(root,'dist'));writeFileSync(path.join(root,'dist/generated.js'),'changed')
 assert.equal(next().reused,false)
 rmSync(path.join(root,'dist'),{recursive:true});writeFileSync(path.join(root,'source.ts'),'export const value=2')
 assert.equal(next().reused,false)
 assert.throws(()=>first.after(task,{status:0,signal:null}),/source changed/)
 for(const command of [['npm',['run','verify:full']],['npm',['run','test:ops:prepared']],['npm',['--workspace','./backend/apps/calculator','run','test:run']],['npm',['--workspace','./frontend/apps/calculator','run','build:workspace']]]) assert.equal(reusableVerificationTask(command),false)
 const report=path.join(root,'private/result.json');reserveVerificationReport(report)({ok:true});assert.throws(()=>reserveVerificationReport(report),/EEXIST/)
 symlinkSync(path.join(root,'private'),path.join(root,'link'));assert.throws(()=>reserveVerificationReport(path.join(root,'link/new.json')),/symbolic-link/)
})
