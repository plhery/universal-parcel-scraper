/** `core/transport/xml.ts` for the tests: it watches the replies it parses. `testing/worker/native.mjs` gives the sources this file in its place. */
import * as xml from '../../core/transport/xml.js';
import { watched } from './track.js';

export * from '../../core/transport/xml.js';
export const xmlDocument: typeof xml.xmlDocument = (...input) => {
  const root = xml.xmlDocument(...input);
  return root && watched(root);
};
