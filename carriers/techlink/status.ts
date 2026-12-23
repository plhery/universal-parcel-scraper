import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { imileLabelledStage, imileRelayedStage } from '../imile/status.js';
import { jAndTAuRelayedStage } from '../j-and-t-au/status.js';
import { speedxRelayedStage } from '../speedx/status.js';
import { swiftxRelayedStage } from '../swiftx/status.js';
import { uspsStage } from '../usps/status.js';
import { yweMappedStage } from '../ywe/status.js';
import statuses from './statuses.json' with { type: 'json' };

type Entry = { code?: string; wording: string; stage?: string };

// A code ending in `_Other`, or in `_Other` and a number, stands for any scan of its family without a code of its own, and a
// failed delivery's code (`DlvFail_…`) also carries the new round after it, so the map reads their rows by code and wording together. Abroad they are the delivering partner's scans in its
// words: iMile's in Italy, which open with the centre's name in 【】, or in Mexico, which open with its step label, J&T Express Australia's, whose
// pickup is Techlink's handover, YWE's, SpeedX's, SwiftX's and USPS's in the United States, and Freightways' in New Zealand. Their readings stage a family's row
// the map does not list, whatever centre or reason it names, and the sentence decides over the family:
// a failure's code on an out-for-delivery line is a new round.
const FAMILY = /_Other(?:_\d{1,3})?$|^DlvFail_/;
// The pickup code is read with its wording too, without the partners' readings: Swiss Post's arrival at the office that
// delivers the parcel comes under it, hours before a mailbox delivery.
const WORDED = /^AvailableForPickup$/;
const key = (code: string, wording: string): string => (FAMILY.test(code) || WORDED.test(code)
  ? `${code}\n${normalizeStatusWording(wording)}` : code);

// USPS's scan relayed with USPS's own sentence after an arrow ("Arrived at USPS Facility -> Your item arrived at …"):
// USPS's map reads the scan before the arrow.
const USPS_RELAY = /^(.{1,80}?) -> your item\b/;
const uspsRelayedStage = (wording: string): Stage | undefined => {
  const label = USPS_RELAY.exec(normalizeStatusWording(wording))?.[1];
  return label ? uspsStage(label) ?? undefined : undefined;
};

// The round of Freightways' couriers in New Zealand, as its label is scanned on board: "On Board, Scanned in area …by Courier ….".
const FREIGHTWAYS_ROUND = /^on ?board[,.] scanned in area .{1,120}?by courier\b/;
const freightwaysRelayedStage = (wording: string): Stage | undefined =>
  (FREIGHTWAYS_ROUND.test(normalizeStatusWording(wording)) ? 'out_for_delivery' : undefined);

/** The stage each scan code seen on Techlink's tracker gives. */
const CODES = new Map<string, Stage>((statuses.entries as readonly Entry[]).filter((entry) => entry.code && entry.stage)
  .map((entry) => [key(entry.code!, entry.wording), entry.stage as Stage]));

/** The stage Techlink's map gives a scan code, and its wording, or its partner's reading of it, where the code is a family's. */
export function techlinkMappedStage(code: string, wording: string): Stage | undefined {
  return CODES.get(key(code, wording)) ?? (FAMILY.test(code) ? imileRelayedStage(wording) ?? imileLabelledStage(wording) ?? jAndTAuRelayedStage(wording) ?? yweMappedStage(wording)
    ?? speedxRelayedStage(wording) ?? swiftxRelayedStage(wording) ?? uspsRelayedStage(wording) ?? freightwaysRelayedStage(wording) : undefined);
}

/** A scan's stage: its code, else the shared wording rules, else none. */
export function techlinkStage(code: string, wording: string): ClassifiedWording | null {
  const mapped = code ? techlinkMappedStage(code, wording) : undefined;
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

/** Every scan carries its code: the map reads it, with the wording only for a family's code. */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? techlinkMappedStage(code, wording) : undefined),
  gaps: [],
};
