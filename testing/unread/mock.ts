/** Gives the files that vitest's own loader serves the module `testing/worker/native.mjs` gives the others: see `xml.ts`. */
import { vi } from 'vitest';
import type { xmlDocument } from '../../core/transport/xml.js';
import { watched } from './track.js';

vi.mock('../../core/transport/xml.js', async (original) => {
  const xml = await original<typeof import('../../core/transport/xml.js')>();
  return { ...xml, xmlDocument: (...input: Parameters<typeof xmlDocument>) => {
    const root = xml.xmlDocument(...input);
    return root && process.env.UNREAD_VALUES_DIR ? watched(root) : root;
  } };
});
