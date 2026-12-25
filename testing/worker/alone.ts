/** Which test files run in a process of their own. The others share what their worker has loaded (`vitest.config.ts`). */
import { globSync, readFileSync } from 'node:fs';
import path from 'node:path';

/** A call that replaces modules, for the files that come after it in the same process too. */
export const REPLACES_MODULES = /\bvi(?:test)?\.(?:(?:do)?(?:un)?mock|resetModules)\b/i;

/** The test files that replace modules: each needs a fresh copy of every module. */
export const aloneFiles = (root: string): string[] => globSync('**/*.test.ts', { cwd: root, exclude: ['node_modules', 'dist', '**/*.live.test.ts'] })
  .filter((file) => REPLACES_MODULES.test(readFileSync(path.join(root, file), 'utf8')));
