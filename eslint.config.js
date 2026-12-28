import { globalIgnores } from 'eslint/config'
import { defineConfigWithVueTs, vueTsConfigs } from '@vue/eslint-config-typescript'
import pluginVue from 'eslint-plugin-vue'
import skipFormatting from '@vue/eslint-config-prettier/skip-formatting'

export default defineConfigWithVueTs(
  { name: 'canvas/files', files: ['**/*.{ts,js,vue}'] },
  globalIgnores(['dist/**']),
  pluginVue.configs['flat/recommended'],
  vueTsConfigs.recommended,
  {
    name: 'canvas/rules',
    rules: {
      // Resource bindings are used for their disposal at scope exit.
      // Callback parameters before the last used parameter keep their positional meaning.
      '@typescript-eslint/no-unused-vars': [
        'error',
        { args: 'after-used', ignoreUsingDeclarations: true, ignoreRestSiblings: true },
      ],
      // A handle may be declared before the callbacks that close over it.
      'prefer-const': ['error', { ignoreReadBeforeAssign: true }],
      // Optional props are typed; `undefined` is their default.
      'vue/require-default-prop': 'off',
      // Keep every function small enough to review at a glance.
      complexity: ['error', 20],
      'max-depth': ['error', 4],
      'max-lines-per-function': ['error', { max: 150, skipBlankLines: true, skipComments: true }],
      'max-params': ['error', 6],
      // Use the current Vue shorthands: template refs, boolean props and v-model.
      'vue/prefer-use-template-ref': 'error',
      'vue/prefer-true-attribute-shorthand': 'error',
      'vue/prefer-v-model': 'error',
      'vue/prefer-define-options': 'error',
      'vue/require-typed-ref': 'error',
    },
  },
  {
    // Test bodies describe one long scenario.
    name: 'canvas/tests',
    files: ['**/*.test.ts', 'server/test-*.ts', 'server/test-*/**'],
    rules: { 'max-lines-per-function': 'off' },
  },
  {
    name: 'canvas/browser',
    files: ['web/src/**/*.{ts,vue}', 'shared/**/*.ts'],
    ignores: ['**/*.test.ts', 'shared/loopback.ts'],
    rules: {
      '@typescript-eslint/no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['node:*', '**/shared/loopback.ts'],
              message: 'Browser code runs without Node.',
            },
          ],
        },
      ],
    },
  },
  {
    // `node -` runs it as CommonJS.
    name: 'canvas/installer',
    files: ['web/public/install.js'],
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },
  skipFormatting,
)
