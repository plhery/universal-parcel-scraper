import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { claimScratch, removeAbandonedScratch, scratchFolder } from './package-scratch.mjs';

test('only the install folder of a checkout that is gone is deleted', t => {
  const base = mkdtempSync(path.join(tmpdir(), 'parcel-scratch-test-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const temp = path.join(base, 'temp');
  const folderOf = (root, owner = root) => {
    const folder = scratchFolder(temp, root);
    mkdirSync(path.join(folder, 'node_modules/left-over'), { recursive: true });
    if (owner) claimScratch(folder, owner);
    return folder;
  };
  const kept = path.join(base, 'kept');
  mkdirSync(kept);
  const present = folderOf(kept);
  const gone = folderOf(path.join(base, 'gone'));
  const unnamed = folderOf(path.join(base, 'unnamed'), '');
  const misnamed = folderOf(path.join(base, 'misnamed'), path.join(base, 'other'));
  const unrelated = path.join(temp, 'another-tool');
  mkdirSync(unrelated);

  assert.deepEqual(removeAbandonedScratch(temp), [gone]);
  assert(!existsSync(gone));
  for (const folder of [present, unnamed, misnamed, unrelated]) assert(existsSync(folder), folder);
});
