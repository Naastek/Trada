import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const config = await readFile(new URL('./nginx-trada-dual-app.conf', import.meta.url), 'utf8')

function locationBlock(path) {
  const escapedPath = path.replaceAll('/', '\\/')
  const match = config.match(new RegExp(`location\\s+${escapedPath}\\s+\\{[\\s\\S]*?\\n    \\}`, 'm'))
  assert.ok(match, `expected location ${path} to exist`)
  return match[0]
}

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
  assert.match(locationBlock('/formdesk/'), /add_header\s+Cache-Control\s+"no-cache";/)
  assert.match(locationBlock('/stoka/'), /add_header\s+Cache-Control\s+"no-cache";/)
})

test('gzip is enabled for text app assets and API responses', () => {
  assert.match(config, /gzip\s+on;/)
  assert.match(config, /gzip_types[\s\S]*text\/css/)
  assert.match(config, /gzip_types[\s\S]*(application\/javascript|text\/javascript)/)
  assert.match(config, /gzip_types[\s\S]*application\/json/)
  assert.match(config, /gzip_types[\s\S]*(image\/svg\+xml|svg\/xml)/)
})
