import { defineConfig } from 'vitest/config';
import { sourceImports as resolve } from './testing/sourceImports.js';
import { ownProcess } from './testing/worker/alone.js';
const include = ['**/*.test.ts'];
const exclude = ['**/*.live.test.ts', '**/node_modules/**', '**/dist/**'];
// Node loads the sources itself, each carrier's when it is first asked for: through vitest's loader every adapter takes
// longer than most runs' tests.
const native = { execArgv: ['--import', new URL('./testing/worker/native.mjs', import.meta.url).href], experimental: { viteModuleRunner: false } };
// Test files share what their worker has loaded. One that replaces modules gets a process of its own, and one that
// changes them in place vitest's loader too.
const { alone, changing } = ownProcess(import.meta.dirname);
const watched = './testing/unread/setup.ts';
export default defineConfig({ resolve, test: {
  globalSetup: ['./testing/worker/passed.ts', './testing/unread/check.ts'], environment: 'node', maxWorkers: 4, testTimeout: 30_000,
  projects: [
    { test: { name: 'changing', include: changing, exclude, setupFiles: [watched, './testing/unread/mock.ts'] } },
    { test: { ...native, name: 'alone', include: alone, exclude, setupFiles: [watched] } },
    { test: { ...native, name: 'shared', include, exclude: [...exclude, ...alone, ...changing], isolate: false, setupFiles: [watched, './testing/worker/setup.ts'] } },
  ],
} });
