import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { loadedOnFirstUse } from './lazy-modules.mjs';

const COMPILED = `/* A compiled list. */
import { shared } from '../core/shared.js';
import { map as acme } from '../carriers/acme/list.js';
import { map as fourYou, other } from '../carriers/4-you/list.js';
import { map as broken } from '../carriers/broken/list.js';
import { map as everywhere } from '../carriers/everywhere/list.js';
export const LISTS = {
    // The first ones, and a comment with a "quote".
    '4-you': fourYou, other, acme, /* twice */ "acme-north": acme,
    broken,
    shared, everywhere
};
export const DEFAULT = everywhere;
`;

test('an entry loads its module when it is first read, and gives what an import of it gives', async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'parcel-lists-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (file, text) => { mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); writeFileSync(path.join(root, file), text); };
  const loaded = globalThis.loadedLists = [];
  t.after(() => { delete globalThis.loadedLists; });
  write('package.json', '{"type":"module"}');
  write('core/shared.js', "export const shared = 'shared';\n");
  for (const id of ['4-you', 'acme', 'everywhere']) {
    write(`carriers/${id}/list.js`, `globalThis.loadedLists.push('${id}');\nexport const map = { id: '${id}' };\nexport const other = { of: '${id}' };\n`);
  }
  write('carriers/broken/list.js', "throw new Error('synthetic broken module');\n");
  write('generated/lists.js', loadedOnFirstUse(COMPILED, 'LISTS = {'));
  const load = file => import(pathToFileURL(path.join(root, file)).href);

  const { LISTS, DEFAULT } = await load('generated/lists.js');
  // The module other code reads as well is still loaded at once.
  assert.deepEqual(loaded, ['everywhere']);
  assert.deepEqual(Object.keys(LISTS), ['4-you', 'other', 'acme', 'acme-north', 'broken', 'shared', 'everywhere']);
  assert.equal(LISTS.everywhere, DEFAULT);
  assert.equal(LISTS.shared, 'shared');
  assert(Object.hasOwn(LISTS, 'acme') && !Object.hasOwn(LISTS, 'elsewhere'));
  assert.deepEqual(loaded, ['everywhere']);

  assert.equal(LISTS.acme, (await load('carriers/acme/list.js')).map);
  assert.equal(LISTS['acme-north'], LISTS.acme);
  assert.deepEqual(loaded, ['everywhere', 'acme']);
  assert.throws(() => LISTS.broken, /synthetic broken module/);
  assert.deepEqual([LISTS['4-you'], LISTS.other], [{ id: '4-you' }, { of: '4-you' }]);
  assert.deepEqual(loaded, ['everywhere', 'acme', '4-you']);
});

test('a module written another way stops the build', () => {
  assert.throws(() => loadedOnFirstUse(COMPILED, 'MAPS = {'), /Not one "MAPS = \{"/);
  assert.throws(() => loadedOnFirstUse(COMPILED.replace('    broken,', '    broken: wrapped(broken),'), 'LISTS = {'), /is no plain name: broken: wrapped/);
  assert.throws(() => loadedOnFirstUse(COMPILED.replaceAll("'../carriers", "'../elsewhere"), 'LISTS = {'), /lists no module of a carrier/);
});
