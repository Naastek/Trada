#!/usr/bin/env node
import { createHash } from 'node:crypto'
import { cpSync,existsSync,lstatSync,mkdirSync,readFileSync,readdirSync,realpathSync,writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { validateInventory } from './frontend-release-plan.mjs'

const hash=bytes=>createHash('sha256').update(bytes).digest('hex')
const readJson=file=>JSON.parse(readFileSync(file,'utf8'))
const sourceDigest=inventory=>hash(JSON.stringify(Object.entries(inventory.files).sort(([a],[b])=>a.localeCompare(b))))

function tree(directory) {
  const files={}
  const visit=relative=>{
    const file=path.join(directory,relative)
    const stat=lstatSync(file)
    if(stat.isSymbolicLink()) throw new Error(`Bundle contains symbolic link: ${relative}`)
    if(stat.isDirectory()) {for(const name of readdirSync(file).sort()) visit(path.join(relative,name));return}
    if(!stat.isFile()) throw new Error(`Unsupported bundle file: ${relative}`)
    files[relative.split(path.sep).join('/')]=hash(readFileSync(file))
  }
  visit('')
  return files
}

function sourceIdentity(root,commit) {
  const inventory=validateInventory(readJson(path.join(root,'.trada-source.json')))
  const identity=readJson(path.join(root,'.trada-release.json'))
  if(!/^[a-f0-9]{40}$/.test(commit)||inventory.commit!==commit||identity.source?.commit!==commit||identity.source?.dirty!==false) throw new Error('Prebuilt App source must be a clean confirmed commit')
  return inventory
}

function frontendWorkspace(root,key) {
  const entry=readJson(path.join(root,'trada/foundation/shared/src/app-manifest.json')).apps.find(app=>app.key===key&&app.runtimeEnabled)
  if(!entry || !/^frontend\/apps\/[a-z0-9-]+$/.test(entry.frontend.workspace)) throw new Error(`Unknown frontend App: ${key}`)
  return entry.frontend.workspace
}

export function frontendBuildConfiguration(root,keys) {
  const manifest=readJson(path.join(root,'trada/foundation/shared/src/app-manifest.json'))
  return {mode:'production',designMode:false,apiBasePaths:Object.fromEntries([...keys].sort().map(key=>{
    frontendWorkspace(root,key)
    const app=manifest.apps.find(app=>app.key===key)
    if(typeof app.apiBasePath!=='string'||!app.apiBasePath.startsWith('/trada/')) throw new Error('Invalid production API path')
    return [key,app.apiBasePath]
  })),webOrigins:'same-origin'}
}

export function productionFrontendEnvironment(configuration,key,commit,environment=process.env) {
  const clean=Object.fromEntries(Object.entries(environment).filter(([name])=>!name.startsWith('VITE_')))
  return {...clean,NODE_ENV:'production',TRADA_RELEASE_COMMIT:commit,VITE_API_BASE_PATH:configuration.apiBasePaths[key],VITE_DESIGN_MODE:'false',...Object.fromEntries(['EXPENSES','FOLIO','FORMDESK','RICHER','SEAL','STOKA'].map(app=>['VITE_'+app+'_WEB_ORIGIN','']))}
}

export async function buildAppBundle(root,keys,output,commit) {
  sourceIdentity(root,commit)
  if(existsSync(path.join(root,'.trada-apps-request.json'))) throw new Error('A bundle producer must build from source')
  const configuration=frontendBuildConfiguration(root,keys)
  const {buildFrontends}=await import('./frontend-release-build.mjs')
  await buildFrontends(root,keys,{productionEnvironment:key=>productionFrontendEnvironment(configuration,key,commit)})
  return createAppBundle(root,keys,output,commit,{configuration})
}

export function createAppBundle(root,keys,output,commit,buildProof) {
  const configuration=frontendBuildConfiguration(root,keys)
  if(JSON.stringify(buildProof?.configuration)!==JSON.stringify(configuration)) throw new Error('Use the controlled production frontend build entrypoint')
  if(!keys.length||new Set(keys).size!==keys.length) throw new Error('Expected unique frontend App keys')
  const inventory=sourceIdentity(root,commit)
  if(existsSync(path.join(root,'.git')) && (execFileSync('git',['-C',root,'rev-parse','HEAD'],{encoding:'utf8'}).trim()!==commit || execFileSync('git',['-C',root,'status','--porcelain'],{encoding:'utf8'}).trim())) throw new Error('Bundle producer checkout must be clean at the confirmed SHA')
  mkdirSync(output,{recursive:false})
  const surfaces=keys.map(app=>{
    const workspace=frontendWorkspace(root,app)
    const directory=path.join(root,workspace,'dist')
    const identity=readJson(path.join(directory,'release-metadata.json'))
    if(identity.source?.commit!==commit||identity.source?.dirty!==false||identity.app?.key!==app) throw new Error(`Frontend build identity mismatch: ${app}`)
    tree(directory)
    const target=path.join(output,'frontends',app)
    mkdirSync(path.dirname(target),{recursive:true})
    cpSync(directory,target,{recursive:true,dereference:false})
    if(app==='passauth') {
      const selectorDirectory=path.join(root,workspace,'dist-selector')
      if(!existsSync(path.join(selectorDirectory,'index.html'))) throw new Error('Frontend selector build output is missing')
      tree(selectorDirectory)
      cpSync(selectorDirectory,path.join(output,'selector'),{recursive:true,dereference:false})
    }
    return {app,surface:'frontend',workspace}
  })
  const manifest={schemaVersion:1,buildConfiguration:configuration,sourceCommit:commit,sourceDigest:sourceDigest(inventory),lockSha256:hash(readFileSync(path.join(root,'package-lock.json'))),buildEnvironment:{node:process.version,npm:execFileSync('npm',['--version'],{encoding:'utf8'}).trim(),os:process.platform,arch:process.arch},surfaces,files:tree(output)}
  const contents=JSON.stringify(manifest,null,2)+'\n'
  writeFileSync(path.join(output,'manifest.json'),contents,{flag:'wx'})
  return {sourceCommit:commit,manifestSha256:hash(contents),apps:keys}
}

export function validateAppBundle(bundle,root,commit,manifestSha,plan=null) {
  if(lstatSync(bundle).isSymbolicLink()||!lstatSync(bundle).isDirectory()||realpathSync(bundle)!==path.resolve(bundle)) throw new Error('Bundle must be a real directory')
  const actual=tree(bundle)
  const file=path.join(bundle,'manifest.json')
  if(!/^[a-f0-9]{64}$/.test(manifestSha)||hash(readFileSync(file))!==manifestSha) throw new Error('Prebuilt App manifest digest mismatch')
  const manifest=readJson(file)
  const inventory=sourceIdentity(root,commit)
  if(manifest.schemaVersion!==1||manifest.sourceCommit!==commit||manifest.sourceDigest!==sourceDigest(inventory)||manifest.lockSha256!==hash(readFileSync(path.join(root,'package-lock.json')))) throw new Error('Prebuilt App source/configuration mismatch')
  if(!/^v(?:2[2-9]|[3-9][0-9])\./.test(manifest.buildEnvironment?.node??'')||!['linux','darwin','win32'].includes(manifest.buildEnvironment?.os)||!['x64','arm64'].includes(manifest.buildEnvironment?.arch)) throw new Error('Unsupported frontend build environment')
  if(!Array.isArray(manifest.surfaces)||!manifest.surfaces.length) throw new Error('Empty prebuilt App surfaces')
  const apps=manifest.surfaces.map(surface=>{
    if(surface.surface!=='frontend'||surface.workspace!==frontendWorkspace(root,surface.app)) throw new Error('Prebuilt App surface mismatch')
    const identity=readJson(path.join(bundle,'frontends',surface.app,'release-metadata.json'))
    if(identity.source?.commit!==commit||identity.source?.dirty!==false||identity.app?.key!==surface.app) throw new Error('Prebuilt frontend identity mismatch')
    return surface.app
  })
  if(JSON.stringify(manifest.buildConfiguration)!==JSON.stringify(frontendBuildConfiguration(root,apps))) throw new Error('Prebuilt frontend build configuration mismatch')
  if(new Set(apps).size!==apps.length) throw new Error('Duplicate prebuilt App surface')
  const hasPassauth=apps.includes('passauth')
  const expected=Object.fromEntries(Object.entries(manifest.files??{}).sort(([a],[b])=>a.localeCompare(b)))
  delete actual['manifest.json']
  if(JSON.stringify(Object.fromEntries(Object.entries(actual).sort(([a],[b])=>a.localeCompare(b))))!==JSON.stringify(expected)
    || Object.keys(expected).some(file=>!apps.some(app=>file.startsWith(`frontends/${app}/`)) && !(hasPassauth && file.startsWith('selector/')))
    || (hasPassauth && !Object.hasOwn(expected,'selector/index.html'))) throw new Error('Prebuilt App bytes or payload mismatch')
  if(plan) {
    const selected=plan.mode==='frontend'?plan.apps:plan.mode==='app'?plan.frontendApps:[]
    if(JSON.stringify([...selected].sort())!==JSON.stringify([...apps].sort())) throw new Error('Prebuilt App scope must exactly match the frontend release plan')
  }
  return manifest
}

export function importAppBundle(bundle,root,commit,manifestSha,plan) {
  const manifest=validateAppBundle(bundle,root,commit,manifestSha,plan)
  for(const {app,workspace}of manifest.surfaces) {
    const destination=path.join(root,workspace,'dist')
    if(existsSync(destination)) throw new Error(`Prebuilt frontend destination already exists: ${app}`)
    cpSync(path.join(bundle,'frontends',app),destination,{recursive:true,dereference:false})
    if(app==='passauth') {
      const selectorDestination=path.join(root,workspace,'dist-selector')
      if(existsSync(selectorDestination)) throw new Error('Prebuilt selector destination already exists')
      cpSync(path.join(bundle,'selector'),selectorDestination,{recursive:true,dereference:false})
    }
  }
  return manifest.surfaces.map(surface=>surface.app)
}

export function importRequestedAppBundle(root,plan) {
  const requestFile=path.join(root,'.trada-apps-request.json')
  if(!existsSync(requestFile)) return false
  const request=readJson(requestFile)
  if(Object.keys(request).sort().join(',')!=='manifestSha256,schemaVersion,sourceCommit'||request.schemaVersion!==1) throw new Error('Invalid prebuilt App request')
  importAppBundle(path.join(root,'.trada-apps'),root,request.sourceCommit,request.manifestSha256,plan)
  return true
}

if(process.argv[1]&&import.meta.url===pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    const args=process.argv.slice(2)
    const [command,root,a,b,c]=args
    if(args.length!==({build:5,validate:5,'import-request':3}[command])) throw new Error('Invalid prebuilt App arguments; expected build/validate with four values or import-request with two values')
    if(command==='build') console.log(JSON.stringify(await buildAppBundle(root,a.split(','),b,c)))
    else if(command==='validate') console.log(JSON.stringify(validateAppBundle(root,a,b,c)))
    else if(command==='import-request') console.log(JSON.stringify(importRequestedAppBundle(root,readJson(a))))
    else throw new Error('Usage: app-release-bundle.mjs build <source-root> <app,...> <new-output> <sha> | validate <bundle> <source-root> <sha> <digest> | import-request <source-root> <plan-json>')
  }catch(error){console.error(error.message);process.exitCode=1}
}
