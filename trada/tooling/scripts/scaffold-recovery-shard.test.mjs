import assert from 'node:assert/strict'
import test from 'node:test'
import {readFileSync} from 'node:fs'
import {spawnSync} from 'node:child_process'
import ts from 'typescript'
import {selectRecoveryCases} from './scaffold-recovery-shard.mjs'

test('recovery partitions are nonempty, disjoint and retain every real fault boundary',()=>{
  const source=ts.createSourceFile('suite.ts',readFileSync(new URL('./scaffold-trada-recovery.test.mjs',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true)
  const groups=[]
  const visit=node=>{if(ts.isCallExpression(node)&&node.expression.getText(source)==='selectRecoveryCases'&&ts.isArrayLiteralExpression(node.arguments[0]))groups.push(node.arguments[0].elements.map(item=>item.text));ts.forEachChild(node,visit)}
  visit(source)
  assert.deepEqual(groups.map(cases=>cases.length),[15,4])
  for(const cases of groups) {
    const count=cases.length
    assert.equal(selectRecoveryCases(cases),cases)
    const first=selectRecoveryCases(cases,'0/2'),second=selectRecoveryCases(cases,'1/2')
    assert.equal(new Set([...first,...second]).size,count)
    assert.deepEqual([...first,...second].sort(),[...cases].sort())
    assert.ok(first.every(item=>!second.includes(item)))
  }
  for(const partition of ['', '2/2','0/0','0/100','-1/2','1.5/2','0/2;echo']) assert.throws(()=>selectRecoveryCases(['a','b'],partition))
})


test('ambient partitioning cannot silently reduce ordinary full verification',()=>{
 const env={...process.env,TRADA_SCAFFOLD_RECOVERY_SHARD:'0/2',npm_lifecycle_event:'verify:full'}
 delete env.NODE_TEST_CONTEXT
 const result=spawnSync(process.execPath,['--test','--test-name-pattern=recovery matrix scheduler',new URL('./scaffold-trada-cli.test.mjs',import.meta.url).pathname],{encoding:'utf8',env})
 assert.notEqual(result.status,0)
 assert.match(result.stderr+result.stdout,/full verification cannot be partitioned implicitly/)
})
