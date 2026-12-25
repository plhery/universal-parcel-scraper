/**
 * Before each test file: watches the replies it parses, and leaves what was read of them for `check.ts` when the file is
 * a carrier's or a provider's. The others are watched too, because test files share what their worker has loaded and one
 * of them may be the first to parse a reply that a carrier's file reads after it.
 */
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, expect, vi } from 'vitest';
import type { XmlNode } from '../../core/transport/xml.js';
import { takeSeen, watchReplies, watched } from './track.js';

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

vi.mock('../../core/transport/xml.js', async (original) => {
  const module = await original<typeof import('../../core/transport/xml.js')>();
  return { ...module, xmlDocument: (...input: Parameters<typeof module.xmlDocument>): XmlNode | null => {
    const root = module.xmlDocument(...input);
    return root && folder ? watched(root) : root;
  } };
});
