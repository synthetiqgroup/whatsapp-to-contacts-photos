// Lint for the whole repository (npm run lint, also in CI).
import js from '@eslint/js';
import globals from 'globals';

export default [
  { ignores: ['**/node_modules/**'] },
  js.configs.recommended,
  {
    files: ['**/*.js', '**/*.mjs'],
    languageOptions: { ecmaVersion: 2024, sourceType: 'module', globals: globals.node },
    rules: { 'no-unused-vars': ['error', { argsIgnorePattern: '^_', caughtErrors: 'none' }] },
  },
  {
    // Apps Script: plain scripts sharing one global scope across files, so functions defined in one
    // file and called from another (or by Google: doPost, triggers) are not seen as defined or used.
    files: ['apps-script/*.gs'],
    languageOptions: { ecmaVersion: 2022, sourceType: 'script' },
    rules: { 'no-undef': 'off', 'no-unused-vars': 'off' },
  },
];
