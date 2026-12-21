import angular from 'angular-eslint';
import eslint from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: [
      'dist/',
      'out-tsc/',
      'coverage/',
      'docs/',
      'generated-docs/',
      'examples/pokemon-api/',
      '.angular/',
    ],
  },
  {
    files: ['projects/**/*.ts', 'examples/gallery/**/*.ts'],
    extends: [
      eslint.configs.recommended,
      ...tseslint.configs.strictTypeChecked,
      ...tseslint.configs.stylisticTypeChecked,
      ...angular.configs.tsRecommended,
    ],
    languageOptions: {
      parserOptions: {
        project: ['projects/*/tsconfig.spec.json', 'examples/gallery/tsconfig.spec.json'],
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
      // A component may consist of its template alone.
      '@typescript-eslint/no-extraneous-class': ['error', { allowWithDecorator: true }],
      'no-console': 'error',
    },
  },
  {
    // The core must stay usable without dependency injection or a browser.
    files: ['projects/ngx-cachr/src/lib/core/**/*.ts'],
    ignores: ['**/*.spec.ts'],
    rules: {
      'no-restricted-imports': ['error', { patterns: ['**/angular/**', '**/storage/**'] }],
      'no-restricted-globals': [
        'error',
        'window',
        'document',
        'navigator',
        'localStorage',
        'setTimeout',
      ],
    },
  },
  {
    files: ['**/*.spec.ts', '**/testing/**/*.ts'],
    rules: {
      '@typescript-eslint/no-non-null-assertion': 'off',
      '@typescript-eslint/require-await': 'off',
      '@typescript-eslint/no-empty-function': 'off',
    },
  },
  {
    // The tools of the documentation site run in Node as they are, without a build.
    files: ['scripts/**/*.mjs'],
    extends: [eslint.configs.recommended],
    languageOptions: {
      globals: {
        URL: 'readonly',
        console: 'readonly',
        fetch: 'readonly',
        process: 'readonly',
        setTimeout: 'readonly',
      },
    },
  },
  {
    // The version menu is a script that the pages of the documentation load as it is.
    files: ['scripts/docs-site/version-menu.js'],
    extends: [eslint.configs.recommended],
    languageOptions: {
      sourceType: 'script',
      globals: {
        URL: 'readonly',
        document: 'readonly',
        fetch: 'readonly',
        location: 'readonly',
        window: 'readonly',
      },
    },
  },
  {
    // cachedResource is deprecated for users, but still exported and tested.
    files: ['**/public-api.ts', '**/cached-resource.spec.ts'],
    rules: { '@typescript-eslint/no-deprecated': 'off' },
  },
);
