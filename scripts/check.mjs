/**
 * The checks a change touches, the nearest first. What passed on this machine with the same files, imports and settings
 * is not run again (`checks/inputs.mjs`), so nothing has to say what changed.
 *
 *   npm run check             generated files, types, the nearest tests, lint, the other tests, the scripts' tests
 *   npm run check -- --near   leaves the other tests, and a lint of many files
 *   npm run check -- --list   only says what it would run
 *
 * Before a release everything runs: `npm test`, `npm run lint -- --all`, `npm run test:scripts`, `npm run test:package`.
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { cacheFolder, changedFiles, ownerOf, testInputs, treeValue } from './checks/inputs.mjs';
import { Passed } from './checks/passed.mjs';
import { lint, lintState } from './lint.mjs';

const root = path.join(import.meta.dirname, '..');
const args = new Set(process.argv.slice(2));
/** How many test files run first. */
const NEAR = 25;
/** The most files `--near` lints: more wait for the whole check. */
const FEW = 500;

const cache = cacheFolder(root);
const seconds = (since) => `${((performance.now() - since) / 1_000).toFixed(1)} s`;
const run = (command, ...rest) => spawnSync(command, rest, { cwd: root, stdio: 'inherit', env: { ...process.env, CHECK: '1' } }).status ?? 1;

/** A check of the whole tree at once, by what it reads of it. */
function whole(name, reads, ...command) {
  const passed = new Passed(cache, name);
  const value = () => treeValue(root, reads);
  const before = value();
  return { name, open: passed.has(before) ? 0 : 1, all: 1, run: () => { const status = run(...command); if (!status && value() === before) passed.add([before]); return status; } };
}

/** The test files that did not pass yet as they are, and the others of their carrier: its replies are judged together (`testing/unread`). */
function openTests() {
  const inputs = testInputs(root, { cache }), passed = new Passed(cache, 'tests');
  const open = new Set(inputs.files.filter((file) => !passed.has(inputs.value(file))));
  const owners = new Set([...open].map(ownerOf).filter(Boolean));
  const files = inputs.files.filter((file) => open.has(file) || owners.has(ownerOf(file)));
  // The nearest are the fewest imports away from what changed; of those, the ones that load least.
  const steps = inputs.steps(changedFiles(root)), away = new Map(files.map((file) => [file, [steps.get(file) ?? Infinity, inputs.of(file).length]]));
  const by = (one, other) => one === other ? 0 : one - other;
  files.sort((a, b) => by(away.get(a)[0], away.get(b)[0]) || by(away.get(a)[1], away.get(b)[1]));
  const near = new Set(files.slice(0, NEAR)), nearOwners = new Set([...near].map(ownerOf).filter(Boolean));
  for (const file of files) if (nearOwners.has(ownerOf(file))) near.add(file);
  return { all: inputs.files.length, near: [...near], far: files.filter((file) => !near.has(file)) };
}

/** The scripts' tests, which Node runs file by file. */
function scriptTests() {
  const passed = new Passed(cache, 'scripts');
  const values = () => { const inputs = testInputs(root, { cache }); return new Map(inputs.scripts.map((file) => [file, inputs.scriptValue(file)])); };
  const before = values(), open = [...before].filter(([, value]) => !passed.has(value));
  return { name: "scripts' tests", open: open.length, all: before.size, run: () => {
    const status = run(process.execPath, '--test', '--test-concurrency=4', ...open.map(([file]) => file));
    if (status) return status;
    const after = values();
    passed.add(open.filter(([file, value]) => after.get(file) === value).map(([, value]) => value));
    return 0;
  } };
}

const vitest = (files, all) => run('npx', 'vitest', 'run', ...(files.length === all ? [] : files));
const tests = openTests();
const { inputs: linted, passed: clean } = lintState();
const unlinted = linted.files.filter((file) => !clean.has(linted.value(file))).length, near = args.has('--near');
const source = (file) => /\.(?:ts|json)$/.test(file);

const steps = [
  whole('generated', (file) => !/\.test\.m?[jt]s$/.test(file), 'npm', 'run', '-s', 'test:generated'),
  whole('types', source, 'npm', 'run', '-s', 'typecheck'),
  { name: 'nearest tests', open: tests.near.length, all: tests.all, run: () => vitest(tests.near, tests.all) },
  ...near && unlinted > FEW ? [] : [{ name: 'lint', open: unlinted, all: linted.files.length, run: () => lint([]) }],
  ...near ? [] : [
    { name: 'other tests', open: tests.far.length, all: tests.all, run: () => vitest(tests.far, tests.all) },
    scriptTests(),
  ],
];
console.log(steps.map(({ name, open, all }) => `${name}: ${all === 1 ? open ? 'to run' : 'passed before' : `${open} of ${all} files`}`).join('\n'));
if (!args.has('--list')) for (const { name, open, run: start } of steps) {
  if (!open) continue;
  const since = performance.now(), status = await start();
  console.log(`${status ? '✗' : '✓'} ${name}, ${seconds(since)}\n`);
  if (status) { process.exitCode = status; break; }
}
