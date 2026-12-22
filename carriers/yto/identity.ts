import type { SameInstantScan } from '../../core/catalog/eventIdentity.js';
import { translatedScanPolicy } from '../../core/status/english.js';
import { ytoScan } from './status.js';

const labels = translatedScanPolicy('yto', (wording) => ytoScan(wording)?.wording);
/** A round's label without the courier after it in brackets. */
const label = (scan: SameInstantScan): SameInstantScan => ({ ...scan, description: scan.description.replace(/ \([^()]*\)$/u, '') });

// Rows stored in YTO's Chinese label before the adapter showed its English
// are taken over by the English row at the same instant and place, with or
// without the courier either names.
export const sameInstantIdentityPolicy = { ...labels,
  matches: (incoming: SameInstantScan, stored: SameInstantScan) => labels.matches!(label(incoming), label(stored)) };
