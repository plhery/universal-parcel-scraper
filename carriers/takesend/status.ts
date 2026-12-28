import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { TYPED_DAY } from '../../core/status/forecast.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { chinaPostDestinationStage, chinaPostRelayedStage } from '../china-post/status.js';
import statuses from './statuses.json' with { type: 'json' };

interface Entry { readonly code?: string; readonly wording?: string; readonly stage?: string; readonly note?: string }
const ENTRIES: readonly Entry[] = statuses.entries;

/**
 * The tracker's `trackstatus` codes, which only a record carries: its page labels them and files
 * 102 with 110, 198 with 104 and 202 with 201. Scans carry English wording without a code.
 */
const CODES: ReadonlyMap<string, Stage> = new Map(ENTRIES.filter((entry) => entry.code && entry.stage)
  .map((entry) => [entry.code!, entry.stage as Stage]));
// A sea-freight line's rows give the sailing's, the arrival's and the container's days as month/day, and an air line's its
// flight's as month.day, or in another layout before the same words: the map keys them with an ellipsis.
const LINE_DAY = new RegExp(String.raw`\d{1,2}\/\d{1,2}|(?<![\d./-])${TYPED_DAY}(?=号?(?:航班|已?开船|到港|提柜|回传清关结果|交))`, 'g');
// An air line's rows name the airport by its code: "shipment in transit to HK airport", "shipment arrived in LHR（航班已落地）".
const AIRPORT = /^(shipment in transit to |shipment arrived in )[a-z]{2,4}(?= airport$|（航班已落地）$)/;
// The partner's processing centre before the flight, its place in brackets or after the step: "Parcel received in
// processing centre (Hong Kong)", "The item is ready for shipment Hong Kong".
const CENTRE = /^(parcel received in processing centre \()[a-z][a-z .'-]{1,40}(\))$/;
const READIED = /^(the item is ready for shipment )[a-z][a-z .'-]{1,40}$/;
// China Post's scans the tracker relays in Chinese name its offices in brackets: "邮件离开【…】，正在发往下一站".
const OFFICE = /【[^【】]{1,60}】/gu;
// The import release of an air line names the carrier it goes to, the day expected and what delays it: "清关放行，预计当地时间12月28号交 UPS，…".
const RELEASED_TO = /^(清关放行，预计当地时间…号?交).+$/u;
const wordingKey = (wording: string): string => normalizeStatusWording(wording).replace(LINE_DAY, '…').replace(RELEASED_TO, '$1…').replace(AIRPORT, '$1…')
  .replace(CENTRE, '$1…$2').replace(READIED, '$1…').replace(OFFICE, '【…】');
const WORDINGS: ReadonlyMap<string, Stage> = new Map(ENTRIES.filter((entry) => !entry.code && entry.wording && entry.stage)
  .map((entry) => [wordingKey(entry.wording!), entry.stage as Stage]));
// Wordings recorded without a stage or a code: notices that move nothing, such as a new sailing forecast.
const NOTICES: ReadonlyMap<string, string> = new Map(ENTRIES.filter((entry) => !entry.code && entry.wording && !entry.stage)
  .map((entry) => [wordingKey(entry.wording!), entry.note!]));

/** The map's stage for a scan's wording: its own, else China Post's for a scan of an item it carries, relayed in Chinese. */
function wordingStage(wording: string): Stage | undefined {
  const key = wordingKey(wording);
  return WORDINGS.get(key) ?? (NOTICES.has(key) ? undefined : chinaPostRelayedStage(wording) ?? chinaPostDestinationStage(wording));
}

/** The stage of a record's `trackstatus`, or undefined for a code that names none. */
export const takesendStatusStage = (code: string): Stage | undefined => CODES.get(code);

/** A scan's stage: the map, else the shared wording rules, else nothing. */
export function takesendStage(wording: string): ClassifiedWording | null {
  const mapped = wordingStage(wording);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  if (NOTICES.has(wordingKey(wording))) return null;
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

/** What the map says about a record's code or a scan's wording. */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? CODES.get(code) : wordingStage(wording)),
  gaps: ENTRIES.filter((entry) => entry.code && !entry.stage).map((entry) => ({ code: entry.code!, note: entry.note! })),
  gapNote: (code, wording) => (code === null ? NOTICES.get(wordingKey(wording)) : undefined),
};
