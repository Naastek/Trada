

import { json, reservedPublicRoutePaths, validateKey, validateLabel, validatePort, validateRoutePath } from './scaffold-trada-input.mjs'

function tsString(value) {
  return JSON.stringify(value)
}

function htmlText(value) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function renderFrontendApp({ key, label }) {
  return `import { useEffect, useState } from 'react'
import { getAppReleaseVersion } from '@trada/shared/releaseVersions'
import { AppShell } from '@trada/ui/shell'
import { EmptyState } from '@trada/ui/states'
import { Page } from '@trada/ui/surfaces'

const APP_KEY = ${tsString(key)}
const APP_LABEL = ${tsString(label)}
const NAVIGATION = [{ view: 'overview', label: '概览' }] as const
type View = (typeof NAVIGATION)[number]['view']

function readViewFromUrl(): View {
  const requested = new URLSearchParams(window.location.search).get('view')
  return NAVIGATION.some((item) => item.view === requested) ? requested as View : 'overview'
}

function replaceViewInUrl(view: View) {
  const params = new URLSearchParams(window.location.search)
  params.set('view', view)
  const search = params.toString()
  window.history.replaceState(window.history.state, '', window.location.pathname + (search ? '?' + search : '') + window.location.hash)
}

export default function App() {
  const [collapsed, setCollapsed] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [view, setView] = useState<View>(readViewFromUrl)
  useEffect(() => { replaceViewInUrl(view) }, [view])
  const navigation = NAVIGATION.map((item) => (
    <button
      aria-current={view === item.view ? 'page' : undefined}
      className={view === item.view ? 'scaffold-nav__item scaffold-nav__item--active' : 'scaffold-nav__item'}
      key={item.view}
      onClick={() => setView(item.view)}
      type="button"
    >
      {item.label}
    </button>
  ))

  return (
    <AppShell
      appSwitchOptions={[]}
      brand={{ title: APP_LABEL, subtitle: '待接入业务能力' }}
      collapsed={collapsed}
      footer={<span>尚未接入 PassAuth</span>}
      version={getAppReleaseVersion(APP_KEY)}
      mobile={{
        menuOpen,
        onToggleMenu: () => setMenuOpen((value) => !value),
        menu: navigation,
      }}
      nav={<nav aria-label={APP_LABEL + ' 主导航'} className="scaffold-nav">{navigation}</nav>}
      onToggleCollapsed={() => setCollapsed((value) => !value)}
    >
      <Page title={APP_LABEL}>
        <EmptyState
          title={APP_LABEL + ' 尚未启用'}
          message="先在本 App 内实现并验证认证、权限与数据边界，再申请接入运行时和软件切换入口。"
        />
      </Page>
    </AppShell>
  )
}
`
}

function renderScaffoldFavicon() {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">
  <rect width="32" height="32" rx="7" fill="#15241f"/>
  <path d="M8 8h16v4h-6v13h-4V12H8z" fill="#f1f5ec"/>
</svg>
`
}

function renderFiles(entry) {
  const { key, label, localPort } = entry
  const routeSlug = entry.publicBasePath.slice('/trada/'.length, -1)
  const frontendPackage = {
    name: entry.frontend.packageName,
    private: true,
    version: '0.1.0',
    type: 'module',
    engines: { node: '>=22.16.0' },
    scripts: {
      dev: 'vite --host 127.0.0.1',
      build: 'npm --prefix ../../../trada/foundation/shared run build && npm run build:workspace',
      'build:workspace': 'tsc -b && vite build',
      test: 'vitest',
      'test:run': 'vitest run --fileParallelism=false',
      lint: 'eslint .',
    },
    dependencies: {
      '@trada/shared': 'file:../../../trada/foundation/shared',
      '@trada/ui': 'file:../../packages/ui',
      'lucide-react': '^1.8.0',
      react: '^19.2.4',
      'react-dom': '^19.2.4',
    },
    devDependencies: {
      '@eslint/js': '^9.39.4',
      '@testing-library/jest-dom': '^6.9.1',
      '@testing-library/react': '^16.3.2',
      '@types/node': '^24.12.0',
      '@types/react': '^19.2.14',
      '@types/react-dom': '^19.2.3',
      '@vitejs/plugin-react': '^6.0.1',
      eslint: '^9.39.4',
      'eslint-plugin-react-hooks': '^7.0.1',
      'eslint-plugin-react-refresh': '^0.5.2',
      globals: '^17.4.0',
      jsdom: '^29.0.1',
      typescript: '~5.9.3',
      'typescript-eslint': '^8.57.0',
      vite: '^8.0.1',
      vitest: '^4.1.2',
    },
  }
  const backendPackage = {
    name: entry.backend.packageName,
    private: true,
    version: '0.1.0',
    type: 'module',
    engines: { node: '>=22.16.0' },
    scripts: {
      dev: 'tsx watch server/index.ts',
      start: 'node dist-server/server/index.js',
      build: 'npm --prefix ../../../trada/foundation/shared run build && npm run build:workspace',
      'build:workspace': 'tsc -p tsconfig.json',
      test: 'vitest',
      'test:run': 'vitest run --fileParallelism=false',
      lint: 'eslint .',
    },
    dependencies: {
      '@trada/shared': 'file:../../../trada/foundation/shared',
      express: '^5.2.1',
    },
    devDependencies: {
      '@eslint/js': '^9.39.4',
      '@types/express': '^5.0.6',
      '@types/node': '^24.12.0',
      '@types/supertest': '^7.2.0',
      eslint: '^9.39.4',
      globals: '^17.4.0',
      supertest: '^7.2.2',
      tsx: '^4.21.0',
      typescript: '~5.9.3',
      'typescript-eslint': '^8.57.0',
      vitest: '^4.1.2',
    },
  }
  const frontendReadme = `# ${label} frontend

This workspace is a generated, disabled operating shell. It intentionally has no local profile, RBAC, database, Feishu integration, business API client, App switch registration, or deployment wiring.

Before changing \`runtimeEnabled\` or \`grantable\`, implement and test this App's own PassAuth adapter, server-side permissions, data ownership, error states, and user workflow. Do not inherit another App's business rules merely because its screens or vendor integrations look similar.
`
  const backendReadme = `# ${label} backend

Only \`GET /api/health\` exists. No business routes are registered.

Keep authentication, authorization, repositories, migrations, backups, uploads, audit records, secrets, third-party Apps, and business workflows local to this App. Add a PassAuth/module-grant adapter and server-side permission tests before exposing any business endpoint. Enabling the manifest does not configure Nginx, systemd, production deployment, or the App switch.

Before activation, inventory databases, uploads, durable jobs and external asset references. Complete maintenance, deployment/daily backup, retention verification and recovery coverage under [backup maintenance](../../../docs/runbooks/backup-maintenance.md). Explicitly declare ephemeral storage when applicable. The release coverage gate blocks missing operational adapters; this scaffold remains disabled and never installs production maintenance tools.

Add \`@trada/contracts\` only for a real cross-package DTO, and \`@trada/backend-kit\` only for an already-proven shared request invariant. The scaffold does not add unused dependencies or guess a generic Express/Feishu/business layer.
`

  return new Map([
    [`frontend/apps/${key}/package.json`, json(frontendPackage)],
    [`frontend/apps/${key}/README.md`, frontendReadme],
    [`frontend/apps/${key}/.env.example`, '# Public VITE_* values only. No runtime variables are required by the disabled shell.\n'],
    [`frontend/apps/${key}/index.html`, `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <link rel="icon" type="image/svg+xml" href="./assets/favicon.svg" />
    <title>${htmlText(label)}</title>
  </head>
  <body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body>
</html>
`],
    [`frontend/apps/${key}/public/assets/favicon.svg`, renderScaffoldFavicon()],
    [`frontend/apps/${key}/eslint.config.js`, "import { tradaReactEslintConfig } from '../../../trada/tooling/config-presets/eslint.js'\n\nexport default tradaReactEslintConfig()\n"],
    [`frontend/apps/${key}/tsconfig.json`, json({ files: [], references: [{ path: './tsconfig.app.json' }] })],
    [`frontend/apps/${key}/tsconfig.app.json`, json({
      extends: '../../../trada/tooling/config-presets/tsconfig/react-app.json',
      compilerOptions: {
        tsBuildInfoFile: './node_modules/.tmp/tsconfig.app.tsbuildinfo',
        noUnusedLocals: true,
        noUnusedParameters: true,
        noFallthroughCasesInSwitch: true,
        types: ['vitest/globals', '@testing-library/jest-dom'],
      },
      include: ['src', 'vite.config.ts'],
    })],
    [`frontend/apps/${key}/vite.config.ts`, `import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'
import { defaultViteApiProxyTarget } from '@trada/shared/runtimeTopology'
import { createTradaApiProxy } from '../../../trada/tooling/config-presets/vite'

const apiProxyTarget = process.env.${key.replaceAll('-', '_').toUpperCase()}_DEV_SERVER_URL?.trim() || defaultViteApiProxyTarget(${tsString(key)})
const passAuthApiProxyTarget = process.env.PASSAUTH_DEV_SERVER_URL?.trim() || defaultViteApiProxyTarget('passauth')

export default defineConfig({
  base: './',
  plugins: [react()],
  server: { proxy: createTradaApiProxy({ application: ${tsString(routeSlug)}, apiProxyTarget, passAuthApiProxyTarget }) },
  test: { environment: 'jsdom', setupFiles: './src/test/setup.ts', globals: true },
})
`],
    [`frontend/apps/${key}/src/main.tsx`, `import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

import App from './App'
import '@trada/ui/motion.css'
import '@trada/ui/styles.css'
import './styles.css'

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>)
`],
    [`frontend/apps/${key}/src/App.tsx`, renderFrontendApp({ key, label })],
    [`frontend/apps/${key}/src/styles.css`, `.scaffold-nav { display: grid; gap: 6px; }
.scaffold-nav__item { width: 100%; min-height: 36px; padding: 9px 10px; border: 0; border-radius: 7px; color: inherit; background: transparent; font: inherit; text-align: left; cursor: pointer; }
.scaffold-nav__item--active { color: var(--color-sidebar-active-text, #dcefce); background: var(--color-sidebar-hover, rgba(205, 231, 196, .16)); }
`],
    [`frontend/apps/${key}/src/App.test.tsx`, `import { render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'

import App from './App'

describe(${tsString(`${label} disabled shell`)}, () => {
  beforeEach(() => { window.history.replaceState(null, '', ${tsString(entry.publicBasePath)}) })

  it('renders the shared shell and disabled state', () => {
    render(<App />)
    expect(screen.getByRole('heading', { name: ${tsString(label)} })).toBeInTheDocument()
    expect(screen.getByText(${tsString(`${label} 尚未启用`)})).toBeInTheDocument()
  })

  it('keeps the current navigation value in the URL without losing unrelated state', async () => {
    window.history.replaceState(null, '', ${tsString(`${entry.publicBasePath}?view=retired&filter=mine#latest`)})

    render(<App />)

    expect(screen.getByRole('button', { name: '概览' })).toHaveAttribute('aria-current', 'page')
    await waitFor(() => expect(window.location.search).toBe('?view=overview&filter=mine'))
    expect(window.location.hash).toBe('#latest')
  })
})
`],
    [`frontend/apps/${key}/src/test/setup.ts`, "import '@testing-library/jest-dom/vitest'\n"],
    [`backend/apps/${key}/package.json`, json(backendPackage)],
    [`backend/apps/${key}/README.md`, backendReadme],
    [`backend/apps/${key}/.env.example`, `HOST=127.0.0.1\nPORT=${localPort}\n`],
    [`backend/apps/${key}/eslint.config.js`, "import { tradaNodeEslintConfig } from '../../../trada/tooling/config-presets/eslint.js'\n\nexport default tradaNodeEslintConfig()\n"],
    [`backend/apps/${key}/tsconfig.json`, json({
      extends: '../../../trada/tooling/config-presets/tsconfig/node-app.json',
      compilerOptions: {
        tsBuildInfoFile: './node_modules/.tmp/tsconfig.server.tsbuildinfo',
        outDir: 'dist-server',
        rootDir: '.',
        noEmit: false,
        noUnusedLocals: true,
        noUnusedParameters: true,
      },
      include: ['server/**/*.ts'],
      exclude: ['**/*.test.ts'],
    })],
    [`backend/apps/${key}/server/createApp.ts`, `import express from 'express'
import { getTradaApp } from '@trada/shared/appManifest'

const appDefinition = getTradaApp(${tsString(key)})

/** Health-only service. No business routes are registered by the scaffold. */
export function createApp() {
  const app = express()
  app.disable('x-powered-by')
  app.get('/api/health', (_request, response) => {
    response.json({ status: 'ok', app: appDefinition.key, runtimeEnabled: appDefinition.runtimeEnabled })
  })
  return app
}
`],
    [`backend/apps/${key}/server/index.ts`, `import { createApp } from './createApp.js'
import { getTradaApp } from '@trada/shared/appManifest'

const definition = getTradaApp(${tsString(key)})
const host = process.env.HOST?.trim() || '127.0.0.1'
const configuredPort = Number(process.env.PORT ?? definition.localPort)
if (!Number.isInteger(configuredPort) || configuredPort < 1 || configuredPort > 65_535) {
  throw new Error('PORT must be a valid TCP port')
}

createApp().listen(configuredPort, host, () => {
  console.log(${tsString(`${label} health-only API listening on `)} + \`http://\${host}:\${configuredPort}\`)
})
`],
    [`backend/apps/${key}/server/createApp.test.ts`, `import request from 'supertest'
import { describe, it } from 'vitest'

import { createApp } from './createApp.js'

describe(${tsString(`${label} health-only service`)}, () => {
  it('reports disabled runtime metadata without exposing a business API', async () => {
    await request(createApp()).get('/api/health').expect(200, {
      status: 'ok',
      app: ${tsString(key)},
      runtimeEnabled: false,
    })
    await request(createApp()).post('/api/business').expect(404)
  })
})
`],
  ])
}

function scaffoldEntryFromInput(input) {
  const key = validateKey(input?.key)
  const label = validateLabel(input?.label)
  const localPort = validatePort(input?.port)
  const publicBasePath = validateRoutePath(input?.publicBasePath, 'public path', true)
  const apiBasePath = validateRoutePath(input?.apiBasePath, 'API path', false)
  if (!/^\/trada\/[a-z][a-z0-9-]*\/$/.test(publicBasePath)) {
    throw new Error('public path must use the lowercase /trada/<route-key>/ form')
  }
  if (reservedPublicRoutePaths.has(publicBasePath.slice(0, -1))) {
    throw new Error(`public path is reserved by PassAuth: ${publicBasePath}`)
  }
  if (apiBasePath !== `${publicBasePath.slice(0, -1)}/api`) {
    throw new Error(`API path must be the canonical ${publicBasePath}api path`)
  }
  return {
    key,
    technicalKey: key,
    label,
    kind: 'business-app',
    lifecycle: 'active',
    runtimeEnabled: false,
    grantable: false,
    localPort,
    publicBasePath,
    apiBasePath,
    frontend: {
      workspace: `frontend/apps/${key}`,
      packageName: `@trada/${key}-web`,
      sourceRoots: ['src'],
    },
    backend: {
      workspace: `backend/apps/${key}`,
      packageName: `@trada/${key}-api`,
      sourceRoots: ['server'],
    },
  }
}

export { renderFiles, scaffoldEntryFromInput }
