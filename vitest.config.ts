import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
// Tests read the whole table from source; a bundle picks its `#catalog` file by the package's `imports` conditions.
const resolve = { alias: { '#catalog': fileURLToPath(new URL('./generated/catalog.ts', import.meta.url)) } };
export default defineConfig({ resolve, test: { setupFiles: ['./testing/unread/setup.ts'], globalSetup: ['./testing/unread/check.ts'], include: ['**/*.test.ts'], exclude: ['**/*.live.test.ts', '**/node_modules/**', '**/dist/**'], environment: 'node', maxWorkers: 4, testTimeout: 30_000 } });
