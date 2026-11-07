import assert from 'node:assert/strict'
import test from 'node:test'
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
 assert.match(candidate, /location \^~ \/trada\/folio\/internal\/consumers\//)
 assert.match(candidate, /allow 172\.16\.0\.0\/12;\s*deny all;/)
 assert.match(candidate, /proxy_pass http:\/\/127\.0\.0\.1:8797\/internal\/consumers\//)
 assert.match(candidate, /TRADA_MAINTENANCE_UNIVERSAL_GATE/)
 assert.match(candidate, /location \/trada\/ \{[\s\S]*return 503;/)
})
test('unrestricted or redirected routes do not bypass maintenance', () => {
 for (const route of [internal.replace('deny all;', ''), internal.replace('allow 127.0.0.1;', 'allow all;'), internal.replace(':8797/', ':5176/'), internal.replace('deny all;', 'deny all; satisfy any;')]) {
  const candidate = createTradaMaintenanceNginx(config(route))
  assert.doesNotMatch(candidate, /location \^~/)
  assert.doesNotMatch(candidate, /proxy_pass/)
 }
})
