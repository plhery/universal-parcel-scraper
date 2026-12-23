import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, statusGapNote, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

type Entry = { code?: string; wording: string; stage?: string };
const ENTRIES = statuses.entries as readonly Entry[];

/**
 * The stage of each order status GHN writes on a scan, by its code. The tracking page's own
 * labels name most of them (`statuses.json`); the codes after them are the moves between the
 * named ones that its progress rail places, which it gives no label.
 */
const CODES: ReadonlyMap<string, Stage> = new Map([
  ...ENTRIES.flatMap((entry) => (entry.code && entry.stage ? [[entry.code, entry.stage as Stage] as const] : [])),
  // A failed pickup is tried again; the parcel is still with the sender.
  ['pick_fail', 'registered'],
  // GHN takes the parcel in at a post office, from the sender or its courier.
  ['picking_to_storing', 'accepted'], ['rtp_to_storing', 'accepted'],
  ['picked_to_storing', 'in_transit'],
  // Back at the delivery post office after an attempt, or held there for the sender's choice.
  ['delivery_fail_to_storing', 'in_transit'], ['waiting_to_return_to_storing', 'in_transit'],
  // On the way back to the sender.
  ['storing_to_return', 'exception'], ['return_to_storing', 'exception'], ['return_fail_to_storing', 'exception'],
  ['damaged', 'exception'],
]);

/** The page's labels and GHN's own descriptions of its statuses, for a scan whose code the map does not know. */
const WORDINGS: ReadonlyMap<string, Stage> = new Map(ENTRIES.flatMap((entry) => (entry.stage
  ? [[normalizeStatusWording(entry.wording), entry.stage as Stage] as const] : [])));

/** The codes of the way back to the sender, until `returned`, and the page's labels of them, for a code the map does not know. */
const WAY_BACK: ReadonlySet<string> = new Set(['return', 'return_transporting', 'return_sorting', 'returning', 'return_fail',
  'storing_to_return', 'return_to_storing', 'return_fail_to_storing']);
const WAY_BACK_WORDINGS: ReadonlySet<string> = new Set(ENTRIES.flatMap((entry) => (entry.code && WAY_BACK.has(entry.code)
  ? [normalizeStatusWording(entry.wording)] : [])));

/** Whether a scan has the parcel on its way back to the sender. */
export function ghnWayBack(code: string | null, description: string): boolean {
  return code && CODES.has(code) ? WAY_BACK.has(code) : WAY_BACK_WORDINGS.has(normalizeStatusWording(description));
}

const CLOSING = 'GHN closes the order after its delivery or return, which moves nothing.';

export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? CODES.get(code) : undefined) ?? WORDINGS.get(wording),
  gaps: [
    { code: 'waiting_to_finish', note: CLOSING }, { code: 'finish', note: CLOSING },
    { wording: normalizeStatusWording('Chờ hoàn tất'), note: CLOSING }, { wording: normalizeStatusWording('Hoàn tất'), note: CLOSING },
  ],
  wholeWording: true,
  returnTrip: 'Once GHN starts a return, its later moves take the parcel back to the sender, and the return\'s delivery is the sender\'s.',
  startsReturn: ghnWayBack,
};

/** A scan's stage: the map by its status code and wording, else the shared wording rules unless the map leaves it out. */
export function ghnStage(code: string | null, description: string): ClassifiedWording | null {
  const wording = normalizeStatusWording(description);
  const stage = statusMap.stage(code, wording);
  if (stage) return { stage, source: 'carrier_map' };
  if (statusGapNote(statusMap, code, wording)) return null;
  const worded = classifyWording(description, 'in_transit');
  return worded.source === 'none' ? null : worded;
}
