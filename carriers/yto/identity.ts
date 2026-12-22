import type { SameInstantScan } from '../../core/catalog/eventIdentity.js';
import { translatedScanPolicy } from '../../core/status/english.js';
import { YTO_AT_WAREHOUSE, ytoScan } from './status.js';

const labels = translatedScanPolicy('yto', (wording) => ytoScan(wording)?.wording);
/** A round's label without the courier after it in brackets, and a warehouse's check-in under the locker label it was stored with. */
const label = (scan: SameInstantScan): SameInstantScan => ({ ...scan,
  description: scan.description === YTO_AT_WAREHOUSE ? 'In a parcel locker or pickup station' : scan.description.replace(/ \([^()]*\)$/u, '') });

// Rows stored in YTO's Chinese label before the adapter showed its English
// are taken over by the English row at the same instant and place, with or
// without the courier either names, and a warehouse's check-in takes over the locker row it was stored as.
export const sameInstantIdentityPolicy = { ...labels,
  matches: (incoming: SameInstantScan, stored: SameInstantScan) => {
    const [read, held] = [label(incoming), label(stored)];
    return labels.matches!(read, held) || incoming.description === YTO_AT_WAREHOUSE && read.description === held.description
      && read.location.trim() === held.location.trim() && (!read.providerCode || !held.providerCode || read.providerCode === held.providerCode);
  } };
