/**
 * Lints the files that no run on this machine found clean with the same text and the same imported types
 * (`checks/inputs.mjs`).
 *
 *   npm run lint                 the files that are new to the linter
 *   npm run lint -- --all        every file, as GitHub does
 *   npm run lint -- carriers/x   those, every time
 */
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { cacheFolder, lintInputs } from './checks/inputs.mjs';
import { Passed } from './checks/passed.mjs';
import { loadedByBrowser } from './eslint-browser-imports.mjs';

const root = path.join(import.meta.dirname, '..');
/** The files one ESLint run takes. It holds the types of all it is given, and those of every carrier at once are 11 GB. */
const PART = 4_000;
/** A runner of GitHub's is there for this alone and takes two parts at a time; a machine others work on takes one. */
const AT_ONCE = process.env.CI ? Math.min(2, availableParallelism()) : 1;

/** What decides the linter's answer on each file. The rule on browser imports asks who loads the file, too. */
export function lintState() {
  const cache = cacheFolder(root), browser = loadedByBrowser(root);
  return { inputs: lintInputs(root, ts, { cache, context: (file) => browser.has(file) ? 'browser' : '' }), passed: new Passed(cache, 'lint') };
}

/** One ESLint run: its exit code, and the files it found nothing in. */
async function eslint(files, clean) {
  const command = spawn(process.execPath, ['--max-old-space-size=8192', 'node_modules/eslint/bin/eslint.js', ...files, '--max-warnings=0', '--format', './scripts/checks/lint-format.mjs'],
    { cwd: root, stdio: ['ignore', 'inherit', 'inherit'], env: { ...process.env, LINT_CLEAN: clean } });
  const [status] = await once(command, 'close');
  // No list: it stopped before the end.
  try { return { status: status ?? 1, clean: JSON.parse(readFileSync(clean, 'utf8')) }; } catch { return { status: status || 1, clean: [] }; }
}

export async function lint(args) {
  const named = args.filter((arg) => arg !== '--all');
  const { inputs, passed } = lintState();
  const values = new Map(inputs.files.map((file) => [file, inputs.value(file)]));
  const files = args.includes('--all') || process.env.CI ? inputs.files : inputs.files.filter((file) => !passed.has(values.get(file)));
  if (!named.length && !files.length) { console.log(`Lint: all ${inputs.files.length} files were clean before with the same text and types.`); return 0; }
  if (!named.length) console.log(`Lint: ${files.length} of ${inputs.files.length} files.`);
  const parts = named.length ? [named] : Array.from({ length: Math.ceil(files.length / PART) }, (_, part) => files.slice(part * PART, (part + 1) * PART));
  const folder = mkdtempSync(path.join(tmpdir(), 'lint-')), runs = [], waiting = [...parts.entries()];
  try {
    await Promise.all(Array.from({ length: AT_ONCE }, async () => {
      for (let next; (next = waiting.shift());) runs.push(await eslint(next[1], path.join(folder, `${next[0]}.json`)));
    }));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
  const after = lintState().inputs;
  passed.add(runs.flatMap(({ clean }) => clean).filter((file) => values.has(file) && values.get(file) === after.value(file)).map((file) => values.get(file)));
  return Math.max(...runs.map(({ status }) => status));
}

if (process.argv[1] === import.meta.filename) process.exitCode = await lint(process.argv.slice(2));
