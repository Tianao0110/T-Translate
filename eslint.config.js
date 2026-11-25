// eslint.config.js
// ESLint flat config for T-Translate (Electron + React + Vite)
//
// 策略: 宽松起步，不阻塞开发
//   - 只报真正的 bug (未使用变量、未定义变量等)
//   - React hooks 规则 (防止内存泄漏)
//   - 不强制代码风格 (由 Prettier 负责)

import js from '@eslint/js';
import globals from 'globals';
import reactPlugin from 'eslint-plugin-react';
import reactHooksPlugin from 'eslint-plugin-react-hooks';

export default [
  // 全局忽略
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

  // ========== 渲染进程 (src/) ==========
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
        ...globals.node, // Electron renderer 启用了 nodeIntegration，需要 Node 全局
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
      // --- 基础质量 ---
      ...js.configs.recommended.rules,
      'no-unused-vars': ['error', {
        argsIgnorePattern: '^_',
        varsIgnorePattern: '^_',
        destructuredArrayIgnorePattern: '^_',
        ignoreRestSiblings: true,
      }],
      'no-console': 'off', // 允许 console (项目有自己的 logger)
      'no-debugger': 'warn',
      'no-constant-condition': ['error', { checkLoops: false }],
      'prefer-const': 'error',

      // --- React ---
      'react/jsx-uses-vars': 'error',    // JSX 引用即使用——没有它，组件/图标全报 no-unused-vars 误报
      'react/jsx-uses-react': 'off',     // React 17+ 不需要
      'react/react-in-jsx-scope': 'off', // React 17+ 不需要
      'react/prop-types': 'off',         // 不强制 PropTypes
      'react/display-name': 'off',       // memo 组件已手动设置

      // --- React Hooks (重要!) ---
      'react-hooks/rules-of-hooks': 'error',     // hooks 调用规则
      'react-hooks/exhaustive-deps': 'warn',     // deps 数组完整性

      // --- 放宽的规则 ---
      'no-empty': ['warn', { allowEmptyCatch: true }],
      'no-prototype-builtins': 'off',
      'no-async-promise-executor': 'warn',

      // 存量已清零（document-parser 的 5 处 case 声明已加块作用域），恢复 error 防线
      'no-case-declarations': 'error',
      // 最后一处存量（logger.js 的 ?? 链）已修，恢复 error 防线
      'no-constant-binary-expression': 'error',
    },
  },

  // ========== 主进程 (electron/) ==========
  {
    files: ['electron/**/*.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'commonjs', // 主进程用 CommonJS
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

  // ========== Preload 脚本 (electron/preloads/) ==========
  // preload 在 renderer context 跑，有 window 全局
  {
    files: ['electron/preloads/**/*.js'],
    languageOptions: {
      globals: {
        window: 'readonly',
      },
    },
  },

  // ========== 浏览器插件 T-Caption (extension/) ==========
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

  // ========== 配置文件 / 脚本 ==========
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
