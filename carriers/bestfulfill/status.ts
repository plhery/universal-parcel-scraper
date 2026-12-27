import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { statusWordings } from '../../core/status/english.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { subStatusStage } from '../../providers/seventeentrack/status.js';
import statuses from './statuses.json' with { type: 'json' };

// The office a round leaves from, which the delivering carrier's note names after its words: the map keys it as an ellipsis.
const ROUND_OFFICE = /^(out for delivery, carrier note: out for delivery location: )\S.*$/;
// The city of WanbExpress's sorting centre in China, on a parcel it carries: "Parcel processed at … Sorting Centre.".
const SORTING_CITY = /^(parcel (?:received at|processed at|departure in) )\S.{0,40}?( sorting centre\.)$/;
const key = (code: string | null, wording: string) => JSON.stringify([code, wording.replace(ROUND_OFFICE, '$1…').replace(SORTING_CITY, '$1…$2')]);
const ENTRIES = statuses.entries as readonly { code?: string; wording: string; english?: string; stage?: string; note?: string }[];
// The rows seen, by their sub-status and `normalizeStatusWording` wording, a Chinese one by its English too.
const ROWS = new Map<string, Stage>(ENTRIES.filter((entry) => entry.stage)
  .flatMap((entry) => [entry.wording, ...(entry.english ? [entry.english] : [])]
    .map((wording) => [key(entry.code ?? null, normalizeStatusWording(wording)), entry.stage as Stage] as const)));
// Rows recorded without a stage: notices that move nothing.
const NOTICES = ENTRIES.filter((entry) => !entry.stage)
  .map((entry) => ({ ...(entry.code ? { code: entry.code } : {}), wording: normalizeStatusWording(entry.wording), note: entry.note! }));
const NOTICE_KEYS = new Set(NOTICES.map((notice) => key(notice.code ?? null, notice.wording)));

const WORDINGS = statusWordings(ENTRIES.map(({ wording, english, stage }) => ({ wording, stage: stage ?? null, ...(english ? { english } : {}) })));

/** The English of a scan the feed gives in Chinese, in the words it gives the same scan in English; undefined for any other. */
export const bestfulfillEnglish = (wording: string): string | undefined => WORDINGS.english(normalizeStatusWording(wording));

/** 17TRACK's code: BestFulfill repeats "InfoReceived" after its underscore. */
const subCode = (code: string): string => (code === 'InfoReceived_InfoReceived' ? 'InfoReceived' : code);

/**
 * A scan's stage. BestFulfill files its scans and its partners' under
 * 17TRACK's sub-statuses, and the code decides where it is specific, with
 * 17TRACK's safeguards: generic transit yields to any reading of the wording,
 * a delivery code counts only with wording read as a delivery, and a customs
 * code yields to wording that says customs is done. Otherwise
 * the shared wording rules decide. BestFulfill files the last mile's whole leg
 * under an out-for-delivery sub-status, from the hand-off to the delivery
 * carrier on, so a scan there that reads as an arrival, a departure or the
 * partner's collection is in transit.
 */
export function bestfulfillStage(code: string | null, wording: string): ClassifiedWording | null {
  const seen = ROWS.get(key(code, normalizeStatusWording(wording)));
  if (seen) return { stage: seen, source: 'carrier_map' };
  if (NOTICE_KEYS.has(key(code, normalizeStatusWording(wording)))) return null;
  const worded = classifyWording(wording, 'pending');
  if (code?.startsWith('OutForDelivery_') && worded.source !== 'none' && (worded.stage === 'in_transit' || worded.stage === 'accepted')) {
    return { stage: 'in_transit', source: 'carrier_map' };
  }
  const coded = code ? subStatusStage(subCode(code), worded.source === 'none' ? 'pending' : worded.stage, wording) : undefined;
  // A customs code on a scan that says customs is done ("customs cleared") yields to the wording.
  if (coded && !(coded === 'customs' && worded.source !== 'none' && worded.stage !== 'customs')) return { stage: coded, source: 'carrier_map' };
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => {
    const staged = bestfulfillStage(code, wording);
    return staged?.source === 'carrier_map' ? staged.stage : undefined;
  },
  gaps: NOTICES,
};
