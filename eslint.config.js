import { globalIgnores } from 'eslint/config'
import { defineConfigWithVueTs, vueTsConfigs } from '@vue/eslint-config-typescript'
import pluginVue from 'eslint-plugin-vue'
import skipFormatting from '@vue/eslint-config-prettier/skip-formatting'

export default defineConfigWithVueTs(
  { name: 'canvas/files', files: ['**/*.{ts,mts,mjs,vue}'] },
  globalIgnores(['dist/**', 'web/public/**', '.wrangler/**']),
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
    },
  },
  skipFormatting,
)
