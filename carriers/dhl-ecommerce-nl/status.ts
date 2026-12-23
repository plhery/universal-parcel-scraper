/**
 * DHL eCommerce Netherlands status vocabulary.
 *
 * The gateway sends a status code and a coarse category on every event. The
 * codes and their English wording come from the translation file the tracking
 * page loads; `statuses.json` holds that list with the stage each code means.
 * A code the list does not know falls back to its category.
 */
import type { CarrierStatus } from '../../core/result/index.js';
import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

interface Entry { wording: string; stage: Stage }

const CODES = new Map<string, Entry>(statuses.entries.map((entry) => [entry.code, { wording: entry.wording, stage: entry.stage as Stage }]));

// The page files CUSTOMS and IN_DELIVERY under movement too: both hold sorting
// scans and next-day plans next to the clearance and courier scans the codes name.
const CATEGORIES: Record<string, Stage> = {
  DATA_RECEIVED: 'registered', LEG: 'registered', COLLECTION_EXPECTED: 'registered',
  COLLECTED: 'accepted',
  PREPROCESS: 'in_transit', UNDERWAY: 'in_transit', POSTPROCESS: 'in_transit', CUSTOMS: 'in_transit',
  IN_DELIVERY: 'in_transit', INTERVENTION: 'in_transit',
  DELIVERED: 'delivered',
  NOT_COLLECTED: 'exception', EXCEPTION: 'exception', PROBLEM: 'exception',
};

const STATUSES: Record<Stage, CarrierStatus> = {
  pending: 'pending', registered: 'pending', accepted: 'in_transit', in_transit: 'in_transit', customs: 'in_transit',
  ready_for_pickup: 'in_transit', out_for_delivery: 'out_for_delivery', delivered: 'delivered',
  failed_attempt: 'exception', returned: 'exception', exception: 'exception',
};

export interface DhlEcommerceNlStatus { description: string; stage?: Stage }

export function dhlEcommerceNlStatus(code: string, category: unknown): DhlEcommerceNlStatus {
  const known = CODES.get(code);
  if (known) return { description: known.wording, stage: known.stage };
  const stage = typeof category === 'string' && Object.hasOwn(CATEGORIES, category) ? CATEGORIES[category] : undefined;
  const words = code.replaceAll(/[_/-]+/g, ' ').toLowerCase();
  return { description: words.charAt(0).toUpperCase() + words.slice(1), ...(stage ? { stage } : {}) };
}

/** Codes that send the parcel back: their wording says so and the parcel is not back with its sender yet. */
const RETURN_STARTS: ReadonlySet<string> = new Set([...CODES]
  .filter(([, { wording, stage }]) => stage === 'exception'
    && /\breturn(?:ed)?\b[^.]*\b(?:sender|shipper)\b|\breturn your parcel\b|^parcel is returned$/i.test(wording))
  .map(([code]) => code));

/** Whether a code sends the parcel back to its sender: the movements after it are the return's. */
export function startsReturn(code: string): boolean {
  return RETURN_STARTS.has(code);
}

// The recipient's wishes: a neighbour, an agreed place, another day.
const REQUEST = 'INTERVENTION_RECEIVER_REQUESTS_';
const REQUEST_KEEPS: readonly (Stage | undefined)[] = ['registered', 'accepted', 'out_for_delivery', 'ready_for_pickup'];

// The notice of the delivery's hours, which also follows a parcel the courier has or has left at a pickup point.
const WINDOW_NOTICES: ReadonlySet<string> = new Set(['NOTIFICATION_OF_TIME_FRAME_HAS_BEEN_SENT', 'NOTIFICATION_OF_DELIVERY_TIME_HAS_BEEN_SENT']);

/**
 * Whether a scan leaves the parcel where the one before had it. The courier's drop-off scan at a ServicePoint or locker
 * can be recorded up to a second after the notice that the parcel is ready there, the notice of the delivery's hours can
 * come half a minute after the courier left the parcel at a pickup point, and a recipient can ask for another delivery
 * before the parcel is handed over or while the courier has it.
 */
export function keepsStage(code: string, before: Stage | undefined): boolean {
  if (code === 'DELIVERED_AT_PARCELSHOP') return before === 'ready_for_pickup';
  if (WINDOW_NOTICES.has(code)) return before === 'ready_for_pickup' || before === 'out_for_delivery';
  return code.startsWith(REQUEST) && REQUEST_KEEPS.includes(before);
}

export function statusForStage(stage: Stage): CarrierStatus {
  return STATUSES[stage];
}

/** The stage of each recorded wording, left out where two codes word it alike with different stages. */
const WORDINGS = new Map<string, Stage | undefined>();
for (const { wording, stage } of CODES.values()) {
  const key = normalizeStatusWording(wording);
  WORDINGS.set(key, WORDINGS.has(key) && WORDINGS.get(key) !== stage ? undefined : stage);
}

/**
 * What the map says about one scan: its code, else, for a copy without one, the wording the
 * tracking page gives a code. A code the list does not know stays open, since its category
 * staged it and the stored scan does not keep that.
 */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? CODES.get(code)?.stage : WORDINGS.get(wording)),
  gaps: [],
};
