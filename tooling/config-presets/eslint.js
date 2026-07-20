import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'

const sharedIgnores = ['dist', 'dist-server', 'node_modules', 'data', 'output', 'outputs', '.playwright-cli']

/**
 * Stable React policy for standard Trada apps. Apps with a material linting
 * variant (currently Stoka) keep a local config rather than extending this.
 */
export function tradaReactEslintConfig() {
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
        ...reactHooks.configs.recommended.rules,
        'react-hooks/set-state-in-effect': 'off',
        'react-refresh/only-export-components': ['warn', { allowConstantExport: true }],
      },
    },
  )
}

/** Stable Node service policy for standard Trada apps. */
export function tradaNodeEslintConfig() {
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
    },
  )
}
