import type { SameInstantScan } from '../../core/catalog/eventIdentity.js';
import { translatedScanPolicy } from '../../core/status/english.js';
import { YTO_AT_TRANSIT_WAREHOUSE, YTO_AT_WAREHOUSE, YTO_MOVING_ON_CLAUSE, YTO_ON_ITS_WAY, YTO_SENT_ON, YTO_SENT_ON_CLAUSES, ytoScan } from './status.js';

const labels = translatedScanPolicy('yto', (wording) => ytoScan(wording)?.wording);
/** The label a warehouse's scan was stored with before the adapter told it from a locker's and from a recipient's signature. */
const STORED_AS = new Map<string, string>([[YTO_AT_WAREHOUSE, 'In a parcel locker or pickup station'], [YTO_AT_TRANSIT_WAREHOUSE, 'In a parcel locker or pickup station'],
  [YTO_SENT_ON, 'Delivered'], [YTO_ON_ITS_WAY, 'Delivered'], ...[...YTO_SENT_ON_CLAUSES, YTO_MOVING_ON_CLAUSE].map((clause) => [clause, 'PDA正常签收扫描'] as const)]);
/** A round's label without the courier after it in brackets, and a warehouse's scan under the label it was stored with. */
const label = (scan: SameInstantScan): SameInstantScan => ({ ...scan,
  description: STORED_AS.get(scan.description) ?? scan.description.replace(/ \([^()]*\)$/u, '') });

// Rows stored in YTO's Chinese label before the adapter showed its English
// are taken over by the English row at the same instant and place, with or
// without the courier either names, and a warehouse's check-in takes over the locker row it was stored as,
// and its acceptance, or the parcel leaving for it, the delivery.
// A row stored without the place its description names is taken over by the same scan with that place.
export const sameInstantIdentityPolicy = { ...labels,
  matches: (incoming: SameInstantScan, stored: SameInstantScan) => {
    const [read, held] = [label(incoming), label(stored)];
    return labels.matches!(read, held) || read.description !== '' && read.description === held.description
      && (!held.location.trim() || read.location.trim() === held.location.trim())
      && (!read.providerCode || !held.providerCode || read.providerCode === held.providerCode);
  } };
