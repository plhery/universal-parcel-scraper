import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

const WORDINGS = new Map<string, Stage>(statuses.entries.filter((entry) => entry.stage)
  .map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage]));

// USPS's explanation of a row copied without its status, which names the time: "Your item could not be delivered or
// returned to sender. As of … it is being forwarded to the USPS Mail Recovery Center …".
const MAIL_RECOVERY = /^your item could not be delivered or returned to sender\b.*\bforwarded to the usps mail recovery center\b/;

// USPS's round with the delivery it promises, "Out for Delivery, Expected Delivery by 5:15pm" or "Between 1:15pm and 4:15pm".
const PROMISED_ROUND = /^out for delivery, expected delivery (?:by \d{1,2}:\d{2} ?[ap]m|between \d{1,2}:\d{2} ?[ap]m and \d{1,2}:\d{2} ?[ap]m)$/;

/**
 * The stage Kun Express's map gives one of its own rows, by its `normalizeStatusWording`
 * wording. The warehouse's departure can name its place after "货物离开" (the goods left). The
 * rows it copies from USPS that the map lists take its stages: the USPS acceptance comes after
 * the flight, long after the warehouse accepted the parcel, so it is transit. Other copied rows
 * are left to the shared wording rules.
 */
export function kunExpressStage(_code: string | null, wording: string): Stage | undefined {
  return WORDINGS.get(PROMISED_ROUND.test(wording) ? 'out for delivery' : wording) ?? (wording.startsWith('货物离开') ? 'in_transit' : MAIL_RECOVERY.test(wording) ? 'exception' : undefined);
}

// Rows the map lists without a stage: a copied row left with its place alone.
const GAPS = statuses.entries.flatMap((entry) => (entry.stage ? [] : [{ wording: normalizeStatusWording(entry.wording), note: entry.note ?? '' }]));

// USPS's rows that start the parcel's way back to its sender.
const RETURN_STARTS: ReadonlySet<string> = new Set(['returned to sender', 'return to sender processed']);

export const statusMap: CarrierStatusMap = {
  stage: kunExpressStage,
  gaps: GAPS,
  returnTrip: 'After a return USPS starts, its facility scans are the parcel on its way back to the sender, until a new label sends it again, as the adapter reads them.',
  startsReturn: (_code, wording) => RETURN_STARTS.has(wording),
  endsReturn: ({ wording }) => wording === 'shipping label created',
};
