#!/usr/bin/env node
import { readFileSync, realpathSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { buildApps, createAppBuildPlan } from './app-release-build.mjs'
export { buildCapacity, buildConcurrency, commandRunner, runBuilds } from './release-build-runner.mjs'

const manifest = JSON.parse(readFileSync(new URL('../../../foundation/shared/src/app-manifest.json', import.meta.url), 'utf8'))
export const frontendBuildApps = Object.freeze(manifest.apps.filter(app => app.runtimeEnabled).map(app => app.key))

export function createBuildPlan(manifest, keys) {
  const plan = createAppBuildPlan(manifest, keys, [])
  return { apps: plan.frontendApps, installArgs: plan.installArgs }
}

export async function buildFrontends(root, keys, options = {}) {
  return buildApps(root, { mode: 'frontend', apps: keys, frontendApps: keys, backendApps: [] }, options)
}

if (process.argv[1] && pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url) {
  const [root, ...keys] = process.argv.slice(2)
  try { await buildFrontends(root, keys) }
  catch (error) { if (!(process.exitCode >= 128)) console.error(error.message); process.exitCode ||= 1 }
}
