/**
 * Carrier scan vocabularies for histories a universal provider relays.
 *
 * Some carriers reach us only through aggregators, and others through them when
 * their own tracker fails. The aggregators pass the carrier's own scan labels
 * through, sometimes machine-translated. When the provider names
 * the carrier of a scan and that carrier has a vocabulary, the label's stage and
 * stored wording come from it rather than from the shared wording rules. A
 * label the carrier files under no stage is `pending`, so it never sets the
 * parcel's stage.
 */
import type { CarrierEvent } from '../../core/result/index.js';
import type { Stage } from '../../core/status/index.js';
import { returnLegStage } from '../../core/status/returnLeg.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { baridAlMaghribScan } from '../../carriers/barid-al-maghrib/status.js';
import { brtRelayedScan } from '../../carriers/brt/status.js';
import { cdekScan } from '../../carriers/cdek/status.js';
import { dpexScan } from '../../carriers/dpex/status.js';
import { dsvRelayedEstimate, dsvRelayedScan } from '../../carriers/dsv/status.js';
import { chunghwaPostScan } from '../../carriers/chunghwa-post/status.js';
import { chronopostRelayedScan } from '../../carriers/chronopost/status.js';
import { emileScan } from '../../carriers/emile/status.js';
import { firstLineScan } from '../../carriers/first-line/status.js';
import { geodisRelayedScan } from '../../carriers/geodis/status.js';
import { gfsEstimate, gfsRelayedScan } from '../../carriers/gfs-express/status.js';
import { hrvatskaPostaScan } from '../../carriers/hrvatska-posta/status.js';
import { jsExpressRelayedScan } from '../../carriers/js-express/status.js';
import { paackScan } from '../../carriers/paack/status.js';
import { postaNorthMacedoniaScan } from '../../carriers/posta-north-macedonia/status.js';
import { sendingScan } from '../../carriers/sending/status.js';
import { xsExpressRelayedScan } from '../../carriers/xs-express/status.js';
import { ytoScan } from '../../carriers/yto/status.js';

export interface CarrierScan {
  stage: Stage;
  wording: string;
  // The place the label names beside the scan, which the stored wording leaves out.
  location?: string;
  returnLeg?: true;
  // A scan that sends the item out again once a return began, as a fresh posting: the trip back ends there.
  returnEnds?: true;
  // The stage the carrier's own answer gives the scan on the trip back, which then keeps its wording.
  returnStage?: Stage;
  // A receipt that, once the item moved on, is a facility further on receiving it.
  receipt?: true;
  // A notice the carrier writes at the instant of a step of this stage, which it is part of.
  partOf?: Stage;
}

const VOCABULARIES: Readonly<Record<string, (label: string) => CarrierScan | undefined>> = {
  'barid-al-maghrib': baridAlMaghribScan,
  brt: brtRelayedScan,
  cdek: cdekScan,
  chronopost: chronopostRelayedScan,
  dpex: dpexScan,
  dsv: dsvRelayedScan,
  'chunghwa-post': chunghwaPostScan,
  emile: emileScan,
  'first-line': firstLineScan,
  geodis: geodisRelayedScan,
  'gfs-express': gfsRelayedScan,
  'hrvatska-posta': hrvatskaPostaScan,
  'js-express': jsExpressRelayedScan,
  paack: paackScan,
  'posta-north-macedonia': postaNorthMacedoniaScan,
  sending: sendingScan,
  'xs-express': xsExpressRelayedScan,
  yto: ytoScan,
};

/** The vocabulary entry for one relayed label, when its carrier has a vocabulary. */
export function carrierScan(carrier: string | undefined, label: string): CarrierScan | undefined {
  return carrier && Object.hasOwn(VOCABULARIES, carrier) ? VOCABULARIES[carrier]!(label) : undefined;
}

// Rows a carrier lists among its scans that are its estimates, which its own answer leaves out of the history.
const ESTIMATES: Readonly<Record<string, (label: string) => boolean>> = {
  dsv: dsvRelayedEstimate,
  'gfs-express': (label) => gfsEstimate(normalizeStatusWording(label)),
};

/** Whether a relayed label is one of its carrier's estimates rather than a scan: a copy leaves it out too. */
export function carrierEstimate(carrier: string | undefined, label: string): boolean {
  return Boolean(carrier && Object.hasOwn(ESTIMATES, carrier) && ESTIMATES[carrier]!(label));
}

// After a scan that starts the carrier's return, its delivery-side scans are
// the trip back: the sender signing for the parcel is a return, not a delivery.
// A scan reporting a return already finished, such as Emile's, starts nothing.
const RETURN_LEG: Partial<Record<Stage, string>> = {
  out_for_delivery: 'Out for delivery back to the sender',
  ready_for_pickup: 'In a parcel locker or station on its way back',
  delivered: 'Returned to the sender',
};

/**
 * Leaves out a notice written by its carrier at the instant of the step it is part of, as Paack's
 * new attempt beside the failed one; the step stays. `stageOf` reads a scan the vocabulary does not.
 */
export function dropStepNotices<T extends { name: unknown; date: unknown; scan: CarrierScan | undefined; wording: string }>(
  entries: T[], stageOf: (wording: string) => Stage | undefined,
): void {
  const notices = new Set(entries.filter(({ scan }, index) => scan?.partOf && entries.some((other, at) => at !== index
    && !other.scan?.partOf && other.name === entries[index]!.name && other.date === entries[index]!.date
    && (other.scan?.stage ?? stageOf(other.wording)) === scan.partOf)));
  for (let index = entries.length - 1; index >= 0; index--) if (notices.has(entries[index]!)) entries.splice(index, 1);
}

/** Rewrites the delivery-side scans that follow a vocabulary scan starting a return, until a scan ends it. */
export function markReturnLeg(scans: ReadonlyArray<{ event: CarrierEvent; scan: CarrierScan }>): void {
  const times = (flag: 'returnLeg' | 'returnEnds') => scans.filter(({ scan }) => scan[flag])
    .map(({ event }) => event.time ?? '').filter(Boolean);
  const starts = times('returnLeg');
  if (!starts.length) return;
  const ends = times('returnEnds');
  const latest = (list: string[], time: string) => list.filter((at) => at <= time).sort().at(-1) ?? '';
  for (const { event, scan } of scans) {
    const started = latest(starts, event.time ?? '');
    if (!started || latest(ends, event.time ?? '') > started) continue;
    if (scan.returnStage) {
      Object.assign(event, { provider_leg: 'return', stage: scan.returnStage, stage_source: 'carrier_map' });
      continue;
    }
    const wording = RETURN_LEG[scan.stage];
    Object.assign(event, { provider_leg: 'return', stage: returnLegStage(scan.stage), ...(wording ? { description: wording } : {}) });
  }
}

/** Reads a receipt scan after the item moved on as a facility further on receiving it, as the carrier's own tracker does. */
export function markLaterReceipts(scans: ReadonlyArray<{ event: CarrierEvent; scan: CarrierScan }>): void {
  const clock = (event: CarrierEvent) => event.time ?? event.local_time ?? '';
  const moved = scans.filter(({ scan }) => !['pending', 'registered', 'accepted'].includes(scan.stage))
    .map(({ event }) => clock(event)).filter(Boolean).sort()[0];
  if (!moved) return;
  for (const { event, scan } of scans) {
    if (scan.receipt && event.stage === 'accepted' && clock(event) > moved) event.stage = 'in_transit';
  }
}
