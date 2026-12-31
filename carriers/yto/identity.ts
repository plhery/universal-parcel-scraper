import type { SameInstantScan } from '../../core/catalog/eventIdentity.js';
import { translatedScanPolicy } from '../../core/status/english.js';
import { YTO_AT_TRANSIT_WAREHOUSE, YTO_AT_WAREHOUSE, YTO_LOCKER_BACK, YTO_MOVING_ON_CLAUSE, YTO_ON_ITS_WAY, YTO_RETURNED, YTO_SENT_ON, YTO_SENT_ON_CLAUSES, ytoScan } from './status.js';

const labels = translatedScanPolicy('yto', (wording) => ytoScan(wording)?.wording);
const [LOCKER, LOCKER_LABEL, SIGNED_LABEL] = ['In a parcel locker or pickup station', '入柜|入库', 'PDA正常签收扫描'];
const ON_THE_WAY_BACK = [YTO_RETURNED, YTO_LOCKER_BACK];
/**
 * The labels a warehouse's scan, or a parcel sent on from a branch, was stored with before the adapter told it from a locker's
 * and from a signature, its recipient's or, on the way back, its sender's.
 */
const STORED_AS = new Map<string, readonly string[]>([[YTO_AT_WAREHOUSE, [LOCKER]], [YTO_AT_TRANSIT_WAREHOUSE, [LOCKER]],
  [YTO_SENT_ON, ['Delivered']], ...YTO_SENT_ON_CLAUSES.map((clause) => [clause, [SIGNED_LABEL]] as const),
  [YTO_ON_ITS_WAY, ['Delivered', LOCKER, ...ON_THE_WAY_BACK]], [YTO_MOVING_ON_CLAUSE, [SIGNED_LABEL, LOCKER_LABEL, ...ON_THE_WAY_BACK]]]);
/** A round's label without the courier after it in brackets, and a warehouse's scan under each label it was stored with. */
const labelled = (scan: SameInstantScan): SameInstantScan[] => (STORED_AS.get(scan.description) ?? [scan.description.replace(/ \([^()]*\)$/u, '')])
  .map((description) => ({ ...scan, description }));

// Rows stored in YTO's Chinese label before the adapter showed its English
// are taken over by the English row at the same instant and place, with or
// without the courier either names, and a warehouse's check-in takes over the locker row it was stored as,
// and its acceptance, or the parcel leaving for it, the delivery.
// A row stored without the place its description names is taken over by the same scan with that place.
export const sameInstantIdentityPolicy = { ...labels,
  matches: (incoming: SameInstantScan, stored: SameInstantScan) => labelled(incoming).some((read) => labelled(stored).some((held) =>
    labels.matches!(read, held) || read.description !== '' && read.description === held.description
      && (!held.location.trim() || read.location.trim() === held.location.trim())
      && (!read.providerCode || !held.providerCode || read.providerCode === held.providerCode))) };
