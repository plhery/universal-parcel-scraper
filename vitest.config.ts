import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { aloneFiles } from './testing/worker/alone.js';
// Tests read the whole table from source; a bundle picks its `#catalog` file by the package's `imports` conditions.
const resolve = { alias: { '#catalog': fileURLToPath(new URL('./generated/catalog.ts', import.meta.url)) } };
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
