import { classifyWording, type Stage } from '../../core/status/index.js';
import { uspsLabelled } from '../../core/result/uspsSentence.js';
import { englishHalf } from '../../core/status/english.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { SUB_STAGES } from '../../providers/seventeentrack/status.js';
import { chinaPostLabel } from '../china-post/status.js';
import { yweRelayedStage } from '../ywe/status.js';
import statuses from './statuses.json' with { type: 'json' };

// The uncoded Shenzhen hub receipt can include a trailing place and country.
const HUB_RECEIPT = /^(深圳集散中心 已收货) *, *[^,]+, *cn$/;

// The town JCEX puts before the step of its truck in the United States: "[EXAMPLE, CA]等待预约派送".
const TOWN_BEFORE = /^\[[^[\]]{1,60}\] ?(?=[\u4e00-\u9fff])/u;

// The airline's handling of the cargo, relayed without a code with the days JCEX expects it to take: "Airline dismantling
// process, expected to take {days} days", "Cargo handling in progress with the airline,estimated {days} days".
const AIRLINE_HANDLING = /^(?:airline dismantling process, expected to take|cargo handling in progress with the airline, ?estimated) \d+ ?[-–] ?\d+ days?$/;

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
// row's Chinese, which names nothing, or the ship's or the flight's schedule, which moves nothing.
const GAPS = statuses.entries.flatMap((entry): { code?: string; wording: string; note: string }[] => (entry.stage ? []
  : [{ ...('code' in entry && entry.code ? { code: entry.code } : {}), wording: normalizeStatusWording(entry.wording), note: entry.note ?? '' }]));
const UNSTAGED = new Set(GAPS.map((gap) => key(gap.code ?? null, gap.wording)));

// The ship of its sea line, without a code: "船名航次：{ship}/{voyage} 箱号：{container} 预计5月20日到港", the ship and its voyage,
// the container and the day the ship is expected to sail or to reach the port.
const SHIP_FORECAST = /^船名航次[:：][^，。]{1,80}预计 ?(?:\d{4}[-/.年])?\d{1,2}[-/.月]\d{1,2}[日号]? ?(?:开船|离港|到港|抵港)[。~]?$/;
const SHIP_FORECAST_NOTE = 'The ship the container sails on and the day it is expected: a forecast, so the parcel keeps the stage of the scan before it.';
const gapNote = (code: string | null, wording: string): string | undefined => (!code && SHIP_FORECAST.test(wording) ? SHIP_FORECAST_NOTE : undefined);

/** Whether the map leaves the row without a stage, so that no rule reads one from its code or its words. */
export function isJcexGap(code: string | null, wording: string): boolean {
  return UNSTAGED.has(key(code, wording)) || gapNote(code, wording) !== undefined;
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
 * ("邮件到达处理中心【…】"), or by USPS's label before the sentence that explains it,
 * which is what a result shows of it, or as YWE's own map reads its scans in the
 * United States.
 */
export function jcexStage(code: string | null, wording: string): Stage | undefined {
  if (isJcexGap(code, wording)) return undefined;
  const seen = ROWS.get(key(code, code ? wording.replace(TOWN_BEFORE, '') : wording.replace(HUB_RECEIPT, '$1')))
    ?? (code ? undefined : ROWS.get(key(null, normalizeStatusWording(uspsLabelled(wording, '')?.description ?? chinaPostLabel(wording)))));
  if (seen || !code) return seen ?? (AIRLINE_HANDLING.test(wording) ? 'in_transit' : yweRelayedStage(wording));
  const mapped = Object.hasOwn(SUB_STAGES, code) ? SUB_STAGES[code] : undefined;
  if (mapped !== 'delivered') return mapped;
  const worded = classifyWording(wording, 'pending');
  return worded.source === 'none' ? undefined : worded.stage;
}

export const statusMap: CarrierStatusMap = { stage: jcexStage, gaps: GAPS, gapNote };
