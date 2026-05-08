import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const config = await readFile(new URL('./nginx-trada-dual-app.conf', import.meta.url), 'utf8')

function locationBlock(path) {
  const escapedPath = path.replaceAll('/', '\\/')
  const match = config.match(new RegExp(`location\\s+(?:=\\s+)?${escapedPath}\\s+\\{[\\s\\S]*?\\n    \\}`, 'm'))
  assert.ok(match, `expected location ${path} to exist`)
  return match[0]
}

test('HTTPS listener is configured while HTTP keeps app and ACME reachable', () => {
  assert.match(config, /listen\s+80\s+default_server;/)
  assert.match(config, /location\s+\^~\s+\/\.well-known\/acme-challenge\//)
  assert.match(config, /root\s+\/var\/www\/letsencrypt;/)
  assert.match(locationBlock('/'), /try_files\s+\/index\.html\s+=404;/)
  assert.doesNotMatch(config, /return\s+308\s+https:\/\/\$host\$request_uri;/)
  assert.match(config, /listen\s+443\s+ssl\s+default_server;/)
  assert.match(config, /ssl_certificate\s+\/etc\/letsencrypt\/live\/111\.231\.23\.215\/fullchain\.pem;/)
  assert.match(config, /ssl_certificate_key\s+\/etc\/letsencrypt\/live\/111\.231\.23\.215\/privkey\.pem;/)
})

test('FormDesk hashed assets use immutable caching from /var/www', () => {
  const block = locationBlock('/formdesk/assets/')

  assert.match(block, /root\s+\/var\/www;/)
  assert.match(block, /expires\s+1y;/)
  assert.match(block, /add_header\s+Cache-Control\s+"public, max-age=31536000, immutable";/)
  assert.match(block, /try_files\s+\$uri\s+=404;/)
})

test('Stoka hashed assets use immutable caching through the app asset proxy', () => {
  const block = locationBlock('/stoka/assets/')

  assert.match(block, /proxy_pass\s+http:\/\/127\.0\.0\.1:3000\/assets\/;/)
  assert.match(block, /proxy_http_version\s+1\.1;/)
  assert.match(block, /add_header\s+Cache-Control\s+"public, max-age=31536000, immutable";/)
})

test('HTML app shells stay no-cache', () => {
  assert.match(locationBlock('/login'), /add_header\s+Cache-Control\s+"no-cache";/)
  assert.match(locationBlock('/account-center'), /add_header\s+Cache-Control\s+"no-cache";/)
  assert.match(locationBlock('/passauth/'), /add_header\s+Cache-Control\s+"no-cache";/)
  assert.match(locationBlock('/formdesk/'), /add_header\s+Cache-Control\s+"no-cache";/)
  assert.match(locationBlock('/stoka/'), /add_header\s+Cache-Control\s+"no-cache";/)
})

test('PassAuth API routes proxy to the platform service before legacy /api compatibility', () => {
  assert.match(locationBlock('/passauth/api/auth/'), /proxy_pass\s+http:\/\/127\.0\.0\.1:5176\/api\/auth\/;/)
  assert.match(locationBlock('/passauth/api/passauth/'), /proxy_pass\s+http:\/\/127\.0\.0\.1:5176\/api\/passauth\/;/)
  assert.match(locationBlock('/api/'), /proxy_pass\s+http:\/\/127\.0\.0\.1:8791\/api\/;/)
})

test('FormDesk app session cookies are scoped to /formdesk under the shared origin', () => {
  assert.match(locationBlock('/formdesk/api/'), /proxy_cookie_path\s+\/\s+\/formdesk;/)
})

test('internal PassAuth module checks are limited to localhost and Docker bridge clients', () => {
  const block = locationBlock('/internal/passauth/')

  assert.match(block, /allow\s+127\.0\.0\.1;/)
  assert.match(block, /allow\s+172\.16\.0\.0\/12;/)
  assert.match(block, /deny\s+all;/)
  assert.match(block, /proxy_pass\s+http:\/\/127\.0\.0\.1:5176\/internal\/passauth\/;/)
})

test('PassAuth hashed assets are cacheable from both login and /passauth shells', () => {
  assert.match(locationBlock('/assets/'), /root\s+\/var\/www\/passauth;/)
  assert.match(locationBlock('/assets/'), /Cache-Control\s+"public, max-age=31536000, immutable";/)
  assert.match(locationBlock('/passauth/assets/'), /root\s+\/var\/www;/)
  assert.match(locationBlock('/passauth/assets/'), /Cache-Control\s+"public, max-age=31536000, immutable";/)
})

test('gzip is enabled for text app assets and API responses', () => {
  assert.match(config, /gzip\s+on;/)
  assert.match(config, /gzip_types[\s\S]*text\/css/)
  assert.match(config, /gzip_types[\s\S]*(application\/javascript|text\/javascript)/)
  assert.match(config, /gzip_types[\s\S]*application\/json/)
  assert.match(config, /gzip_types[\s\S]*(image\/svg\+xml|svg\/xml)/)
})
