import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { imileRelayedStage } from '../imile/status.js';
import statuses from './statuses.json' with { type: 'json' };

interface Entry { readonly code?: string; readonly wording?: string; readonly stage?: string; readonly unmapped?: boolean; readonly note?: string }
const ENTRIES: readonly Entry[] = statuses.entries;

/**
 * YDH's scans carry a code when YDH or its partner abroad files a milestone,
 * whatever the wording: YDH's own in Chinese or English, or the partner's
 * relayed in its language. Scans without a code are YDH's warehouse and
 * export steps, or the partner's, in their wording. The map is the codes and
 * wording recorded in `statuses.json`.
 */
const CODES: ReadonlyMap<string, Stage> = new Map(ENTRIES.filter((entry) => entry.code && entry.stage)
  .map((entry) => [entry.code!, entry.stage as Stage]));
const WORDINGS: ReadonlyMap<string, Stage> = new Map(ENTRIES.filter((entry) => !entry.code && entry.wording && entry.stage)
  .map((entry) => [normalizeStatusWording(entry.wording!), entry.stage as Stage]));

/**
 * A German partner's rows as YDH relays them, its depots and towns in brackets: its arrival at a hub or depot, named
 * or given by its site code ("【…】Die Sendung ist bei【… HUB】 angekommen."), as JS Express and PRD read J&T Express
 * Germany's same row, its departure for the next site ("【…】Die Sendung hat【… HUB】verlassen. Weiterversand nach【…】"),
 * its round, given with the number to call ("Die Sendung … ist unterwegs zur Zustellung. Bei
 * Fragen …"), the missed delivery after it, which YDH files under DDRH ("[Recipient not found]"), and the parcel's
 * return to the depot ("Ihre Sendung ist zu [site code] zurückgekehrt."). An arrival at
 * a shop, station, locker or post office is left unread.
 */
const PARTNER: ReadonlyArray<readonly [RegExp, Stage]> = [
  [/\bdie sendung ist bei ?【(?![^】]*(?:shop|station|locker|filiale|punkt))[^】]{1,80}】 ?angekommen\.?$/i, 'in_transit'],
  [/\bdie sendung hat ?【[^】]{1,80}】 ?verlassen\. ?weiterversand nach ?【[^】]{1,80}】\.?$/i, 'in_transit'],
  [/\bdie sendung (?:von .{1,80} )?ist unterwegs zur zustellung\b/i, 'out_for_delivery'],
  [/\[recipient not found\]\.?$/i, 'failed_attempt'],
  // Back at the partner's depot after the missed delivery, as under YDH's code NN: it goes on from there.
  [/^ihre sendung ist zu ?\[[^\]]{1,40}\] zurückgekehrt\.?$/i, 'in_transit'],
];

/** The partner's rows, else iMile's sentences YDH relays with iMile's centre in 【】 ("【…】Arrived."), as iMile's own map reads them. */
function partnerStage(wording: string): Stage | undefined {
  return PARTNER.find(([pattern]) => pattern.test(wording.trim()))?.[1] ?? imileRelayedStage(wording);
}

/**
 * The codes that name no one milestone, which the partner's wording names, and the notices relayed without a code
 * that move nothing, such as the courier's new delivery window: the parcel keeps the stage it had.
 */
const GAPS = ENTRIES.filter((entry) => entry.unmapped).map((entry) => (entry.code
  ? { code: entry.code, note: entry.note ?? '' } : { wording: normalizeStatusWording(entry.wording!), note: entry.note ?? '' }));

/** A scan's stage: its code, else its wording in the map, else the shared wording rules, else nothing. */
export function ydhStage(wording: string, code = ''): ClassifiedWording | null {
  const mapped = (code ? CODES.get(code) : WORDINGS.get(normalizeStatusWording(wording))) ?? partnerStage(wording);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

/** What the map says about a scan, by its code, or by its wording when it has none. */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? CODES.get(code) : WORDINGS.get(wording)) ?? partnerStage(wording),
  gaps: GAPS,
};
