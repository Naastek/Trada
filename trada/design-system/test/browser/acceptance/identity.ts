import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { repoRoot } from './runtime.mjs'
import { createPlatformDesignModeFetch } from '../../../../../frontend/apps/platform/src/designMode.ts'
import { createFormDeskDesignModeFetch } from '../../../../../frontend/apps/formdesk/src/designMode.ts'
import { createStokaDesignModeFetch } from '../../../../../frontend/apps/stoka/src/designMode.ts'
import { createSealDesignModeFetch } from '../../../../../frontend/apps/seal/src/designMode.ts'
import { createExpensesDesignModeFetch } from '../../../../../frontend/apps/expenses/src/designMode.ts'
const modules=['formdesk','stoka','seal','expenses','richer','calculator','folio','buttercheck','label']
const actor={authUserId:'identity-qa',username:'identity-qa',displayName:'身份入口验收',isPlatformAdmin:false,role:'sales',canEdit:false}
const account={...actor,id:actor.authUserId,status:'active',mustChangePassword:false,platformRoleLabel:'验收账号',grants:modules.map(moduleKey=>({moduleKey,enabled:true}))}
const preview=(active:boolean)=>({actor:{accountId:active?'identity-admin':actor.authUserId,username:actor.username,displayName:actor.displayName},canStart:false,invalid:false,context:active?{id:'identity-preview',actor:{accountId:'identity-admin',username:'identity-admin',displayName:'验收管理员',isPlatformAdmin:true},target:{accountId:'identity-target',username:'identity-target',displayName:'验收目标用户'},readOnly:true,expiresAt:new Date(Date.now()+600000).toISOString()}:null,accounts:[],modules})
const status={enabled:true,connections:[{module:'seal',connectionId:'qa-seal',tenantKey:'qa-tenant',name:'合成验收组织',enabled:true}],identities:[]}
const richBoot={actor,capabilities:{},businessPortfolios:[],currencies:['CNY'],taxBasisRequired:true}
const rich={bootstrap:richBoot,profiles:{profiles:[]},'customer-groups':{customerGroups:[]},'business-portfolios':{businessPortfolios:[]},parties:{parties:[]},categories:{categories:[]},'own-entities':{ownEntities:[]},products:{products:[]},'trade-deals':{tradeDeals:[]},'legal-contracts':{legalContracts:[]},'contract-links':{contractLinks:[]},'other-costs':{otherCosts:[]},executions:{executions:[]},'freight-orders':{freightOrders:[]},'settlement-periods':{settlementPeriods:[]},documents:{documents:[]},'reporting/summary':{summary:{portfolio:[],fullCyclePortfolio:[],marginTrend:[]}},'input-drafts':{drafts:[]}}
const folioBoot={actor,masterDataMode:'read-model',catalogs:[['groups','往来集团','集团名称'],['entities','往来单位','主体名称'],['products','产品','产品名称'],['skus','规格','规格名称'],['locations','地点','地点名称']].map(([key,label,nameField])=>({key,label,nameField,fields:[{name:nameField,type:'text'}]})),records:[],sync:{configured:false,running:false,lastRun:null,counts:{},conflicts:[]}}
const factories={platform:createPlatformDesignModeFetch,formdesk:createFormDeskDesignModeFetch,stoka:createStokaDesignModeFetch,seal:createSealDesignModeFetch,expenses:createExpensesDesignModeFetch}

const emptyRiskCounts = { missing: 0, plan_risk: 0, critical: 0, risk: 0 }
const emptyRiskTargets = { missing: null, plan_risk: null, critical: null, risk: null }
const emptyHiddenKeys = Object.fromEntries(
 ['customers', 'serviceCompanies', 'upstreamCompanies', 'products', 'contracts', 'warehouses'].map(key => [key, []]),
)
export async function replay(run: any) {
 const manifest=JSON.parse(await readFile(resolve(repoRoot,'trada/foundation/shared/src/app-manifest.json'),'utf8'))
 const all=manifest.apps.filter(entry=>entry.runtimeEnabled&&entry.frontend)
 const requested=run.options.apps?.split(',')
 if(requested)assert.ok(requested.every(key=>all.some(entry=>entry.key===key)),'Unknown App key')
 const apps=all.filter(entry=>!requested||requested.includes(entry.key))
 const suite={suite:'identity',expectedCases:apps.length*4,limitations:[
  'All APIs are synthetic. No real login, OAuth, backend RBAC, account switching, binding/revoke write, or live deployment proof.',
  'Seal initial bootstrap has existing first-bind choices already skipped; the original pending state blocks navigation in a pre-existing modal.',
  'Calculator queries receive synthetic 503, and Buttercheck expiry DELETE receives synthetic 405. This is identity entry coverage, not full business-workbench acceptance.',
  'Chromium only, widths 1366/390, reduced motion; no physical touch device or additional browser.',
 ]}
 run.report.suites.push(suite)
 const platform = await run.startVite('platform')
 const previousWindow=globalThis.window
 Object.assign(globalThis,{window:{location:{search:''}}})
 try {
 for(const entry of apps){
  const app=entry.frontend.workspace.split('/').at(-1)
  const service=app==='platform'?platform:await run.startVite(app)
  try {
  for(const width of [1366,390])for(const isPreview of [false,true]){
   await run.runCase({suite:'identity',app:entry.key,width,reducedMotion:'reduce',preview:isPreview},async(context,result)=>{
    result.apiCalls=[]
    const fixtureFetch=factories[app]?.();let failIdentity=false
    await run.guard(context,[service.origin,platform.origin],result,async(route,url)=>{
     const req=route.request(),path=url.pathname,key=`${req.method()} ${path}`
     result.apiCalls.push({method:req.method(),path})
     const fulfill=async(body:any,statusCode=200)=>{await route.fulfill({status:statusCode,json:body});return true}
     const expectedError=(statusCode:number)=>result.expectedSyntheticErrors.push({request:key,status:statusCode})
     if(req.method()==='GET'&&path.endsWith('/passauth/readonly-preview'))return fulfill(preview(isPreview))
     if(req.method()==='GET'&&path.endsWith('/auth/me'))return fulfill({account})
     if(req.method()==='GET'&&path.endsWith('/auth/preferences/theme'))return fulfill({theme:'turquoise',revision:0})
     if(req.method()==='GET'&&path.endsWith('/passauth/feishu-identities'))return failIdentity?fulfill({message:'synthetic expired session'},401):fulfill(status)
     if(req.method()==='GET'&&path.endsWith('/identity-connections'))return fulfill({enabled:true,connections:path.startsWith('/trada/seal/') ? [{...status.connections[0],selfBindAllowed:true}] : []})
     if(req.method()!=='GET'){
      if(app==='buttercheck'&&path==='/trada/buttercheck/api/session/start'&&req.method()==='POST')return fulfill({actor,tasks:[],sessionGeneration:1})
      if(app==='buttercheck'&&path==='/trada/buttercheck/api/session'&&req.method()==='DELETE'&&failIdentity){expectedError(405);return fulfill({message:'No real session cleanup in synthetic acceptance'},405)}
      if(app==='calculator'&&path==='/trada/calculator/api/calculate'&&req.method()==='POST'){expectedError(503);return fulfill({message:'Synthetic calculator query disabled outside identity scope'},503)}
      return false
     }
     if(app==='richer'&&path.startsWith('/trada/richer/api/')){const suffix=path.slice('/trada/richer/api/'.length);if(suffix in rich)return fulfill(rich[suffix])}
     if(app==='calculator'&&path==='/trada/calculator/api/bootstrap')return fulfill({actor,calculations:[]})
     if(app==='buttercheck'&&path==='/trada/buttercheck/api/bootstrap')return fulfill({actor,tasks:[],sessionGeneration:1})
     if(app==='label'){
      if(path==='/trada/label/api/bootstrap')return fulfill({actor})
      if(path==='/trada/label/api/template')return fulfill({template:null,version:0})
      if(path==='/trada/label/api/catalog')return fulfill({entities:[],contacts:[]})
     }
     if(app==='folio'){
      if(path==='/trada/folio/api/bootstrap')return fulfill(folioBoot)
      if(path==='/trada/folio/api/tasks/counts')return fulfill({counts:{pending:0,unread:0}})
      if(path==='/trada/folio/api/deletion-notices')return fulfill({notices:[],canRestore:false})
      if(path==='/trada/folio/api/projection')return fulfill({configured:false,running:false,lastRun:null,conflicts:[]})
     }
     if(path==='/trada/folio/api/deletion-notices')return fulfill({notices:[],canRestore:false})
     if(['/trada/formdesk/api/folio-catalog','/trada/formdesk/api/draft-customer-catalog'].includes(path))return fulfill({records:[],boundRecordIds:[],bindings:[]})
     if(['/trada/stoka/api/folio-intake','/trada/richer/api/folio-intake'].includes(path))return fulfill({records:[]})
     if(path==='/trada/expenses/api/feishu/targets')return fulfill({targets:[],defaultConnectionId:'',defaultConnectionResolution:'none'})
     if(path==='/trada/formdesk/api/master-data-preferences')return fulfill({hiddenKeys:emptyHiddenKeys})
     if(path==='/trada/stoka/api/inspection/risk-badges')return fulfill({counts:emptyRiskCounts,firstTargets:emptyRiskTargets,incomplete:true})
     if(path==='/trada/stoka/api/data-events'){
      await route.fulfill({status:200,contentType:'text/event-stream',body:'retry: 60000\n\n'});return true
     }
     if(fixtureFetch){
      let response=await fixtureFetch(req.url(),{method:req.method()})
      if(app==='seal'&&path.endsWith('/bootstrap')&&response.ok){const body=await response.json();body.feishuBindings=body.feishuBindings.map(binding=>({...binding,status:'skipped'}));response=new Response(JSON.stringify(body),{headers:{'content-type':'application/json'}})}
      if(!response.ok)return false
      await route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:Buffer.from(await response.arrayBuffer())});return true
     }
     return false
    })
    const page=await context.newPage()
    const path=app==='richer'?'/?view=masterData&subview=products':app==='folio'?'/?view=groups':'/'
    await page.goto(`${service.origin}${path}`,{waitUntil:'networkidle'});await run.environment(page,result)
    if(isPreview){
     await page.getByRole('region',{name:'只读模拟状态'}).waitFor()
     if(width===390)await page.locator('.mobile-menu-toggle').click()
     else if(await page.getByRole('button',{name:'用户菜单',exact:true}).count())await page.getByRole('button',{name:'用户菜单',exact:true}).click()
     assert.equal(await page.getByRole('menuitem',{name:'飞书设置',exact:true}).count(),0)
     assert.equal(await page.getByRole('button',{name:'飞书设置',exact:true}).count(),0)
     assert.equal(result.apiCalls.filter(c=>c.path.includes('feishu-identities')||c.path.endsWith('/identity-connections')).length,0)
     result.checks.push('actual-readonly-preview-hides-identity-actions-and-requests')
     await run.capture(page, `identity-${entry.key}-${width}-preview`)
    }else{
     if(width===390)await page.locator('.mobile-menu-toggle').click();else await page.getByRole('button',{name:'用户菜单',exact:true}).click()
     const entryButton = page.getByRole(width===390?'button':'menuitem',{name:'飞书设置',exact:true})
     let settings = page
     if(app==='platform') {
      await entryButton.click()
     } else {
      // Serve the real PassAuth page from its own local Vite server.
      await context.route(`${service.origin}/trada/passauth/?*`, async route => {
       const url = new URL(route.request().url())
       assert.equal(url.searchParams.get('view'),'feishu')
       assert.equal(url.searchParams.get('integration'),'personal')
       await route.fulfill({status:302,headers:{location:`${platform.origin}/${url.search}`}})
      })
      const opened = context.waitForEvent('page')
      await entryButton.click()
      settings = await opened
     }
     await settings.getByRole('button',{name:'绑定飞书账号',exact:true}).waitFor()
     assert.equal(await settings.getByRole('dialog',{name:'飞书设置',exact:true}).count(),0)
     result.checks.push('actual-app-identity-entry-opens-personal-settings')
     await run.capture(settings, `identity-${entry.key}-${width}-settings`)
     failIdentity=true
     await settings.reload()
     await settings.getByRole('dialog',{name:'登录已过期',exact:true}).waitFor()
     assert.equal(await settings.getByRole('button',{name:'绑定飞书账号',exact:true}).count(),0)
     await run.capture(settings, `identity-${entry.key}-${width}-401`)
     result.checks.push('identity-401-raises-passauth-session-gate')
    }

   })
  }
  }finally{if(service!==platform) await service.close()}
 }
 }finally{await platform.close();if(previousWindow===undefined)Reflect.deleteProperty(globalThis,'window');else globalThis.window=previousWindow}
 assert.equal(run.report.cases.filter(result=>result.suite==='identity').length,suite.expectedCases)
}
