// @ts-check
import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['out/**', 'node_modules/**', '.vscode-test/**', '*.vsix'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.cjs'],
    languageOptions: { sourceType: 'commonjs', globals: { require: 'readonly', module: 'writable', __dirname: 'readonly', __filename: 'readonly', process: 'readonly', console: 'readonly' } },
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },
  {
    files: ['scripts/**/*.mjs'],
    languageOptions: { globals: { process: 'readonly', console: 'readonly' } },
  },
  {
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' }],
      // Validation regexes deliberately match control characters to reject them.
      'no-control-regex': 'off',
      // Optional CLI fields fall back to defaults in empty catch blocks.
      'no-empty': ['error', { allowEmptyCatch: true }],
      // Raw CLI JSON is still typed as any in cli.ts and provider.ts; keep the debt visible.
      '@typescript-eslint/no-explicit-any': 'warn',
    },
  },
  {
    files: ['test/**'],
    rules: {
      // Tests build loose mocks of the VS Code API.
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unsafe-function-type': 'off',
    },
  },
);
