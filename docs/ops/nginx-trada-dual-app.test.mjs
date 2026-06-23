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

test('HTTP redirects to HTTPS while ACME challenge files stay reachable', () => {
  assert.match(config, /listen\s+80\s+default_server;/)
  assert.match(config, /location\s+\^~\s+\/\.well-known\/acme-challenge\//)
  assert.match(config, /root\s+\/var\/www\/letsencrypt;/)
  assert.doesNotMatch(config, /if\s+\(\$request_uri/)
  assert.match(locationBlock('/'), /return\s+308\s+https:\/\/\$host\$request_uri;/)
  assert.match(config, /listen\s+443\s+ssl\s+default_server;/)
  assert.match(config, /ssl_certificate\s+\/etc\/letsencrypt\/live\/111\.231\.23\.215\/fullchain\.pem;/)
  assert.match(config, /ssl_certificate_key\s+\/etc\/letsencrypt\/live\/111\.231\.23\.215\/privkey\.pem;/)
})

test('FormDesk hashed assets use immutable caching from /var/www', () => {
  const block = locationBlock('/Trada/formdesk/assets/')

  assert.match(block, /root\s+\/var\/www;/)
  assert.match(block, /rewrite\s+\^\/Trada\/\(formdesk\/assets\/\.\*\)\$\s+\/\$1\s+break;/)
  assert.match(block, /add_header\s+Cache-Control\s+"public, max-age=31536000, immutable";/)
  assert.doesNotMatch(block, /expires\s+1y;/)
  assert.match(block, /try_files\s+\$uri\s+=404;/)
})

test('Stoka hashed assets use immutable caching through the app asset proxy', () => {
  const block = locationBlock('/Trada/stoka/assets/')

  assert.match(block, /proxy_pass\s+http:\/\/127\.0\.0\.1:3000\/assets\/;/)
  assert.match(block, /proxy_http_version\s+1\.1;/)
  assert.match(block, /proxy_hide_header\s+Cache-Control;/)
  assert.match(block, /proxy_hide_header\s+Expires;/)
  assert.match(block, /add_header\s+Cache-Control\s+"public, max-age=31536000, immutable"\s+always;/)
})

test('HTML app shells stay no-cache', () => {
  assert.match(locationBlock('/Trada/login'), /add_header\s+Cache-Control\s+"no-cache";/)
  assert.match(locationBlock('/Trada/account-center'), /add_header\s+Cache-Control\s+"no-cache";/)
  assert.match(locationBlock('/Trada/passauth/'), /add_header\s+Cache-Control\s+"no-cache";/)
  assert.match(locationBlock('/Trada/formdesk/'), /add_header\s+Cache-Control\s+"no-cache";/)
  assert.match(locationBlock('/Trada/stoka/'), /proxy_hide_header\s+Cache-Control;/)
  assert.match(locationBlock('/Trada/stoka/'), /proxy_hide_header\s+Expires;/)
  assert.match(locationBlock('/Trada/stoka/'), /add_header\s+Cache-Control\s+"no-cache"\s+always;/)
  assert.match(locationBlock('/Trada/seal/'), /add_header\s+Cache-Control\s+"no-cache";/)
})

test('static Trada app shells resolve directly to deployed index files', () => {
  assert.match(locationBlock('/Trada/passauth/'), /try_files\s+\/passauth\/index\.html\s+=404;/)
  assert.match(locationBlock('/Trada/formdesk/'), /try_files\s+\/formdesk\/index\.html\s+=404;/)
  assert.match(locationBlock('/Trada/seal/'), /try_files\s+\/seal\/index\.html\s+=404;/)
})

test('PassAuth API routes proxy to the platform service without root /api compatibility', () => {
  assert.match(locationBlock('/Trada/passauth/api/auth/'), /proxy_pass\s+http:\/\/127\.0\.0\.1:5176\/api\/auth\/;/)
  assert.match(locationBlock('/Trada/passauth/api/passauth/'), /proxy_pass\s+http:\/\/127\.0\.0\.1:5176\/api\/passauth\/;/)
  assert.doesNotMatch(config, /location\s+\/api\/\s+\{/)
})

test('Trada public routes are isolated under the /Trada shared-server prefix', () => {
  assert.match(locationBlock('/Trada'), /return\s+308\s+\/Trada\/;/)
  assert.match(locationBlock('/Trada/formdesk'), /return\s+308\s+\/Trada\/formdesk\/;/)
  assert.match(locationBlock('/Trada/stoka'), /return\s+308\s+\/Trada\/stoka\/;/)
  assert.match(locationBlock('/Trada/seal'), /return\s+308\s+\/Trada\/seal\/;/)
  assert.doesNotMatch(config, /location\s+=\s+\/login\s+\{/)
  assert.doesNotMatch(config, /location\s+=\s+\/formdesk\s+\{/)
  assert.doesNotMatch(config, /location\s+=\s+\/stoka\s+\{/)
  assert.doesNotMatch(config, /location\s+=\s+\/seal\s+\{/)
})

test('HWSC mini program route and port are reserved outside Trada apps', () => {
  assert.match(config, /BEGIN HWSC mini program backend/)
  assert.match(config, /Reserved for HWSC WeChat mini-program/)
  assert.match(locationBlock('/hwsc/health'), /proxy_pass\s+http:\/\/127\.0\.0\.1:3101\/health;/)
  assert.match(locationBlock('/hwsc/api/'), /proxy_pass\s+http:\/\/127\.0\.0\.1:3101\/api\/;/)
})

test('Cogentia route uses its own shared-server prefix and loopback port', () => {
  assert.match(config, /BEGIN Cogentia retail business OS/)
  assert.match(config, /It owns only \/cogentia\/ and the loopback frontend port 127\.0\.0\.1:18080/)
  assert.match(locationBlock('/cogentia'), /return\s+308\s+\/cogentia\/;/)
  assert.match(locationBlock('/cogentia/'), /proxy_pass\s+http:\/\/127\.0\.0\.1:18080\/;/)
})

test('FormDesk app session cookies are scoped to /Trada/formdesk under the shared origin', () => {
  const block = locationBlock('/Trada/formdesk/api/')
  const preservePrefixedPath = block.indexOf('proxy_cookie_path /formdesk /Trada/formdesk;')
  const rewriteRootPath = block.indexOf('proxy_cookie_path / /Trada/formdesk;')

  assert.ok(preservePrefixedPath >= 0, 'expected /formdesk cookies to be scoped to /Trada/formdesk')
  assert.ok(rewriteRootPath >= 0, 'expected backend root cookies to be scoped to /Trada/formdesk')
  assert.ok(
    preservePrefixedPath < rewriteRootPath,
    'expected the /formdesk no-op cookie path rule before the root rewrite rule',
  )
})

test('Stoka app session cookies are scoped to /Trada/stoka under the shared origin', () => {
  const block = locationBlock('/Trada/stoka/api/')
  const preservePrefixedPath = block.indexOf('proxy_cookie_path /stoka /Trada/stoka;')
  const rewriteRootPath = block.indexOf('proxy_cookie_path / /Trada/stoka;')

  assert.ok(preservePrefixedPath >= 0, 'expected /stoka cookies to be scoped to /Trada/stoka')
  assert.ok(rewriteRootPath >= 0, 'expected backend root cookies to be scoped to /Trada/stoka')
  assert.ok(
    preservePrefixedPath < rewriteRootPath,
    'expected the /stoka no-op cookie path rule before the root rewrite rule',
  )
})

test('Seal app session cookies are scoped to /Trada/seal under the shared origin', () => {
  const block = locationBlock('/Trada/seal/api/')
  const preservePrefixedPath = block.indexOf('proxy_cookie_path /seal /Trada/seal;')
  const rewriteRootPath = block.indexOf('proxy_cookie_path / /Trada/seal;')

  assert.ok(preservePrefixedPath >= 0, 'expected /seal cookies to be scoped to /Trada/seal')
  assert.ok(rewriteRootPath >= 0, 'expected backend root cookies to be scoped to /Trada/seal')
  assert.ok(
    preservePrefixedPath < rewriteRootPath,
    'expected the /seal no-op cookie path rule before the root rewrite rule',
  )
})

test('internal PassAuth module checks are limited to localhost and Docker bridge clients', () => {
  const block = locationBlock('/internal/passauth/')

  assert.match(block, /allow\s+127\.0\.0\.1;/)
  assert.match(block, /allow\s+172\.16\.0\.0\/12;/)
  assert.match(block, /deny\s+all;/)
  assert.match(block, /proxy_pass\s+http:\/\/127\.0\.0\.1:5176\/internal\/passauth\/;/)
})

test('PassAuth hashed assets are cacheable from both login and /passauth shells', () => {
  assert.match(locationBlock('/Trada/assets/'), /root\s+\/var\/www\/passauth;/)
  assert.match(locationBlock('/Trada/assets/'), /Cache-Control\s+"public, max-age=31536000, immutable";/)
  assert.match(locationBlock('/Trada/passauth/assets/'), /root\s+\/var\/www;/)
  assert.match(locationBlock('/Trada/passauth/assets/'), /Cache-Control\s+"public, max-age=31536000, immutable";/)
})

test('Seal hashed assets use immutable caching from /var/www', () => {
  const block = locationBlock('/Trada/seal/assets/')

  assert.match(block, /root\s+\/var\/www;/)
  assert.match(block, /add_header\s+Cache-Control\s+"public, max-age=31536000, immutable";/)
  assert.match(block, /try_files\s+\$uri\s+=404;/)
})

test('baseline security headers are present at server scope and on HTML shells', () => {
  // Server scope is inherited by locations without their own add_header (API proxies).
  assert.match(config, /add_header\s+X-Content-Type-Options\s+"nosniff"\s+always;/)
  assert.match(config, /add_header\s+X-Frame-Options\s+"SAMEORIGIN"\s+always;/)
  assert.match(config, /add_header\s+Referrer-Policy\s+"strict-origin-when-cross-origin"\s+always;/)
  assert.match(config, /add_header\s+Strict-Transport-Security\s+"max-age=31536000"\s+always;/)

  // Nginx does not merge add_header across levels, so HTML shells that set their
  // own Cache-Control header must also repeat the clickjacking/sniffing headers.
  for (const shell of ['/Trada/login', '/Trada/formdesk/', '/Trada/stoka/', '/Trada/seal/']) {
    const block = locationBlock(shell)
    assert.match(block, /add_header\s+X-Frame-Options\s+"SAMEORIGIN"\s+always;/, `expected X-Frame-Options in ${shell}`)
    assert.match(block, /add_header\s+X-Content-Type-Options\s+"nosniff"\s+always;/, `expected nosniff in ${shell}`)
  }
})

test('gzip is enabled for text app assets and API responses', () => {
  assert.match(config, /gzip\s+on;/)
  assert.match(config, /gzip_types[\s\S]*text\/css/)
  assert.match(config, /gzip_types[\s\S]*(application\/javascript|text\/javascript)/)
  assert.match(config, /gzip_types[\s\S]*application\/json/)
  assert.match(config, /gzip_types[\s\S]*(image\/svg\+xml|svg\/xml)/)
})
