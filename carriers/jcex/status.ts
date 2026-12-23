import { classifyWording, type Stage } from '../../core/status/index.js';
import { englishHalf } from '../../core/status/english.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { SUB_STAGES } from '../../providers/seventeentrack/status.js';
import { chinaPostLabel } from '../china-post/status.js';
import statuses from './statuses.json' with { type: 'json' };

// The uncoded Shenzhen hub receipt can include a trailing place and country.
const HUB_RECEIPT = /^(深圳集散中心 已收货) *, *[^,]+, *cn$/;

// The airline's handling of the cargo, relayed without a code with the days JCEX expects it to take: "Airline dismantling
// process, expected to take {days} days", "Cargo handling in progress with the airline,estimated {days} days".
const AIRLINE_HANDLING = /^(?:airline dismantling process, expected to take|cargo handling in progress with the airline, ?estimated) \d+ ?[-–] ?\d+ days?$/;

// The flight planned for the cargo, by its month and day: "Estimated 12-8 flights". The cargo waits for it, on its way.
const PLANNED_FLIGHT = /^(estimated )\d{1,2}-\d{1,2}( flights?)$/;

const ENGLISH = new Map(statuses.entries.flatMap((entry) =>
  ('english' in entry && entry.english ? [[normalizeStatusWording(entry.wording), entry.english] as const] : [])));

/** The English shown for a row in Chinese and in English: its own half, or the map's where that half says something else than the Chinese. */
export const jcexEnglish = (wording: string): string | undefined => ENGLISH.get(normalizeStatusWording(wording)) ?? englishHalf(wording);

const key = (code: string | null, wording: string) => JSON.stringify([code, wording]);
const rowsBy = (wordingOf: (wording: string) => string | undefined) => statuses.entries.flatMap((entry): [string, Stage][] => {
  const wording = entry.stage ? wordingOf(entry.wording) : undefined;
  return wording ? [[key('code' in entry ? entry.code ?? null : null, normalizeStatusWording(wording)), entry.stage as Stage]] : [];
});
// The rows seen, by their code and `normalizeStatusWording` wording, and by the English shown for them.
const ROWS = new Map<string, Stage>([...rowsBy(jcexEnglish), ...rowsBy((wording) => wording)]);
// The rows the map lists without a stage, by their code when they have one: a row with only the label JCEX puts before a
// row's Chinese, which names nothing, or the ship's schedule, which moves nothing.
const GAPS = statuses.entries.flatMap((entry): { code?: string; wording: string; note: string }[] => (entry.stage ? []
  : [{ ...('code' in entry && entry.code ? { code: entry.code } : {}), wording: normalizeStatusWording(entry.wording), note: entry.note ?? '' }]));
const UNSTAGED = new Set(GAPS.map((gap) => key(gap.code ?? null, gap.wording)));

/** Whether the map lists the row without a stage, so that no rule reads one from its code or its words. */
export function isJcexGap(code: string | null, wording: string): boolean {
  return UNSTAGED.has(key(code, wording));
}

/**
 * The stage JCEX's map gives a row. JCEX files its scans under 17TRACK's
 * sub-statuses (`platformEventCode`), and the code decides for rows the map
 * has not seen: JCEX's own event codes group scans of several stages, and the
 * code keeps its origin warehouse's "Arrive at the delivery point" in transit.
 * JCEX also files its handover to the delivering partner, and the partner's
 * own scans after it, as delivered, so `Delivered_Other` counts only with
 * wording the shared rules read as a delivery; other wording keeps the stage
 * they read ("…, your parcel has arrived at <town> depot"), if any. A row
 * without a code is read by its wording, or by China Post's label for it
 * without its places, for the post's own scans JCEX relays in Chinese
 * ("邮件到达处理中心【…】").
 */
export function jcexStage(code: string | null, wording: string): Stage | undefined {
  if (isJcexGap(code, wording)) return undefined;
  const seen = ROWS.get(key(code, code ? wording : wording.replace(HUB_RECEIPT, '$1').replace(PLANNED_FLIGHT, '$1…$2')))
    ?? (code ? undefined : ROWS.get(key(null, normalizeStatusWording(chinaPostLabel(wording)))));
  if (seen || !code) return seen ?? (!code && AIRLINE_HANDLING.test(wording) ? 'in_transit' : undefined);
  const mapped = Object.hasOwn(SUB_STAGES, code) ? SUB_STAGES[code] : undefined;
  if (mapped !== 'delivered') return mapped;
  const worded = classifyWording(wording, 'pending');
  return worded.source === 'none' ? undefined : worded.stage;
}

export const statusMap: CarrierStatusMap = { stage: jcexStage, gaps: GAPS };
