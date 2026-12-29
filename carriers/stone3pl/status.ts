import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { countryCode } from '../../core/time/index.js';
import { J_AND_T_AU_HOTLINE, jAndTAuRelayedStage } from '../j-and-t-au/status.js';
import statuses from './statuses.json' with { type: 'json' };

type Entry = { code?: string; wording: string; stage?: string };
const WORDINGS = new Map<string, Stage>((statuses.entries as readonly Entry[])
  .filter(entry => !entry.code && entry.stage)
  .map(entry => [normalizeStatusWording(entry.wording), entry.stage as Stage]));

const PHONE = /(?<![A-Z\d])(?!\d{4}-\d{2}-\d{2}(?!\d))\+?\d(?:[\s().-]{0,2}\d){8,}(?![A-Z\d])/gi;
// A delivery's signer, from the label to the end: "Delivered, signed by NAME".
const SIGNER = /\s*[,;:.\-–]?\s*\b(?:signed(?: for)? by|signatory|received by)\b[\s\S]*$/i;

/** A wording without the signer it names or a phone number, as the map and the stage read it. */
export function stone3plUnsigned(wording: string): string {
  return wording.replace(PHONE, '').replace(/\s+([,;:.])/g, '$1').replace(/\s{2,}/g, ' ').replace(SIGNER, '').replace(/^[\s,;:\-–]+|[\s,;:\-–]+$/g, '');
}

// A town a scan names, or the map's "…" for it.
const TOWN = String.raw`(?:…|[a-z][a-z .'-]{0,40})`;

// A sea freight line's scans that carry a count, a date, a bag or a vessel; the map lists each with "…" for it. The
// waybill made before the warehouse scans the parcel in, with the pieces scanned so far ("[0/1]"), is the order; the
// bag and the vessel named are the way there.
const PATTERNS: ReadonlyArray<readonly [RegExp, Stage]> = [
  [/^the waybill has been established and is waiting for scanning upon receipt \[(?:…|\d+\/\d+)\]$/, 'registered'],
  [/^shipment packing, bag number: \S.*$/, 'in_transit'],
  [/^container stuffing completed\.{1,2} vessel: \S.*$/, 'in_transit'],
  [/^ship name and voyage: \S.*$/, 'in_transit'],
  // The destination's customs holding the shipment, the border agency named in brackets.
  [/^customs held \[[^\]]*\]$/, 'customs'],
  // A line partner's sorting centre in China names its town before the wording and in it: "TOWN Parcel received at
  // TOWN Sorting Centre.", the first scan of the parcel itself, then its processing and departure there.
  [new RegExp(`^(?:${TOWN} )?parcel received at ${TOWN} sorting centre\\.?$`), 'accepted'],
  [new RegExp(`^(?:${TOWN} )?parcel (?:processed at|departure in) ${TOWN} sorting centre\\.?$`), 'in_transit'],
  // The destination's distribution centre, named by its airport's code first.
  [/^(?:…|[a-z]{3}) depart from the destination distribution center\.?$/, 'in_transit'],
  // The German partner's rows, a place before them and the hubs in brackets: "PLACE 【TOWN】【HUB】Ihr Sendung wurde
  // abgeholt.", its collection of the parcel at the line's hub, then "…Die Sendung ist bei【HUB】 angekommen." and "…Die
  // Sendung hat【HUB】verlassen. Weiterversand nach【HUB】", its trips between its hubs.
  [/^(?:[^【】]{1,40} )?(?:【[^】]*】)+ ?(?:ihr sendung wurde abgeholt\.?|die sendung ist bei ?【[^】]*】 ?angekommen\.?|die sendung hat ?【[^】]*】 ?verlassen\. weiterversand nach ?【[^】]*】)$/, 'in_transit'],
  // Its round, the hub before the row: "HUB Die Sendung von 【HUB】 in 【TOWN】 ist unterwegs zur Zustellung…".
  [/^(?:[^【】]{1,40} )?die sendung von ?【[^】]*】 ?in ?【[^】]*】 ?ist unterwegs zur zustellung\b/, 'out_for_delivery'],
];

// The days the line expects the container loaded, the vessel gone and the vessel there, in any layout.
const FORECAST = /^expected (?:container loading from|departure time:|arrival time at destination country:) \S.*$/;
const FORECAST_NOTE = 'The day the line expects the container loaded, or the vessel to leave or arrive: a forecast, so it keeps the stage of the scan before it.';

// The place some scans name before their wording: "PLACE, Arrived at origin facility".
const PLACE_HEAD = /^([^,\d]{2,40}), (.+)$/;
// A country's code, after a town and its state or alone, as in the rows copied from DHL eCommerce in the United States
// ("TOWN, ST, US PROCESSED") and from YunExpress ("TOWN, STATE NAME, CC Start Customs Clearance").
const COUNTRY_HEAD = /^((?:[^,\d]{2,40}, ){0,2}([a-z]{2})) (\S.*)$/i;
// A head the shared rules read, as "Returned, …", is no place.
const isPlace = (head: string) => head.trim().split(/\s+/).length <= 3 && classifyWording(head).source === 'none';

/** The place a wording of the map opens with, up to its country's code, and the wording after it. */
export function stone3plPlaced(wording: string): { place: string; words: string } | undefined {
  const [, place, country, words] = COUNTRY_HEAD.exec(wording) ?? [];
  if (!place || !country || !words || !countryCode(country) || !isPlace(place.split(',')[0]!)) return undefined;
  return WORDINGS.has(normalizeStatusWording(words)) ? { place, words } : undefined;
}

// The J&T Express Australia site the line writes before that partner's sentence: "SITE The parcel is dispatched from …".
const J_AND_T_AU_SITE = /^([^,;:【】]{1,40}?) (?=(?:the|your|we) )/i;

/** One of J&T Express Australia's scans the line copies: the site before it, and its sentence without the service line. */
export function jAndTAuCopy(wording: string): { site: string; words: string } | undefined {
  const [head = '', site = ''] = J_AND_T_AU_SITE.exec(wording) ?? [];
  const words = wording.slice(head.length).replace(J_AND_T_AU_HOTLINE, '.');
  return site && jAndTAuRelayedStage(words) ? { site, words } : undefined;
}

/** A wording's stage by the map: the whole wording, else what follows the place it names first. */
export function stone3plStage(wording: string): Stage | undefined {
  const normalized = normalizeStatusWording(wording);
  const whole = WORDINGS.get(normalized) ?? PATTERNS.find(([pattern]) => pattern.test(normalized))?.[1];
  if (whole) return whole;
  // J&T Australia's pickup is the line's hand-over to it, not the parcel's acceptance.
  const australian = jAndTAuCopy(wording);
  if (australian) return jAndTAuRelayedStage(australian.words);
  const [, head, tail] = PLACE_HEAD.exec(wording) ?? [];
  const words = stone3plPlaced(wording)?.words ?? (head && isPlace(head) ? tail : undefined);
  return words ? WORDINGS.get(normalizeStatusWording(words)) : undefined;
}

export function stone3plScanStage(text: string): ClassifiedWording | null {
  const wording = stone3plUnsigned(text);
  const mapped = stone3plStage(wording);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  if (FORECAST.test(normalizeStatusWording(wording))) return null;
  const classified = classifyWording(wording, 'in_transit');
  return classified.source === 'none' ? null : classified;
}

// A scan's numeric status is a broad bucket: even pre-advice can be 1 (in transit).
// The scan's wording, rather than that bucket, establishes its milestone.
export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => stone3plStage(stone3plUnsigned(wording)),
  gaps: [],
  gapNote: (_code, wording) => (FORECAST.test(wording) ? FORECAST_NOTE : undefined),
};
