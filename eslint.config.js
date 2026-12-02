import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import svelte from 'eslint-plugin-svelte';
import globals from 'globals';
import ts from 'typescript-eslint';

export default [
  {
    ignores: [
      '**/.output/**',
      '**/.wxt/**',
      'bridge/codex-protocol/**',
      '.spikes-tmp/**',
      'coverage/**',
      'playwright-report/**',
      'test-results/**',
      'web-ext-artifacts/**',
    ],
  },
  js.configs.recommended,
  ...ts.configs.recommended,
  ...svelte.configs.recommended,
  {
    files: ['**/*.svelte', '**/*.svelte.ts'],
    languageOptions: { parserOptions: { parser: ts.parser } },
  },
  {
    files: ['**/*.{js,mjs,ts,svelte}'],
    languageOptions: { globals: { ...globals.browser, ...globals.node } },
  },
  prettier,
  ...svelte.configs.prettier,
];
