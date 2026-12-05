import { tradaNodeEslintConfig } from '../../../trada/tooling/config-presets/eslint.js'

export default tradaNodeEslintConfig([
  {
    files: ['**/*.{ts,tsx}'],
    rules: {
      '@typescript-eslint/no-namespace': 'off',
    },
  },
])
