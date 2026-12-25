/**
 * After a run of many files: keeps which of them passed, each by the value of all it depends on, for `npm run check`
 * (`scripts/checks`). Listed first in `vitest.config.ts`, so its end comes last: a run whose values nobody reads
 * (`testing/unread/check.ts`) ends before it, and keeps nothing.
 */
import { lstatSync } from 'node:fs';
import path from 'node:path';
import type { TestProject } from 'vitest/node';
import { cacheFolder, filesOf, testInputs } from '../../scripts/checks/inputs.mjs';
import { Passed } from '../../scripts/checks/passed.mjs';

const ROOT = path.join(import.meta.dirname, '../..');
/** Working out the values takes a second or two, more than a carrier's own tests. */
const FEW_FILES = 100;

export default function setup({ vitest }: TestProject): (() => void) | undefined {
  const { testNamePattern, watch } = vitest.config;
  if (testNamePattern || watch || process.env.CI || (!process.env.CHECK && vitest.state.getPaths().length < FEW_FILES)) return undefined;
  const started = Date.now();
  const cache = cacheFolder(ROOT);
  if (!cache) return undefined;
  const before = testInputs(ROOT, { cache });
  const values = new Map(before.files.map((file) => [file, before.value(file)]));
  return () => {
    if (vitest.state.getUnhandledErrors().length) return;
    const ids = filesOf(ROOT);
    const after = testInputs(ROOT, { ids, cache });
    // A file written during the run may have been read before or after.
    const written = new Set([...ids.keys()].filter((file) => lstatSync(path.join(ROOT, file)).ctimeMs >= started));
    const stands = (file: string) => !written.size || !after.of(file).some((name) => name.endsWith('/') ? [...written].some((other) => name === './' || other.startsWith(name)) : written.has(name));
    const passed = vitest.state.getTestModules()
      .filter((module) => module.state() === 'passed')
      .map((module) => path.relative(ROOT, module.moduleId))
      .filter((file) => values.has(file) && values.get(file) === after.value(file) && stands(file));
    new Passed(cache, 'tests').add(passed.map((file) => values.get(file)!));
  };
}
