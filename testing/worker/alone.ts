/** How each test file loads modules (`vitest.config.ts`). Most share what their worker has loaded, as Node loaded it (`native.mjs`). */
import { globSync, readFileSync } from 'node:fs';
import path from 'node:path';

/** A call that replaces modules, for the files that come after it in the same process too. */
export const REPLACES_MODULES = /\bvi(?:test)?\.(?:(?:do)?(?:un)?mock|resetModules)\b/i;

/** What Node's loader cannot do: load a module a second time, or change what one exports. */
export const CHANGES_MODULES = /\bvi(?:test)?\.resetModules\b|\bimport \* as (\w+) from '\.[\s\S]*?\bvi(?:test)?\.spyOn\(\1,/;

/** The compilers, whose program of every source is more than a gigabyte: it goes with the process that made it. */
export const COMPILES = /\bfrom '(?:typescript|esbuild)'/;

/**
 * The test files that need a fresh copy of every module, because they replace some, or that leave much behind: `alone`
 * gets a process for each, `changing` vitest's own loader as well.
 */
export function ownProcess(root: string): { alone: string[]; changing: string[] } {
  const alone: string[] = [];
  const changing: string[] = [];
  for (const file of globSync('**/*.test.ts', { cwd: root, exclude: ['node_modules', 'dist', '**/*.live.test.ts'] })) {
    const source = readFileSync(path.join(root, file), 'utf8');
    if (CHANGES_MODULES.test(source)) changing.push(file);
    else if (REPLACES_MODULES.test(source) || COMPILES.test(source)) alone.push(file);
  }
  return { alone, changing };
}
