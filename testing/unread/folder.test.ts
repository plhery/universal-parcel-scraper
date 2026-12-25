import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { expect, it } from 'vitest';
import { runFolder } from './folder.js';

it('deletes the folders of runs that ended without deleting theirs, and no other', () => {
  const temp = mkdtempSync(join(tmpdir(), 'run-folder-'));
  try {
    const { pid: ended } = spawnSync(process.execPath, ['--version']);
    const stays = [`unread-values-${process.pid}-aaaaaa`, 'unread-values-bbbbbb', `other-${ended}-cccccc`];
    for (const name of [...stays, `unread-values-${ended}-dddddd`]) {
      mkdirSync(join(temp, name));
      writeFileSync(join(temp, name, 'seen.json'), '{}');
    }
    const folder = runFolder(temp);
    expect(readdirSync(temp).sort()).toEqual([...stays, basename(folder)].sort());
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});
