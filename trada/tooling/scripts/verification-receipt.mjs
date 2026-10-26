import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readFileSync, readdirSync, lstatSync, existsSync, mkdirSync, openSync, closeSync, writeFileSync, renameSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const digest=value=>createHash('sha256').update(value).digest('hex')
const generated=file=>/(?:^|\/)(?:dist|dist-server|node_modules|coverage|output|outputs|tmp)(?:\/|$)|\.tsbuildinfo$/.test(file)
const privatePath=file=>/^(?:\.git\/|\.codex-local\/|\.private\/|\.playwright-cli\/)|(?:^|\/)\.env(?:\.|$)|\.(?:sqlite|db|pem|key|log)$/.test(file)

export function verificationInputs(root,{includeGenerated=false}={}) {
  const files=[...new Set(execFileSync('git',['ls-files','-z','--cached','--others','--exclude-standard'],{cwd:root,encoding:'utf8'}).split('\0').filter(Boolean))].sort()
  const entries=[]
  if(includeGenerated) {
    const packageFile=path.join(root,'package.json')
    const patterns=existsSync(packageFile)?JSON.parse(readFileSync(packageFile,'utf8')).workspaces??[]:[]
    const workspaces=[]
    const expand=(parts,relative='')=>{
      if(!parts.length) {workspaces.push(relative);return}
      const [part,...rest]=parts
      if(part==='*') {for(const item of readdirSync(path.join(root,relative),{withFileTypes:true})) if(item.isDirectory()&&!item.isSymbolicLink()) expand(rest,path.join(relative,item.name))}
      else if(/^[a-zA-Z0-9_-]+$/.test(part)) expand(rest,path.join(relative,part))
      else throw new Error('Unsupported receipt workspace path')
    }
    for(const pattern of patterns) expand(pattern.split('/'))
    const walk=relative=>{
      const filename=path.join(root,relative)
      if(!existsSync(filename)) {entries.push([relative,'absent']);return}
      const stat=lstatSync(filename)
      if(stat.isSymbolicLink()) throw new Error(`Generated receipt input is a symbolic link: ${relative}`)
      if(stat.isDirectory()) for(const item of readdirSync(filename)) walk(path.join(relative,item))
      else if(stat.isFile()) files.push(relative)
      else throw new Error(`Unsupported generated receipt input: ${relative}`)
    }
    for(const workspace of ['',...workspaces]) for(const directory of ['dist','dist-server']) walk(path.join(workspace,directory))
  }
  for(const file of [...new Set(files)].sort()) {
    if(privatePath(file)||(!includeGenerated&&generated(file))) continue
    const absolute=path.join(root,file)
    if(!existsSync(absolute)) {entries.push([file,'deleted']);continue}
    const stat=lstatSync(absolute)
    if(!stat.isFile()||stat.isSymbolicLink()) throw new Error(`Receipt input must be a regular file: ${file}`)
    entries.push([file,stat.mode&0o111,digest(readFileSync(absolute))])
  }
  // npm's installation receipt is an input, never a reusable task result.
  const install=path.join(root,'node_modules/.package-lock.json')
  if(existsSync(install)) entries.push(['installed-lock',digest(readFileSync(install))])
  return digest(JSON.stringify(entries))
}

export function receiptEnvironment(env=process.env) {
  const allowed=['CI','NODE_ENV','TZ','LANG','LC_ALL','NODE_OPTIONS','NODE_PATH','PATH']
  const flags=Object.fromEntries(Object.keys(env).filter(key=>allowed.includes(key)||/^(?:TRADA|STOKA|EXPENSES|RICHER|VITE)_/.test(key)).sort().map(key=>[key,digest(String(env[key]))]))
  return {ambientDigest:digest(JSON.stringify(Object.entries(env).sort(([a],[b])=>a.localeCompare(b)))),node:process.version,npm:execFileSync('npm',['--version'],{encoding:'utf8'}).trim(),os:os.platform(),arch:os.arch(),flags}
}

/** Only explicit pure tasks. External DB, ops, builds and production probes always run. */
export function reusableVerificationTask([command,args]) {
  if(command==='node') return (args.length===1 && args[0]==='trada/tooling/scripts/verify-architecture.mjs') || (args.length===2 && args[0]==='--test' && args[1]==='trada/design-system/test/progressive-help.test.mjs')
  if(command!=='npm') return false
  if(args.length===2 && args[0]==='run') return ['check:boundaries','check:architecture'].includes(args[1])
  if(args.length===4 && args[0]==='--workspace' && args[2]==='run') return ['lint','lint:prepared'].includes(args[3]) || (args[1]==='./packages/formdesk-domain' && args[3]==='test:run')
  return false
}

export function createVerificationReceipt(root,{base='HEAD',reuse=null,environment=receiptEnvironment()}={}) {
  const source=verificationInputs(root)
  const head=execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim()
  const resolvedBase=execFileSync('git',['rev-parse','--verify',`${base}^{commit}`],{cwd:root,encoding:'utf8'}).trim()
  if(reuse && (reuse.schemaVersion!==1 || !Array.isArray(reuse.tasks))) throw new Error('Invalid verification reuse report')
  const tasks=[]
  const data={schemaVersion:1,head,base:resolvedBase,source,environment,tasks,ok:false}
  return {
    data,
    before(command,index) {
      const inputs=verificationInputs(root,{includeGenerated:true})
      const id=digest(JSON.stringify(command))
      const reusable=reusableVerificationTask(command)
      const prior=reusable && reuse?.ok===true && reuse.tasks.find(task=>task.id===id && task.reusable===true && task.status===0 && task.signal===null && task.inputs===inputs && JSON.stringify(task.environment)===JSON.stringify(environment))
      return {id,index,argv:command,inputs,environment,reusable,reused:Boolean(prior)}
    },
    after(task,result) {
      const stable=task.inputs===verificationInputs(root,{includeGenerated:true})
      tasks.push({...task,...result,reusable:task.reusable&&stable&&result.status===0&&result.signal===null})
      if(verificationInputs(root)!==source) throw new Error('Verification source changed during the run; rerun the affected plan')
    },
    finish(ok) {data.ok=ok;return data},
  }
}

export function readVerificationReceipt(file) {
  if(lstatSync(file).isSymbolicLink()||!lstatSync(file).isFile()||lstatSync(file).size>8*1024*1024) throw new Error('Invalid reuse report file')
  return JSON.parse(readFileSync(file,'utf8'))
}

/** Reserve a new task-owned destination; existing reports are never replaced. */
export function assertVerificationReportPath(root,file) {
  const target=path.resolve(file)
  if(target===root || target.startsWith(path.resolve(root)+path.sep)) {
    if(!path.relative(root,target).startsWith('.codex-local'+path.sep)) throw new Error('Repository reports must use .codex-local or an external temporary directory')
    try {execFileSync('git',['check-ignore','--quiet','--',path.relative(root,target)],{cwd:root,stdio:'ignore'})}
    catch {throw new Error('Repository reports must use an ignored task directory such as .codex-local; use an external temporary directory otherwise')}
  }
}

export function reserveVerificationReport(file) {
  const target=path.resolve(file)
  let current=path.dirname(target)
  while(!existsSync(current)) current=path.dirname(current)
  for(let ancestor=current;;ancestor=path.dirname(ancestor)) {
    if(lstatSync(ancestor).isSymbolicLink()) throw new Error('Report path has a symbolic-link ancestor')
    if(ancestor===path.dirname(ancestor)) break
  }
  mkdirSync(path.dirname(target),{recursive:true})
  closeSync(openSync(target,'wx',0o600))
  return report=>{
    const temporary=target+`.tmp-${process.pid}`
    writeFileSync(temporary,JSON.stringify(report,null,2)+'\n',{flag:'wx',mode:0o600})
    renameSync(temporary,target)
  }
}
