import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import path from 'node:path'

export async function resolve(specifier, context, nextResolve) {
  if (specifier === 'typescript' && process.env.TRADA_SCHEMA_TYPESCRIPT_ROOT) {
    const require = createRequire(path.join(process.env.TRADA_SCHEMA_TYPESCRIPT_ROOT, 'package.json'))
    return { url: pathToFileURL(require.resolve('typescript')).href, shortCircuit: true }
  }
  return nextResolve(specifier, context)
}
