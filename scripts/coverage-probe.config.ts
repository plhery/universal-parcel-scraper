import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
// Tests read the whole table from source; a bundle picks its `#catalog` file by the package's `imports` conditions.
const resolve = { alias: { '#catalog': fileURLToPath(new URL('../generated/catalog.ts', import.meta.url)) } };
export default defineConfig({ resolve, test: { include: ['scripts/coverage-probe.run.ts'], environment: 'node', fileParallelism: false, testTimeout: 600_000 } });
