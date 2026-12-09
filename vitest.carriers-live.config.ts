import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
// Tests read the whole table from source; a bundle picks its `#catalog` file by the package's `imports` conditions.
const resolve = { alias: { '#catalog': fileURLToPath(new URL('./generated/catalog.ts', import.meta.url)) } };
// Files run one after another. Isolating each one re-imported the shared modules for every file,
// most of which skip without live inputs, and that alone outgrew the canary's time limit.
export default defineConfig({ resolve, test: { include: ['carriers/**/*.live.test.ts', 'providers/**/*.live.test.ts', 'testing/**/*.live.test.ts'], environment: 'node', fileParallelism: false, isolate: false, maxConcurrency: 1, testTimeout: 60_000, reporters: ['default', './scripts/canary-report.mjs'] } });
