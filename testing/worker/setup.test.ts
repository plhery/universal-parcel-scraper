import { globSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CHANGES_MODULES, COMPILES, ownProcess, REPLACES_MODULES } from './alone.js';
import { held, putBack } from './globals.js';
import { withoutParameterProperties } from './parameterProperties.mjs';

const root = path.resolve(import.meta.dirname, '../..');
const { alone, changing } = ownProcess(root);

describe('a test file that shares its worker', () => {
  it('has what it left changed named and put back', () => {
    const before = held();
    expect(putBack(before)).toEqual([]);

    const { fetch, JSON: { parse } } = globalThis;
    const listener = () => {};
    globalThis.fetch = () => Promise.reject(new Error('no request'));
    JSON.parse = () => null;
    process.env.LEFT_BY_A_TEST = '1';
    Object.assign(globalThis, { leftByATest: true });
    process.once('SIGUSR2', listener);

    expect(putBack(before)).toEqual(['JSON.parse', 'fetch', 'leftByATest', 'process.env.LEFT_BY_A_TEST', 'the listeners of process for SIGUSR2']);
    expect([globalThis.fetch, JSON.parse]).toEqual([fetch, parse]);
    expect('leftByATest' in globalThis || 'LEFT_BY_A_TEST' in process.env || process.listeners('SIGUSR2').includes(listener)).toBe(false);
    expect(putBack(before)).toEqual([]);
  });
});

describe("a source loaded by Node's loader", () => {
  const load = (text: string) => withoutParameterProperties('source.ts', text);

  it('has its parameter properties assigned, on the line where the body of the constructor opens', () => {
    expect(load('class A {\n  constructor(private readonly a: { b?: string } = {}, c: number) {}\n}')).toBe('class A {\n  constructor(                 a: { b?: string } = {}, c: number) { this.a = a;}\n}');
    expect(load('class A extends B {\n  constructor(readonly a: string, public b = 1) {\n    super(a);\n    this.go();\n  }\n}'))
      .toBe('class A extends B {\n  constructor(         a: string,        b = 1) {\n    super(a); this.a = a; this.b = b;\n    this.go();\n  }\n}');
  });

  it('stays as written without any', () => {
    for (const source of ['class A { private a = 1; constructor(b: number) { this.a = b; } }', "const text = 'constructor(private a)';"]) expect(load(source)).toBe(source);
  });
});

describe('a test file that replaces modules', () => {
  it('runs in a process of its own', () => {
    for (const call of ["vi.mock('playwright-core')", 'vi.doMock(name, factory)', 'vi.resetModules()', 'vitest.doUnmock(name)']) expect(call).toMatch(REPLACES_MODULES);
    for (const call of ['vi.mocked(launch).mockReset()', 'vi.fn()', 'vi.restoreAllMocks()']) expect(call).not.toMatch(REPLACES_MODULES);
    expect(alone).toContain(path.join('testing', 'adapterContextHttp.test.ts'));
  });

  it("takes vitest's own loader when it loads a module again or changes one in place", () => {
    const spy = (name: string) => `import * as browser from '../browser.js';\nimport { TRAWL } from '../trawl.js';\nit('asks', () => { vi.spyOn(${name}, 'open'); });`;
    expect(spy('browser')).toMatch(CHANGES_MODULES);
    expect('vi.resetModules()').toMatch(CHANGES_MODULES);
    for (const source of [spy('TRAWL'), "vi.mock('playwright-core')"]) expect(source).not.toMatch(CHANGES_MODULES);
    expect(changing).toContain(path.join('places', 'trackingLocation.test.ts'));
    expect(alone.filter((file) => changing.includes(file))).toEqual([]);
  });

  it('calls vi itself: a helper would replace the modules of files that share their worker', () => {
    const helpers = globSync('**/*.ts', { cwd: root, exclude: ['node_modules', 'dist', 'coverage', '.private', '**/*.test.ts'] })
      .filter((file) => file !== path.join('testing', 'unread', 'mock.ts'))
      .filter((file) => {
        const source = readFileSync(path.join(root, file), 'utf8');
        return source.includes("'vitest'") && REPLACES_MODULES.test(source);
      });
    expect(helpers, 'call vi.mock, vi.doMock or vi.resetModules in the test file').toEqual([]);
  });
});

it('a test file that compiles the sources leaves no program of them behind in a shared worker', () => {
  expect("import ts from 'typescript';").toMatch(COMPILES);
  expect(alone).toContain(path.join('testing', 'adapterBrowserSource.test.ts'));
});
