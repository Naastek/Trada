import assert from 'node:assert/strict'
import test from 'node:test'
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {spawnSync} from 'node:child_process'
function verifyPreservedNonTradaLocations(source,candidate){
 const dir=mkdtempSync(join(tmpdir(),'trada-nginx-'));try {
 writeFileSync(join(dir,'live'),source);writeFileSync(join(dir,'candidate'),candidate);
 const r=spawnSync(process.execPath,['trada/tooling/scripts/ops/verify-preserved-nginx-locations.mjs',join(dir,'live'),join(dir,'candidate'),'--allow-maintenance-gate'],{encoding:'utf8'});assert.equal(r.status,0,r.stderr)
 }finally{rmSync(dir,{recursive:true,force:true})}
}
import { createTradaMaintenanceNginx } from './create-trada-maintenance-nginx.mjs'
const internal = `location /trada/folio/internal/consumers/ {
 allow 127.0.0.1;
 allow 172.16.0.0/12;
 deny all;
 proxy_pass http://127.0.0.1:8797/internal/consumers/;
}`
const config = route => `server { ${route} location /trada/ { return 200; } }`
test('maintenance preserves ACL-protected Folio consumer transport while fencing public routes', () => {
 const candidate = createTradaMaintenanceNginx(config(internal))
 assert.match(candidate, /location \/trada\/folio\/internal\/consumers\//)
 verifyPreservedNonTradaLocations(config(internal), candidate, {allowMaintenanceGate:true})
 assert.match(candidate, /allow 172\.16\.0\.0\/12;\s*deny all;/)
 assert.match(candidate, /proxy_pass http:\/\/127\.0\.0\.1:8797\/internal\/consumers\//)
 assert.match(candidate, /TRADA_MAINTENANCE_UNIVERSAL_GATE/)
 assert.match(candidate, /location \/trada\/ \{[\s\S]*return 503 "<!doctype html>/)
})
test('unrestricted or redirected routes do not bypass maintenance', () => {
 for (const route of [internal.replace('deny all;', ''), internal.replace('allow 127.0.0.1;', 'allow all;'), internal.replace(':8797/', ':5176/'), internal.replace('deny all;', 'deny all; satisfy any;')]) {
  const candidate = createTradaMaintenanceNginx(config(route))
  assert.doesNotMatch(candidate, /location \^~/)
  assert.doesNotMatch(candidate, /proxy_pass/)
 }
})

test('HTTP server with only the internal location retains a valid maintenance gate', () => {
 const source = `server { ${internal} location / { return 308 https://example.invalid$request_uri; } }`
 const candidate = createTradaMaintenanceNginx(source)
 verifyPreservedNonTradaLocations(source, candidate, {allowMaintenanceGate:true})
 assert.match(candidate, /proxy_pass/)
 assert.match(candidate, /TRADA_MAINTENANCE_UNIVERSAL_GATE/)
})

test('Nginx serves the approved preview with embedded styles and favicon', async () => {
 const { readFile } = await import('node:fs/promises')
 const preview = new URL('../../../../docs/prototypes/trada-maintenance/', import.meta.url)
 const [html, css, favicon] = await Promise.all([
  readFile(new URL('index.html', preview), 'utf8'),
  readFile(new URL('style.css', preview), 'utf8'),
  readFile(new URL('favicon.svg', preview)),
 ])
 const candidate = createTradaMaintenanceNginx(config(internal))
 const response = candidate.match(/return 503 ("(?:\\.|[^"\\])*");/u)
 assert.ok(response)
 assert.equal(JSON.parse(response[1]), html.trimEnd()
  .replace('href="favicon.svg"', `href="data:image/svg+xml;base64,${favicon.toString('base64')}"`)
  .replace('<link rel="stylesheet" href="style.css" />', `<style>\n${css.trimEnd()}\n</style>`)
  .replace(/\n\s*/g, ' ')
  .replace(/<style>.*?<\/style>/, (style) => style.replace(/\s*([{}:;,])\s*/g, '$1').replace(/;}/g, '}'))
  .replace(/>\s+</g, '><'))
 assert.ok(Buffer.byteLength(response[1]) < 4096)
})
