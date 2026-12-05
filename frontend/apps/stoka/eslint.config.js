import { tradaReactEslintConfig } from '../../../trada/tooling/config-presets/eslint.js'

export default tradaReactEslintConfig([
  {
    files: ['**/*.{ts,tsx}'],
    rules: {
      '@typescript-eslint/no-namespace': 'off',
    },
  },
])
