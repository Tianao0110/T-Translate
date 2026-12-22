// eslint.config.js
// ESLint flat config for T-Translate (Electron + React + Vite)
//
// Lenient: real bugs and React hooks rules only; style is left to Prettier.

import js from '@eslint/js';
import globals from 'globals';
import reactPlugin from 'eslint-plugin-react';
import reactHooksPlugin from 'eslint-plugin-react-hooks';

export default [
  // Global ignores
  {
    ignores: [
      'build/**',
      'dist/**',
      'node_modules/**',
      'resources/**',
      'electron/generated/**', // esbuild artifact (scripts/build/build-stack.js)
      'extension/dist/**', // esbuild artifact (extension/scripts/build.mjs)
      'extension/dist-firefox/**', // same, --target firefox
      'tmp/**', // per-task scratch files, gitignored
      '.claude/**', // local agent state, including session worktrees (whole repo copies)
      '*.old',
      '*.backup.*',
    ],
  },
  {
    linterOptions: { reportUnusedDisableDirectives: 'error' },
  },

  // ===== Renderer (src/) =====
  {
    files: ['src/**/*.{js,jsx}'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      parserOptions: {
        ecmaFeatures: { jsx: true },
      },
      globals: {
        ...globals.browser,
        ...globals.node, // Node globals for the renderer
        window: 'readonly',
      },
    },
    plugins: {
      react: reactPlugin,
      'react-hooks': reactHooksPlugin,
    },
    settings: {
      react: { version: '18.2' },
    },
    rules: {
      // Basics
      ...js.configs.recommended.rules,
      'no-unused-vars': ['error', {
        argsIgnorePattern: '^_',
        varsIgnorePattern: '^_',
        destructuredArrayIgnorePattern: '^_',
        ignoreRestSiblings: true,
      }],
      'no-console': 'off', // console allowed
      'no-debugger': 'warn',
      'no-constant-condition': ['error', { checkLoops: false }],
      'prefer-const': 'error',

      // --- React ---
      'react/jsx-uses-vars': 'error',    // JSX use counts, else no-unused-vars false positives
      'react/jsx-uses-react': 'off',     // not needed since React 17
      'react/react-in-jsx-scope': 'off', // not needed since React 17
      'react/prop-types': 'off',         // PropTypes optional
      'react/display-name': 'off',       // memo components set it by hand

      // React Hooks
      'react-hooks/rules-of-hooks': 'error',     // call order
      'react-hooks/exhaustive-deps': 'warn',     // complete deps

      // Relaxed rules
      'no-empty': ['warn', { allowEmptyCatch: true }],
      'no-prototype-builtins': 'off',
      'no-async-promise-executor': 'warn',

      'no-case-declarations': 'error',
      'no-constant-binary-expression': 'error',
    },
  },

  // ===== Main process (electron/) =====
  {
    files: ['electron/**/*.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'commonjs', // CommonJS
      globals: {
        ...globals.node,
        __dirname: 'readonly',
        __filename: 'readonly',
      },
    },
    rules: {
      ...js.configs.recommended.rules,
      'no-unused-vars': ['error', {
        argsIgnorePattern: '^_',
        varsIgnorePattern: '^_',
        ignoreRestSiblings: true,
      }],
      'no-console': 'off',
      'no-constant-condition': ['error', { checkLoops: false }],
      'prefer-const': 'error',
      'no-empty': ['warn', { allowEmptyCatch: true }],
      'no-prototype-builtins': 'off',
    },
  },

  // ===== Preloads (electron/preloads/) =====
  // Preloads run in the renderer context and have window
  {
    files: ['electron/preloads/**/*.js'],
    languageOptions: {
      globals: {
        window: 'readonly',
      },
    },
  },

  // ===== T-Caption extension (extension/) =====
  // src/ runs in the browser / extension pages (ESM, bundled by esbuild);
  // test/ and scripts/ run under vitest / Electron.
  {
    files: ['extension/src/**/*.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: {
        ...globals.browser,
        ...globals.webextensions,
      },
    },
    rules: {
      ...js.configs.recommended.rules,
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', ignoreRestSiblings: true }],
      'no-console': 'off',
      'no-constant-condition': ['error', { checkLoops: false }],
      'prefer-const': 'error',
      'no-empty': ['warn', { allowEmptyCatch: true }],
    },
  },
  {
    files: ['extension/test/**/*.js', 'extension/scripts/**/*.{js,mjs}'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: {
        ...globals.node,
        ...globals.browser,
      },
    },
    rules: {
      ...js.configs.recommended.rules,
      'no-console': 'off',
      'no-empty': ['warn', { allowEmptyCatch: true }],
    },
  },

  // ===== Config files and scripts =====
  {
    files: ['vite.config.js', 'scripts/**/*.js', 'eslint.config.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: {
        ...globals.node,
      },
    },
    rules: {
      ...js.configs.recommended.rules,
      'no-console': 'off',
    },
  },
];
