import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import ts from 'typescript';
import { cacheFolder, changedFiles, lintInputs, namesIn, testInputs } from './checks/inputs.mjs';
import { Passed } from './checks/passed.mjs';

const root = mkdtempSync(path.join(tmpdir(), 'checks-'));
after(() => rmSync(root, { recursive: true, force: true }));
const write = (name, text) => { mkdirSync(path.dirname(path.join(root, name)), { recursive: true }); writeFileSync(path.join(root, name), text); };
const files = {
  '.gitignore': 'node_modules\n',
  'node_modules/.package-lock.json': '{ "version": "1.0.0", "packages": { "node_modules/luxon": { "version": "3.7.2" } } }',
  'vitest.config.ts': 'export default {};',
  'eslint.config.mjs': 'export default [];',
  'tsconfig.json': '{}',
  'testing/worker/setup.ts': "import { held } from './globals.js';\nheld();",
  'testing/worker/globals.ts': 'export const held = (): void => {};',
  'testing/unread/track.ts': 'export {};',
  'testing/unread/setup.ts': "import { writeFileSync } from 'node:fs';",
  'testing/unread/baseline.json': '{ "carriers/one": ["a"] }',
  'core/transport/xml.ts': 'export {};',
  'core/deep.ts': "export const deep = (): string => 'deep';",
  'core/code.ts': "import { deep } from './deep.js';\nexport const code = (): string => deep();",
  'core/guess.ts': "import { deep } from './deep.js';\nexport const guess = () => ({ deep: deep() });",
  'core/user.ts': "import { guess } from './guess.js';\nexport const user = (): string => guess().deep;",
  'lists/all.test.ts': "import { readdirSync } from 'node:fs';\nreaddirSync(new URL('../carriers/', import.meta.url));",
  'core/any.test.ts': 'const name = String(process.env.PICKED); await import(name);',
  'core/code.test.ts': "import { code } from './code.js';\ncode();",
  'carriers/one/parser.ts': "import statuses from './statuses.json' with { type: 'json' };\nimport { code } from '../../core/code.js';\nexport const parse = (): string => `${code()}${statuses.a}`;",
  'carriers/one/statuses.json': '{ "a": 1 }',
  'carriers/one/adapter.test.ts': "import { parse } from './parser.js';\nparse();",
  'carriers/one/fixtures/a.json': '1',
  'carriers/two/parser.test.ts': "import { readFileSync } from 'node:fs';\nfor (const day of [1, 2]) readFileSync(new URL(`../three/fixtures/day-${day}.json`, import.meta.url));",
  'carriers/four/parser.test.ts': "import { readFileSync } from 'node:fs';\nconst fixture = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url));\nfixture('../../three/fixtures/day-1.json');",
  'carriers/four/fixtures/b.json': '1',
  'carriers/three/fixtures/day-1.json': '1',
  'carriers/three/parser.ts': 'export const three = 3;',
  'carriers/three/README.md': 'three',
};
for (const [name, text] of Object.entries(files)) write(name, text);
execFileSync('git', ['init', '-q', root]);
execFileSync('git', ['-C', root, 'add', '.']);

/** Which files' values a change moves. It is undone after it. */
function moved(inputs, change) {
  const values = () => { const { files: all, value } = inputs(); return new Map(all.map((file) => [file, value(file)])); };
  const before = values();
  change();
  const now = values();
  execFileSync('git', ['-C', root, 'clean', '-fdq']);
  for (const [name, text] of Object.entries(files)) write(name, text);
  delete process.env.PICKED;
  assert.deepEqual(values(), before);
  return [...now].filter(([file, value]) => before.get(file) !== value).map(([file]) => file).sort();
}
const movedTests = (name, text = `${files[name] ?? ''}\n`) => moved(() => testInputs(root), () => write(name, text));
const movedLint = (name, text = `${files[name] ?? ''}\n`) => moved(() => lintInputs(root, ts), () => write(name, text)).filter((file) => file !== name);

describe('what a test depends on', () => {
  it('is all it loads, however far, and the folder of its carrier', () => {
    assert.deepEqual(movedTests('core/deep.ts'), ['carriers/one/adapter.test.ts', 'core/any.test.ts', 'core/code.test.ts']);
    assert.deepEqual(movedTests('carriers/one/statuses.json'), ['carriers/one/adapter.test.ts', 'core/any.test.ts', 'lists/all.test.ts']);
    assert.deepEqual(movedTests('carriers/one/fixtures/a.json'), ['carriers/one/adapter.test.ts', 'core/any.test.ts', 'lists/all.test.ts']);
    assert.deepEqual(movedTests('core/code.test.ts'), ['core/any.test.ts', 'core/code.test.ts']);
  });

  it('is the files it names by a path, half of one or one from the folder it reads, and the folders', () => {
    assert.deepEqual(movedTests('carriers/three/fixtures/day-1.json'), ['carriers/four/parser.test.ts', 'carriers/two/parser.test.ts', 'core/any.test.ts', 'lists/all.test.ts']);
    assert.deepEqual(movedTests('carriers/three/fixtures/day-2.json', '2'), ['carriers/two/parser.test.ts', 'core/any.test.ts', 'lists/all.test.ts']);
    assert.deepEqual(movedTests('carriers/three/README.md'), ['core/any.test.ts', 'lists/all.test.ts']);
  });

  it('is no variable the commands set themselves', () => {
    assert.deepEqual(namesIn("process.env.CHECK; process.env.NODE_ENV; process.env['TRAWL_URL']").variables, ['TRAWL_URL']);
  });

  it('is what each run does around it, the packages and the variables its code reads', () => {
    const all = ['carriers/four/parser.test.ts', 'carriers/one/adapter.test.ts', 'carriers/two/parser.test.ts', 'core/any.test.ts', 'core/code.test.ts', 'lists/all.test.ts'];
    for (const name of ['vitest.config.ts', 'testing/worker/globals.ts', 'testing/unread/setup.ts']) assert.deepEqual(movedTests(name), all, name);
    assert.deepEqual(movedTests('node_modules/.package-lock.json', files['node_modules/.package-lock.json'].replace('3.7.2', '3.7.3')), all);
    assert.deepEqual(movedTests('node_modules/.package-lock.json', files['node_modules/.package-lock.json'].replace('1.0.0', '1.0.1')), []);
    assert.deepEqual(moved(() => testInputs(root), () => { process.env.PICKED = '1'; }), all);
  });

  it('is what the unread check says of its own carrier only', () => {
    assert.deepEqual(movedTests('testing/unread/baseline.json', '{ "carriers/one": ["b"] }'), ['carriers/one/adapter.test.ts', 'core/any.test.ts']);
    assert.deepEqual(movedTests('testing/unread/baseline.json', '{ "carriers/one": ["a"], "carriers/five": ["a"] }'), ['core/any.test.ts']);
  });

  it('is a folder of the package that a path is put together with', () => {
    const { rooted } = namesIn("import { readFileSync } from 'node:fs'; readFileSync(path.join(root, 'carriers', id, 'status', '.github/a.yml'));", new Set(['carriers', '.github']));
    assert.deepEqual(rooted, ['carriers', '.github/a.yml']);
  });

  it('reads no path out of a regular expression', () => {
    assert.deepEqual(namesIn("/^import(?:ed)?[./]x/.test(a); const b = '.'; f('./x.js', `../y/${b}`, '..');").paths, ['./x.js', '../y/', '..']);
    assert.equal(namesIn("/cleared for import(?:, x)/; import('./a.js')").computed, false);
    assert.equal(namesIn('await import(path.join(a, b))').computed, true);
  });
});

describe('the tests nearest to a change', () => {
  it('are the fewest imports away from it', () => {
    const nearest = (...changed) => { const { files: all, steps } = testInputs(root), found = steps(changed); return Object.fromEntries(all.filter((file) => found.has(file)).map((file) => [file, found.get(file)])); };
    assert.deepEqual(nearest('core/deep.ts'), { 'carriers/one/adapter.test.ts': 3, 'core/code.test.ts': 2 });
    assert.deepEqual(nearest('core/deep.ts', 'core/code.test.ts'), { 'carriers/one/adapter.test.ts': 3, 'core/code.test.ts': 0 });
    assert.deepEqual(nearest('carriers/three/fixtures/day-1.json'), { 'carriers/four/parser.test.ts': 1, 'carriers/two/parser.test.ts': 2, 'lists/all.test.ts': 2 });
    assert.deepEqual(nearest('gone.ts'), {});
  });

  it('go by what is not committed yet, or else by what the branch wrote', () => {
    const git = (...args) => execFileSync('git', ['-C', root, '-c', 'user.name=a', '-c', 'user.email=a@example.com', '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', ...args]);
    const commit = () => git('commit', '-q', '-a', '-m', 'a');
    commit();
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    assert.deepEqual(changedFiles(root), []);
    write('core/deep.ts', files['core/deep.ts'].replace("'deep'", "'deeper'"));
    commit();
    assert.deepEqual(changedFiles(root), ['core/deep.ts']);
    write('core/new.ts', '');
    write('core/code.ts', '');
    assert.deepEqual(changedFiles(root), ['core/code.ts', 'core/new.ts']);
    rmSync(path.join(root, 'core/new.ts'));
    git('reset', '-q', '--hard', 'origin/main');
  });
});

describe('what lint depends on', () => {
  const typed = (name, text) => movedLint(name, text).filter((file) => !file.endsWith('.mjs'));

  it('is the types a file imports, not how the other file makes them', () => {
    assert.deepEqual(typed('core/deep.ts', "export const deep = (): string => 'other';"), []);
    assert.deepEqual(typed('core/deep.ts', 'export const deep = (): number => 1;'), ['core/code.ts', 'core/guess.ts', 'core/user.ts']);
    assert.deepEqual(typed('core/code.ts'), []);
  });

  it('is the text of a file whose types only its code tells, and what they are made of', () => {
    assert.deepEqual(typed('core/guess.ts'), ['core/user.ts']);
    assert.deepEqual(typed('carriers/one/statuses.json', '{ "a": "1" }'), ['carriers/one/parser.ts']);
  });

  it('is the settings, for every file, and a declaration that holds everywhere', () => {
    const every = lintInputs(root, ts).files.length;
    for (const name of ['eslint.config.mjs', 'tsconfig.json']) assert.equal(moved(() => lintInputs(root, ts), () => write(name, `${files[name]}\n`)).length, every, name);
    assert.equal(moved(() => lintInputs(root, ts), () => write('core/deep.ts', `${files['core/deep.ts']}\ndeclare global { var a: string; }`)).length, every);
  });
});

it('the checks that passed are known to the next command, whole lines only', () => {
  const cache = cacheFolder(root), value = 'a'.repeat(32);
  assert.equal(new Passed(cache, 'tests').has(value), false);
  new Passed(cache, 'tests').add([value]);
  appendFileSync(path.join(cache, 'tests.txt'), 'b'.repeat(20));
  new Passed(cache, 'tests').add(['c'.repeat(32)]);
  const passed = new Passed(cache, 'tests');
  assert.deepEqual([value, 'b'.repeat(20), 'c'.repeat(32)].map((one) => passed.has(one)), [true, false, true]);
  assert.equal(new Passed(null, 'tests').has(value), false);
});
