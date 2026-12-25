import { globSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { aloneFiles, REPLACES_MODULES } from './alone.js';
import { held, putBack } from './globals.js';

const root = path.resolve(import.meta.dirname, '../..');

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

describe('a test file that replaces modules', () => {
  it('runs in a process of its own', () => {
    for (const call of ["vi.mock('playwright-core')", 'vi.doMock(name, factory)', 'vi.resetModules()', 'vitest.doUnmock(name)']) expect(call).toMatch(REPLACES_MODULES);
    for (const call of ['vi.mocked(launch).mockReset()', 'vi.fn()', 'vi.restoreAllMocks()']) expect(call).not.toMatch(REPLACES_MODULES);
    expect(aloneFiles(root)).toContain(path.join('testing', 'adapterContextHttp.test.ts'));
  });

  it('calls vi itself: a helper would replace the modules of files that share their worker', () => {
    const helpers = globSync('**/*.ts', { cwd: root, exclude: ['node_modules', 'dist', 'coverage', '.private', '**/*.test.ts'] })
      .filter((file) => file !== path.join('testing', 'unread', 'setup.ts'))
      .filter((file) => {
        const source = readFileSync(path.join(root, file), 'utf8');
        return source.includes("'vitest'") && REPLACES_MODULES.test(source);
      });
    expect(helpers, 'call vi.mock, vi.doMock or vi.resetModules in the test file').toEqual([]);
  });
});
