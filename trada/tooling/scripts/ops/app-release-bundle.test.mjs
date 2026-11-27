import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync,realpathSync,mkdirSync,writeFileSync,readFileSync,rmSync,symlinkSync,cpSync,chmodSync,existsSync } from 'node:fs'
import os from 'node:os'
import { execFileSync,spawnSync } from 'node:child_process'
import { buildFrontends } from './frontend-release-build.mjs'
import path from 'node:path'
import test from 'node:test'
import { createAppBundle,validateAppBundle,importAppBundle,importRequestedAppBundle,buildAppBundle,frontendBuildConfiguration,productionFrontendEnvironment } from './app-release-bundle.mjs'

const sha='a'.repeat(40)
const hash=bytes=>createHash('sha256').update(bytes).digest('hex')
function fixture(t) {
 const temporary=realpathSync(mkdtempSync(path.join(os.tmpdir(),'trada-app-bundle-')))
 t.after(()=>rmSync(temporary,{recursive:true,force:true}))
 const root=path.join(temporary,'source'),output=path.join(temporary,'bundle'),consumer=path.join(temporary,'consumer')
 mkdirSync(path.join(root,'trada/foundation/shared/src'),{recursive:true})
 mkdirSync(path.join(root,'frontend/apps/calculator/dist'),{recursive:true})
 writeFileSync(path.join(root,'package-lock.json'),'{}')
 writeFileSync(path.join(root,'.trada-source.json'),JSON.stringify({schemaVersion:1,commit:sha,files:{'package-lock.json':'100644:'+'1'.repeat(40)},nginxHash:'sha256:'+'f'.repeat(64)}))
 writeFileSync(path.join(root,'.trada-release.json'),JSON.stringify({source:{commit:sha,dirty:false}}))
 writeFileSync(path.join(root,'trada/foundation/shared/src/app-manifest.json'),JSON.stringify({apps:[{key:'calculator',runtimeEnabled:true,apiBasePath:'/trada/calculator/api',frontend:{workspace:'frontend/apps/calculator'}}]}))
 writeFileSync(path.join(root,'frontend/apps/calculator/dist/index.html'),'<html>calculator</html>')
 writeFileSync(path.join(root,'frontend/apps/calculator/dist/release-metadata.json'),JSON.stringify({source:{commit:sha,dirty:false},app:{key:'calculator'}}))
 cpSync(root,consumer,{recursive:true});rmSync(path.join(consumer,'frontend/apps/calculator/dist'),{recursive:true})
 return {root,output,consumer}
}

test('same-SHA frontend bundle imports exact verified bytes without rebuilding',t=>{
 const f=fixture(t),proof=createAppBundle(f.root,['calculator'],f.output,sha,{configuration:frontendBuildConfiguration(f.root,['calculator'])})
 const plan={mode:'frontend',apps:['calculator']}
 assert.equal(validateAppBundle(f.output,f.consumer,sha,proof.manifestSha256,plan).sourceCommit,sha)
 const cli=spawnSync(process.execPath,[new URL('./app-release-bundle.mjs',import.meta.url).pathname,'validate',f.output,f.consumer,sha,proof.manifestSha256],{encoding:'utf8'})
 assert.equal(cli.status,0,cli.stderr)
 assert.equal(JSON.parse(cli.stdout).sourceCommit,sha)
 const extra=spawnSync(process.execPath,[new URL('./app-release-bundle.mjs',import.meta.url).pathname,'build',f.root,'calculator',f.output+'-unexpected',sha,'--dry-run'],{encoding:'utf8'})
 assert.notEqual(extra.status,0);assert.equal(existsSync(f.output+'-unexpected'),false)
 assert.deepEqual(importAppBundle(f.output,f.consumer,sha,proof.manifestSha256,plan),['calculator'])
 assert.equal(readFileSync(path.join(f.consumer,'frontend/apps/calculator/dist/index.html'),'utf8'),'<html>calculator</html>')
 assert.throws(()=>importAppBundle(f.output,f.consumer,sha,proof.manifestSha256,plan),/already exists/)
})

test('frontend build entry imports a requested bundle without npm builds',async t=>{
 const f=fixture(t),proof=createAppBundle(f.root,['calculator'],f.output,sha,{configuration:frontendBuildConfiguration(f.root,['calculator'])})
 cpSync(f.output,path.join(f.consumer,'.trada-apps'),{recursive:true})
 writeFileSync(path.join(f.consumer,'.trada-apps-request.json'),JSON.stringify({schemaVersion:1,sourceCommit:sha,manifestSha256:proof.manifestSha256}))
 await buildFrontends(f.consumer,['calculator'])
 assert.equal(readFileSync(path.join(f.consumer,'frontend/apps/calculator/dist/index.html'),'utf8'),'<html>calculator</html>')
})

test('bundle refuses changed bytes, extra payload, wrong digest/SHA/scope/environment and links',t=>{
 const f=fixture(t),proof=createAppBundle(f.root,['calculator'],f.output,sha,{configuration:frontendBuildConfiguration(f.root,['calculator'])})
 const validate=()=>validateAppBundle(f.output,f.consumer,sha,proof.manifestSha256)
 assert.throws(()=>validateAppBundle(f.output,f.consumer,sha,'0'.repeat(64)),/digest mismatch/)
 assert.throws(()=>validateAppBundle(f.output,f.consumer,'b'.repeat(40),proof.manifestSha256),/confirmed commit|mismatch/)
 assert.throws(()=>validateAppBundle(f.output,f.consumer,sha,proof.manifestSha256,{mode:'frontend',apps:['calculator','seal']}),/scope/)
 const file=path.join(f.output,'frontends/calculator/index.html')
 writeFileSync(file,'corrupt');assert.throws(validate,/bytes or payload/);writeFileSync(file,'<html>calculator</html>')
 const extra=path.join(f.output,'extra.txt');writeFileSync(extra,'extra');assert.throws(validate,/bytes or payload/);rmSync(extra)
 symlinkSync(file,extra);assert.throws(validate,/symbolic link/);rmSync(extra)
 const manifest=JSON.parse(readFileSync(path.join(f.output,'manifest.json')));manifest.buildEnvironment.node='v18.0.0'
 const bytes=JSON.stringify(manifest);writeFileSync(path.join(f.output,'manifest.json'),bytes)
 assert.throws(()=>validateAppBundle(f.output,f.consumer,sha,hash(bytes)),/environment/)
})

test('explicit invalid requests never silently fall back and dirty/development builds cannot become bundles',t=>{
 const f=fixture(t)
 writeFileSync(path.join(f.root,'frontend/apps/calculator/dist/release-metadata.json'),JSON.stringify({source:{commit:sha,dirty:true},app:{key:'calculator'}}))
 assert.throws(()=>createAppBundle(f.root,['calculator'],f.output,sha,{configuration:frontendBuildConfiguration(f.root,['calculator'])}),/identity/)
 writeFileSync(path.join(f.consumer,'.trada-apps-request.json'),JSON.stringify({schemaVersion:1,sourceCommit:sha,manifestSha256:'0'.repeat(64)}))
 assert.throws(()=>importRequestedAppBundle(f.consumer,{mode:'frontend',apps:['calculator']}))
 assert.equal(importRequestedAppBundle(f.root,{mode:'frontend',apps:['calculator']}),false)
})


test('production configuration overrides staging dotenv and ambient frontend variables',t=>{
 const f=fixture(t),config=frontendBuildConfiguration(f.root,['calculator'])
 const env=productionFrontendEnvironment(config,'calculator',sha,{PATH:process.env.PATH,VITE_API_BASE_PATH:'/api',VITE_DESIGN_MODE:'true',VITE_STOKA_WEB_ORIGIN:'https://stage.invalid'})
 assert.equal(env.VITE_API_BASE_PATH,'/trada/calculator/api');assert.equal(env.VITE_DESIGN_MODE,'false');assert.equal(env.VITE_STOKA_WEB_ORIGIN,'');assert.equal(env.NODE_ENV,'production')
 assert.throws(()=>createAppBundle(f.root,['calculator'],f.output,sha),/controlled production/)
})


test('real Vite compilation uses canonical API/config despite ignored dotenv and ambient overrides',t=>{
 const f=fixture(t),app=path.join(f.root,'frontend/apps/calculator')
 writeFileSync(path.join(app,'.env.production'),'VITE_API_BASE_PATH=/api\nVITE_DESIGN_MODE=true\n')
 writeFileSync(path.join(app,'index.html'),'<script type="module" src="/entry.js"></script>')
 writeFileSync(path.join(app,'entry.js'),'document.body.textContent=JSON.stringify([import.meta.env.VITE_API_BASE_PATH,import.meta.env.VITE_DESIGN_MODE])')
 const env=productionFrontendEnvironment(frontendBuildConfiguration(f.root,['calculator']),'calculator',sha,{...process.env,VITE_API_BASE_PATH:'/stage-api',VITE_DESIGN_MODE:'true'})
 execFileSync(process.execPath,[path.resolve('node_modules/vite/bin/vite.js'),'build','--mode','production'],{cwd:app,env,stdio:'pipe'})
 const index=readFileSync(path.join(app,'dist/index.html'),'utf8')
 const asset=index.match(/src="([^"]+\.js)"/)[1]
 const js=readFileSync(path.join(app,'dist',asset.replace(/^\//,'')),'utf8')
 assert.ok(js.includes('/trada/calculator/api'),js)
 assert.ok(!js.includes('/stage-api'),js)
 assert.ok(!js.includes('"true"'),js)
})

test('controlled bundle builder completes real npm workspace installation and Vite compilation',async t=>{
 const f=fixture(t),app=path.join(f.root,'frontend/apps/calculator')
 writeFileSync(path.join(f.root,'package.json'),JSON.stringify({name:'bundle-fixture',private:true,workspaces:['trada/foundation/*','trada/design-system','frontend/apps/*']}))
 for(const [workspace,name]of [['trada/foundation/shared','@trada/shared'],['trada/foundation/contracts','@trada/contracts'],['trada/design-system','@trada/ui']]){
  mkdirSync(path.join(f.root,workspace),{recursive:true});writeFileSync(path.join(f.root,workspace,'package.json'),JSON.stringify({name,version:'1.0.0',scripts:{build:'node -e "process.exit(0)"'}}))
 }
 const vite=JSON.stringify(path.resolve('node_modules/vite/bin/vite.js'))
 writeFileSync(path.join(app,'package.json'),JSON.stringify({name:'calculator-fixture',version:'1.0.0',type:'module',scripts:{'build:workspace':`node ${vite} build && node metadata.mjs`}}))
 writeFileSync(path.join(app,'metadata.mjs'),`import{writeFileSync}from'node:fs';writeFileSync('dist/release-metadata.json',JSON.stringify({source:{commit:process.env.TRADA_RELEASE_COMMIT,dirty:false},app:{key:'calculator'}}))`)
 writeFileSync(path.join(app,'index.html'),'<script type="module" src="/entry.js"></script>')
 writeFileSync(path.join(app,'entry.js'),'document.body.textContent=import.meta.env.VITE_API_BASE_PATH')
 writeFileSync(path.join(app,'.env.production'),'VITE_API_BASE_PATH=/api\n')
 mkdirSync(path.join(f.root,'trada/tooling/scripts'),{recursive:true});writeFileSync(path.join(f.root,'trada/tooling/scripts/verify-architecture.mjs'),'process.exit(0)')
 execFileSync('npm',['install','--package-lock-only','--ignore-scripts','--offline','--no-audit','--no-fund'],{cwd:f.root,stdio:'pipe'})
 writeFileSync(path.join(f.root,'trada/foundation/shared/src/app-manifest.json'),readFileSync('trada/foundation/shared/src/app-manifest.json'))
 const proof=await buildAppBundle(f.root,['calculator'],f.output,sha)
 const manifest=validateAppBundle(f.output,f.root,sha,proof.manifestSha256,{mode:'frontend',apps:['calculator']})
 assert.equal(manifest.buildConfiguration.apiBasePaths.calculator,'/trada/calculator/api')
 const html=readFileSync(path.join(f.output,'frontends/calculator/index.html'),'utf8'),asset=html.match(/src="([^"]+\.js)"/)[1]
 assert.ok(readFileSync(path.join(f.output,'frontends/calculator',asset.replace(/^\//,'')),'utf8').includes('/trada/calculator/api'))
})

test('passauth prebuilt frontend bundle packages, validates, and imports dist-selector alongside dist',t=>{
 const temporary=realpathSync(mkdtempSync(path.join(os.tmpdir(),'trada-passauth-bundle-')))
 t.after(()=>rmSync(temporary,{recursive:true,force:true}))
 const root=path.join(temporary,'source'),output=path.join(temporary,'bundle'),consumer=path.join(temporary,'consumer')
 mkdirSync(path.join(root,'trada/foundation/shared/src'),{recursive:true})
 mkdirSync(path.join(root,'frontend/apps/platform/dist'),{recursive:true})
 mkdirSync(path.join(root,'frontend/apps/platform/dist-selector'),{recursive:true})
 writeFileSync(path.join(root,'package-lock.json'),'{}')
 writeFileSync(path.join(root,'.trada-source.json'),JSON.stringify({schemaVersion:1,commit:sha,files:{'package-lock.json':'100644:'+'1'.repeat(40)},nginxHash:'sha256:'+'f'.repeat(64)}))
 writeFileSync(path.join(root,'.trada-release.json'),JSON.stringify({source:{commit:sha,dirty:false}}))
 writeFileSync(path.join(root,'trada/foundation/shared/src/app-manifest.json'),JSON.stringify({apps:[{key:'passauth',runtimeEnabled:true,apiBasePath:'/trada/passauth/api',frontend:{workspace:'frontend/apps/platform'}}]}))
 writeFileSync(path.join(root,'frontend/apps/platform/dist/index.html'),'<html>passauth</html>')
 writeFileSync(path.join(root,'frontend/apps/platform/dist/release-metadata.json'),JSON.stringify({source:{commit:sha,dirty:false},app:{key:'passauth'}}))
 writeFileSync(path.join(root,'frontend/apps/platform/dist-selector/index.html'),'<html>selector</html>')
 writeFileSync(path.join(root,'frontend/apps/platform/dist-selector/install.js'),'selector install')
 cpSync(root,consumer,{recursive:true})
 rmSync(path.join(consumer,'frontend/apps/platform/dist'),{recursive:true})
 rmSync(path.join(consumer,'frontend/apps/platform/dist-selector'),{recursive:true})
 const proof=createAppBundle(root,['passauth'],output,sha,{configuration:frontendBuildConfiguration(root,['passauth'])})
 const plan={mode:'frontend',apps:['passauth']}
 assert.equal(validateAppBundle(output,consumer,sha,proof.manifestSha256,plan).sourceCommit,sha)
 assert.deepEqual(importAppBundle(output,consumer,sha,proof.manifestSha256,plan),['passauth'])
 assert.equal(readFileSync(path.join(consumer,'frontend/apps/platform/dist/index.html'),'utf8'),'<html>passauth</html>')
 assert.equal(readFileSync(path.join(consumer,'frontend/apps/platform/dist-selector/index.html'),'utf8'),'<html>selector</html>')
 assert.equal(readFileSync(path.join(consumer,'frontend/apps/platform/dist-selector/install.js'),'utf8'),'selector install')
 writeFileSync(path.join(output,'selector/install.js'),'tampered')
 assert.throws(()=>validateAppBundle(output,consumer,sha,proof.manifestSha256,plan),/bytes or payload/)
})
