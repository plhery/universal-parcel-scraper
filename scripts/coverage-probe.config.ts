import { defineConfig } from 'vitest/config';
import { sourceImports as resolve } from '../testing/sourceImports.js';
export default defineConfig({ resolve, test: { include: ['scripts/coverage-probe.run.ts'], environment: 'node', fileParallelism: false, testTimeout: 600_000 } });
