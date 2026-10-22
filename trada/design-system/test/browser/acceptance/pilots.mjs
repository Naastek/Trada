import assert from 'node:assert/strict'
import { startFolioFixture } from './folio-fixture.ts'
const preview={actor:null,canStart:false,invalid:false,context:null,accounts:[],modules:[]}
const actor={authUserId:'qa-ds-reader',displayName:'QA 只读样例',username:'qa-ds-reader',role:'sales',isPlatformAdmin:false}
const richBoot={actor,capabilities:{},businessPortfolios:[],currencies:['CNY'],taxBasisRequired:true}
const endpoints={'bootstrap':richBoot,'profiles':{profiles:[]},'customer-groups':{customerGroups:[]},'business-portfolios':{businessPortfolios:[]},'parties':{parties:[]},'categories':{categories:[]},'own-entities':{ownEntities:[]},'products':{products:Array.from({length:45},(_,i)=>({id:`qa-product-${i+1}`,code:`QA-P${String(i+1).padStart(2,'0')}`,name:`QA 产品 ${i+1}`,specification:i===29?'长规格说明 A&B / 500 g × 12 袋':'500 g',categoryId:null,status:'active',createdAt:'',updatedAt:''}))},'trade-deals':{tradeDeals:[]},'legal-contracts':{legalContracts:[]},'contract-links':{contractLinks:[]},'other-costs':{otherCosts:[]},'executions':{executions:[]},'freight-orders':{freightOrders:[]},'settlement-periods':{settlementPeriods:[]},'documents':{documents:[]},'reporting/summary':{summary:{portfolio:[],fullCyclePortfolio:[],marginTrend:[]}},'input-drafts':{drafts:[]}}

export async function replay(run) {
 const fixture=await startFolioFixture(run)
 const folioService=await run.startVite('folio')
 const richerService=await run.startVite('richer', {'import.meta.env.VITE_FOLIO_WEB_ORIGIN':JSON.stringify(folioService.origin)})
 const response=await fetch(`${fixture.origin}/api/bootstrap`);assert.equal(response.ok,true)
 const folioBoot=await response.json(), product=folioBoot.records.find(record=>record.kind==='products');assert.ok(product)
 const suite={suite:'pilots',expectedCases:8,limitations:['Folio uses a synthetic SQLite/HTTP read model and authOverride; Richer uses explicit synthetic read contracts. No real login, OAuth or backend permission proof.','Four viewport/motion environments each exercise two App tasks; no physical device or additional browser.']}
 run.report.suites.push(suite)
 try {
 for(const width of [1366,390])for(const reducedMotion of ['no-preference','reduce'])for(const app of ['folio','richer']){
  await run.runCase({suite:'pilots',app,width,reducedMotion},async(context,result)=>{
   const caseId=`${width}-${reducedMotion}`
   let failBootstrap=false,denyBootstrap=false,emptyBootstrap=false,delayBootstrap=false
   await run.guard(context,[folioService.origin,richerService.origin],result,async(route,url)=>{
    const req=route.request(),path=url.pathname
    if(req.method()!=='GET')return false
    if(path==='/trada/passauth/api/passauth/readonly-preview'){await route.fulfill({json:preview});return true}
    if(path==='/trada/passauth/api/auth/me'){await route.fulfill({json:{account:{...actor,id:actor.authUserId,modules:['richer','folio'],mustChangePassword:false}}});return true}
    if(path==='/trada/folio/api/source'){await route.fulfill({json:{record:product,managedFields:[]}});return true}
    if(path.startsWith('/trada/richer/api/')){
     const key=path.slice('/trada/richer/api/'.length)
     if(key==='bootstrap'&&delayBootstrap)await new Promise(resolveDelay=>setTimeout(resolveDelay,350))
     if(key==='products'&&emptyBootstrap){await route.fulfill({json:{products:[]}});return true}
     if(key==='bootstrap'&&(failBootstrap||denyBootstrap)){await route.fulfill({status:denyBootstrap?403:503,json:{message:denyBootstrap?'QA 无权限':'QA 读取失败'}});return true}
     if(!(key in endpoints))return false
     await route.fulfill({json:endpoints[key]});return true
    }
    if(path.startsWith('/trada/folio/api/')){
     if(path.endsWith('/bootstrap')&&delayBootstrap)await new Promise(resolveDelay=>setTimeout(resolveDelay,350))
     if(path.endsWith('/bootstrap')&&emptyBootstrap){await route.fulfill({json:{...folioBoot,records:[]}});return true}
     if(path.endsWith('/bootstrap')&&(failBootstrap||denyBootstrap)){await route.fulfill({status:denyBootstrap?403:503,json:{message:denyBootstrap?'QA 无权限':'QA 读取失败'}});return true}
     const response=await route.fetch({url:`${fixture.origin}${path}${url.search}`,maxRedirects:0})
     if(response.status()>=300){result.unexpectedRequests.push(`Synthetic Folio GET ${path}: ${response.status()}`)}
     await route.fulfill({response});return true
    }
    return false
   })
   const page=await context.newPage()
   if(app==='folio'){
// Folio real app + isolated HTTP/SQLite fixture, PassAuth transport mocked.
 await page.goto(`${folioService.origin}/?view=groups`,{waitUntil:'networkidle'})
 await run.environment(page, result)
 const search=page.getByRole('searchbox',{name:'搜索往来集团'});await search.waitFor()
 assert.equal(await page.getByRole('button',{name:'新增',exact:true}).count(),0)
 await search.fill('QA-NOT-FOUND');await page.getByText('没有匹配的资料。',{exact:true}).waitFor()
 await page.getByRole('button',{name:'清除搜索往来集团'}).focus();await page.keyboard.press('Enter')
 assert.equal(await search.inputValue(),'');assert.equal(await search.evaluate(e=>document.activeElement===e),true);assert.equal(new URL(page.url()).searchParams.has('q'),false)
 await search.fill('QA-G30');await page.reload({waitUntil:'networkidle'});assert.equal(await search.inputValue(),'QA-G30')
 const row=page.locator('tr.folio-table__row').filter({hasText:'QA-G30'});await row.focus();await row.press('Enter')
 const dialog=page.getByRole('dialog',{name:'查看往来集团'});await dialog.waitFor()
 await page.goBack();await dialog.waitFor({state:'hidden'});assert.equal(await search.inputValue(),'QA-G30');await page.goForward();await dialog.waitFor()
 const motion=await dialog.evaluate(el=>({animation:getComputedStyle(el).animationName,duration:getComputedStyle(el).animationDuration,active:el.getAnimations().map(a=>a.effect?.getComputedTiming().duration)}))
 if(reducedMotion==='reduce')assert.equal(motion.animation,'none')
 await dialog.evaluate(el=>Promise.all(el.getAnimations({subtree:true}).filter(a=>a.effect?.getComputedTiming().iterations!==Infinity).map(a=>a.finished.catch(()=>{}))))
 await run.capture(page, `pilot-${caseId}-folio-detail`)
 await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});assert.equal(await row.evaluate(el=>document.activeElement===el),true)
 await page.getByRole('button',{name:'清除搜索往来集团'}).click()
 await row.scrollIntoViewIfNeeded();await row.focus();const before=await page.locator('.folio-table-wrap').evaluate(el=>({top:el.scrollTop,x:el.scrollLeft}))
 await row.press('Enter');await dialog.waitFor();await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});const after=await page.locator('.folio-table-wrap').evaluate(el=>({top:el.scrollTop,x:el.scrollLeft}));assert.deepEqual(after,before)
 await page.getByRole('combobox',{name:'筛选资料状态'}).click();await page.getByRole('option',{name:'停用',exact:true}).click();assert.equal(new URL(page.url()).searchParams.get('status'),'inactive');await page.getByText('没有匹配的资料。',{exact:true}).waitFor();assert.equal(await page.locator('tr.folio-table__row').count(),0);await page.getByRole('combobox',{name:'筛选资料状态'}).click();await page.getByRole('option',{name:'使用中',exact:true}).click();await page.locator('tr.folio-table__row').filter({hasText:'QA-G30'}).waitFor();assert.equal(await page.locator('tr.folio-table__row').count(),59)
 await page.getByRole('button',{name:'编号',exact:true}).click();assert.equal(new URL(page.url()).searchParams.get('sort'),'code');await page.reload({waitUntil:'networkidle'});assert.equal(await page.locator('tr.folio-table__row').count(),59)
 emptyBootstrap=true;await page.goto(`${folioService.origin}/?view=groups`,{waitUntil:'networkidle'});await page.getByText('暂无资料。',{exact:true}).waitFor();emptyBootstrap=false;delayBootstrap=true;await page.reload({waitUntil:'domcontentloaded'});await page.getByText(/正在加载/).waitFor();await search.waitFor();delayBootstrap=false
 const folioOverflow=await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1);assert.equal(folioOverflow,false)
 failBootstrap=true;await page.reload({waitUntil:'networkidle'});await page.getByText('资料加载失败，请重试。',{exact:true}).waitFor();failBootstrap=false;await page.getByRole('button',{name:'重试',exact:true}).click();await search.waitFor()
 denyBootstrap=true;await page.reload({waitUntil:'networkidle'});assert.equal(await search.count(),0);assert.match(await page.locator('body').innerText(),/权限|开通/);denyBootstrap=false

 result.motion=motion;result.folioScroll={before,after};result.folioOverflow=folioOverflow;result.checks.push('filter-empty-clear-focus','original-empty','slow-loading','status-sort','history-back-forward','URL-reload','row-detail-return','error-retry','403-no-list','no-write-entry','no-page-overflow')

   }else{
// Independent Richer list uses explicit synthetic read-only response contracts.
 await page.goto(`${richerService.origin}/?view=masterData&subview=products`,{waitUntil:'networkidle'})
 await run.environment(page, result)
 const richSearch=page.getByRole('searchbox',{name:'搜索产品信息'});await richSearch.waitFor()
 assert.equal(await page.getByRole('button',{name:'从 Folio 选用',exact:true}).count(),0)
 await richSearch.fill('QA-NOT-FOUND');await page.getByText('暂无产品信息',{exact:true}).waitFor();await page.getByRole('button',{name:'清除搜索产品信息'}).focus();await page.keyboard.press('Space')
 assert.equal(await richSearch.inputValue(),'');assert.equal(await richSearch.evaluate(e=>document.activeElement===e),true);assert.equal(new URL(page.url()).searchParams.has('masterSearch.products'),false)
 await richSearch.fill('QA-P30');await page.reload({waitUntil:'networkidle'});assert.equal(await richSearch.inputValue(),'QA-P30')
 const link=page.getByRole('link',{name:'在 Folio 管理',exact:true});await link.waitFor();await link.focus()
 const currentUrl=page.url();const [detail]=await Promise.all([context.waitForEvent('page'),link.press('Enter')]);await detail.waitForLoadState('networkidle');await detail.getByRole('dialog',{name:'查看产品'}).waitFor();await detail.getByRole('dialog').evaluate(el=>Promise.all(el.getAnimations({subtree:true}).filter(a=>a.effect?.getComputedTiming().iterations!==Infinity).map(a=>a.finished.catch(()=>{}))));await run.capture(detail, `pilot-${caseId}-richer-folio-detail`);await detail.close();await page.bringToFront()
 assert.equal(page.url(),currentUrl);assert.equal(await richSearch.inputValue(),'QA-P30');assert.equal(await link.evaluate(e=>document.activeElement===e),true)
 await run.capture(page, `pilot-${caseId}-richer-list`);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false)
 emptyBootstrap=true;await page.reload({waitUntil:'networkidle'});await page.getByText('暂无产品信息',{exact:true}).waitFor();emptyBootstrap=false;delayBootstrap=true;await page.reload({waitUntil:'domcontentloaded'});await page.getByText('正在加载 Richer…',{exact:true}).waitFor();await richSearch.waitFor();delayBootstrap=false
 failBootstrap=true;await page.reload({waitUntil:'networkidle'});await page.getByRole('button',{name:'重新加载',exact:true}).waitFor();failBootstrap=false;await page.getByRole('button',{name:'重新加载',exact:true}).click();await richSearch.waitFor()
 denyBootstrap=true;await page.reload({waitUntil:'networkidle'});assert.equal(await richSearch.count(),0);assert.match(await page.locator('body').innerText(),/权限|开通/);denyBootstrap=false

 result.checks.push('filter-empty-clear-focus','original-empty','slow-loading','URL-reload','Richer-Folio-tab-return','error-retry','403-no-list','no-write-entry','no-page-overflow')

   }
  })
 }
 }finally{await richerService.close();await folioService.close();await fixture.close()}
 assert.equal(run.report.cases.filter(item=>item.suite==='pilots').length,suite.expectedCases)
}
