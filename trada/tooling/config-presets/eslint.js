import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'

const sharedIgnores = ['dist', 'dist-server', 'node_modules', 'data', 'output', 'outputs', '.playwright-cli']

const sharedSecurityRules = {
  'no-eval': 'error',
  'no-new-func': 'error',
  'no-implied-eval': 'error',
}

const sensitiveStoragePattern = '(token|session_id|passauth_session|password|secret)'

const browserSecuritySyntaxRules = [
  {
    selector: `CallExpression[callee.type='MemberExpression'][callee.object.name=/^(localStorage|sessionStorage)$/][callee.property.name=/^(getItem|setItem|removeItem)$/][arguments.0.type='Literal'][arguments.0.value=/${sensitiveStoragePattern}/i]`,
    message: 'Session tokens and secrets must stay in httpOnly cookies; never read or write sensitive keys in localStorage/sessionStorage.',
  },
  {
    selector: `CallExpression[callee.type='MemberExpression'][callee.object.type='MemberExpression'][callee.object.object.name='navigator'][callee.object.property.name='clipboard'][callee.property.name='writeText']`,
    message: 'Use the shared @trada/ui CopyButton primitive instead of calling navigator.clipboard.writeText directly.',
  },
  {
    selector: `CallExpression[callee.type='MemberExpression'][callee.object.name=/^(window|globalThis)$/][callee.property.name=/^(alert|confirm|prompt)$/]`,
    message: 'Use shared @trada/ui ConfirmDialog / useConfirmDialog / Toast instead of native window.alert/confirm/prompt.',
  },
]

const frontendFormattingSyntaxRules = [
  {
    selector: "CallExpression[callee.type='MemberExpression'][callee.property.name=/^(toLocaleString|toLocaleDateString)$/]",
    message: 'Use @trada/ui/format helpers instead of raw .toLocaleString() / .toLocaleDateString() in React components.',
  },
  {
    selector: "JSXExpressionContainer CallExpression[callee.type='MemberExpression'][callee.property.name='toFixed']",
    message: 'Use @trada/ui/format helpers instead of raw .toFixed() inside JSX rendering expressions.',
  },
]

// Shrink-only baseline for legacy components predating M12 formatting enforcement
// plus explicit SVG/PDF geometry files where .toFixed() computes layout coordinates.
const formattingRuleLegacyExemptions = [
  '**/*.{test,spec}.{ts,tsx}',
  '**/AllocationMatrixPage.tsx',
  '**/AllocationMatrixView.tsx',
  '**/ContributionComparison.tsx',
  '**/CoverageBadge.tsx',
  '**/CoverageBoardPage.tsx',
  '**/CustomerOrdersPage.tsx',
  '**/CustomerPlanMatrixWorkspace.tsx',
  '**/InventoryTimelinePage.tsx',
  '**/LabelWorkspaceContent.tsx',
  '**/MiniTimeline.tsx',
  '**/OrderEntrySection.tsx',
  '**/OrgChartCanvas.tsx',
  '**/PlanAnalysisPage.tsx',
  '**/PlanDock.tsx',
  '**/PlanPublicationNotice.tsx',
  '**/PlanScenarioControl.tsx',
  '**/StatusCell.tsx',
  '**/SupplyDemandTablePage.tsx',
]

/**
 * Stable React policy for all Trada frontend apps and frontend integrations.
 */
export function tradaReactEslintConfig(extraConfigs = []) {
  return tseslint.config(
    { ignores: sharedIgnores },
    js.configs.recommended,
    ...tseslint.configs.recommended,
    {
      files: ['**/*.{ts,tsx}'],
      languageOptions: {
        ecmaVersion: 2022,
        globals: {
          ...globals.browser,
          ...globals.node,
        },
      },
      plugins: {
        'react-hooks': reactHooks,
        'react-refresh': reactRefresh,
      },
      rules: {
        ...sharedSecurityRules,
        ...reactHooks.configs.recommended.rules,
        'react-hooks/set-state-in-effect': 'off',
        'react-refresh/only-export-components': ['warn', { allowConstantExport: true }],
        'no-restricted-syntax': ['error', ...browserSecuritySyntaxRules],
      },
    },
    {
      files: ['**/*.tsx'],
      ignores: formattingRuleLegacyExemptions,
      rules: {
        'no-restricted-syntax': ['error', ...browserSecuritySyntaxRules, ...frontendFormattingSyntaxRules],
      },
    },
    {
      files: ['**/*.{test,spec}.{ts,tsx}'],
      rules: {
        'no-restricted-syntax': 'off',
      },
    },
    ...extraConfigs,
  )
}

/** Stable Node service policy for standard Trada apps. */
export function tradaNodeEslintConfig(extraConfigs = []) {
  return tseslint.config(
    { ignores: sharedIgnores },
    js.configs.recommended,
    ...tseslint.configs.recommended,
    {
      files: ['**/*.{ts,tsx}'],
      languageOptions: {
        ecmaVersion: 2022,
        globals: {
          ...globals.node,
        },
      },
      rules: {
        ...sharedSecurityRules,
      },
    },
    ...extraConfigs,
  )
}
