/**
 * Before each test file: watches the replies it parses, and leaves what was read of them for `check.ts` when the file is
 * a carrier's or a provider's. The others are watched too, because test files share what their worker has loaded and one
 * of them may be the first to parse a reply that a carrier's file reads after it.
 */
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, expect } from 'vitest';
import { takeSeen, watchReplies } from './track.js';

const file = expect.getState().testPath ?? '';
const folder = process.env.UNREAD_VALUES_DIR;
const owner = /\/((?:carriers|providers)\/[^/]+)\//.exec(file)?.[1];

if (folder) {
  watchReplies();
  afterAll(() => {
    const seen = takeSeen();
    if (owner) writeFileSync(join(folder, `${randomUUID()}.json`), JSON.stringify({ owner, file, seen }));
  });
}
