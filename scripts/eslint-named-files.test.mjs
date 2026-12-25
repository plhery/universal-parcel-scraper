import assert from 'node:assert/strict';
import { globSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import ts from 'typescript';
import { namedFiles, typeInformation } from './eslint-named-files.mjs';

const root = mkdtempSync(path.join(tmpdir(), 'named-files-'));
after(() => rmSync(root, { recursive: true, force: true }));
const files = {
  'tsconfig.json': '{ "compilerOptions": { "strict": true, "module": "NodeNext", "types": [] }, "include": ["**/*.ts"] }',
  'carriers/one/adapter.ts': "import { code } from '../../core/code.js';\nexport const one = code();",
  'carriers/one/adapter.test.ts': "import './adapter.js';",
  'carriers/one/statuses.json': '{}',
  'carriers/two/adapter.ts': 'export const two = 2;',
  'core/code.ts': "export const code = (): string => '1';",
  'scripts/tool.mjs': 'export {};',
};
for (const [name, source] of Object.entries(files)) {
  mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
  writeFileSync(path.join(root, name), source);
}

const command = (...args) => ['node', '/node_modules/eslint/bin/eslint.js', ...args.map((arg) => arg.startsWith('-') || arg.includes('*') ? arg : path.join(root, arg))];
const named = (...args) => namedFiles(command(...args), root)?.map((file) => path.relative(root, file).split(path.sep).join('/')).sort() ?? null;

describe('the files a lint command names', () => {
  it('reads files and the folders they are in', () => {
    assert.deepEqual(named('carriers/one'), ['carriers/one/adapter.test.ts', 'carriers/one/adapter.ts']);
    assert.deepEqual(named('carriers/two/adapter.ts', 'core', '--max-warnings=0'), ['carriers/two/adapter.ts', 'core/code.ts']);
  });

  it('leaves the rest to the project service', () => {
    assert.equal(named(), null);
    assert.equal(named('.'), null);
    assert.equal(named('scripts/tool.mjs'), null);
    assert.equal(named('carriers/three'), null);
    assert.equal(named('carriers/*/adapter.ts'), null);
    for (const option of ['--fix', '--fix-dry-run', '--cache', '--concurrency=4', '--stdin', '--print-config']) assert.equal(named('carriers/one', option), null);
    assert.equal(namedFiles(['node', '/extensions/vscode-eslint/server/out/eslintServer.js', path.join(root, 'core')], root), null);
    assert.deepEqual(typeInformation(root, command('.')), { projectService: true, tsconfigRootDir: root });
  });
});

it('gives a named file the types of what it imports, and opens no other', () => {
  const { programs: [program] } = typeInformation(root, command('carriers/one/adapter.ts'));
  const source = program.getSourceFile(path.join(root, 'carriers/one/adapter.ts'));
  const [{ declarationList }] = source.statements.filter(ts.isVariableStatement);
  const checker = program.getTypeChecker();
  assert.equal(checker.typeToString(checker.getTypeAtLocation(declarationList.declarations[0])), 'string');
  assert.deepEqual(program.getRootFileNames().map((file) => path.basename(file)), ['adapter.ts']);
  assert.equal(program.getSourceFile(path.join(root, 'carriers/two/adapter.ts')), undefined);
});

// Such a file would change the types of files that don't import it, which a lint run on named files would not see.
it('holds: no file of the project declares globals', () => {
  const project = path.join(import.meta.dirname, '..');
  const declaring = globSync('**/*.ts', { cwd: project, exclude: ['node_modules', 'dist', '.private', 'coverage'] })
    .filter((file) => /^\s*declare\s+(?:global|module)\b/m.test(readFileSync(path.join(project, file), 'utf8')));
  assert.deepEqual(declaring, []);
});
