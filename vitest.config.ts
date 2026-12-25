import { defineConfig } from 'vitest/config';
import { sourceImports as resolve } from './testing/sourceImports.js';
import { aloneFiles } from './testing/worker/alone.js';
const include = ['**/*.test.ts'];
const exclude = ['**/*.live.test.ts', '**/node_modules/**', '**/dist/**'];
// Test files share what their worker has loaded: many of them load every adapter, which takes longer than their tests.
// A file that replaces modules gets a process of its own.
const alone = aloneFiles(import.meta.dirname);
export default defineConfig({ resolve, test: {
  globalSetup: ['./testing/unread/check.ts'], setupFiles: ['./testing/unread/setup.ts'], environment: 'node', maxWorkers: 4, testTimeout: 30_000,
  projects: [
    { test: { name: 'alone', include: alone, exclude } },
    { test: { name: 'shared', include, exclude: [...exclude, ...alone], isolate: false, setupFiles: ['./testing/worker/setup.ts'] } },
  ],
} });
