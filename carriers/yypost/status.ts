import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { chinaPostRelayedStage } from '../china-post/status.js';
import { withoutGofoSupportLine } from '../gofo/support.js';
import { imileSentenceStage } from '../imile/status.js';
import statuses from './statuses.json' with { type: 'json' };

interface Entry { readonly wording?: string; readonly stage?: string | null; readonly note?: string }
const ENTRIES: readonly Entry[] = statuses.entries;

/**
 * YYpost's scans are English wording from its warehouse in Shenzhen, its air
 * line through Hong Kong and the destination's clearance. The map is the
 * wording recorded in `statuses.json`, null for one that moves nothing; other wording goes to the shared rules.
 */
const WORDINGS: ReadonlyMap<string, Stage | null> = new Map(ENTRIES.filter((entry) => entry.wording && entry.stage !== undefined)
  .map((entry) => [normalizeStatusWording(entry.wording!), entry.stage as Stage | null]));

// GOFO's failed delivery attempt in the United States, whatever reason follows the comma, as
// GOFO's own map reads its code 206.
const GOFO_ATTEMPT = /^delivery exception, /;

// The French last mile's failed attempt, its reason in brackets after the sentence: "Delivery Failed, Your shipment
// delivery attempt failed [Recipient not at home]".
const FAILED_ATTEMPT = /^delivery failed, your shipment delivery attempt failed \[[^\]]+\]$/;

// iMile's scans on its last mile, its sentence after YYpost's event name: "Delivery, Your order has arrived
// at 【…】". They read as iMile's map reads them, and its delivery day booked moves nothing.
const IMILE_LEG = /^delivery, (?=\S)/;

// PTT's movements on its Turkish leg, its event class after the place: "İSTANBUL(AVR), TRANSFER PROCESS,…". Turkish
// words can follow it, the ones for a parcel sent to customs among them.
const PTT_TRANSFER = /^[^,]{1,60}, (?:transfer process|in intrastate_transfer)(?:,|$)/;
const PTT_TO_CUSTOMS = /\bg[uü]mr[uü][gğ]e sevk edildi/;

// China Post's Chinese sentence as YYpost relays it, after the place and a comma: "广州市, 您的邮件…". Its movements
// and customs steps read as China Post's own map reads a relayed sentence.
const CHINA_POST_PLACE = /^[^,，。]{1,40}, (?=[【\p{Script=Han}])/u;

/**
 * The map's stage for a wording, as it came or in `normalizeStatusWording` form, null for one that moves
 * nothing. GOFO's relayed scans keep the support line GOFO appends to some of them, which the map reads without.
 */
function mappedStage(wording: string): Stage | null | undefined {
  const stripped = withoutGofoSupportLine(wording);
  const text = stripped === wording ? wording : stripped.replace(/\.$/, '');
  const lower = text.toLowerCase();
  const recorded = WORDINGS.get(normalizeStatusWording(text));
  if (recorded === null) return null;
  const mapped = recorded ?? (GOFO_ATTEMPT.test(lower) || FAILED_ATTEMPT.test(lower) ? 'failed_attempt'
    : PTT_TRANSFER.test(lower) ? PTT_TO_CUSTOMS.test(lower) ? 'customs' : 'in_transit' : undefined);
  const leg = mapped ? null : IMILE_LEG.exec(lower);
  return leg ? imileSentenceStage('', text.slice(leg[0].length)) : mapped ?? chinaPostRelayedStage(wording.replace(CHINA_POST_PLACE, ''));
}

/** A scan's stage: the map, else the shared wording rules, else nothing. */
export function yypostStage(wording: string): ClassifiedWording | null {
  const mapped = mappedStage(wording);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  if (mapped === null) return null;
  const worded = classifyWording(wording.replace(CHINA_POST_PLACE, ''), 'in_transit');
  return worded.source === 'none' ? null : worded;
}

/** Scans carry no code the adapter reads; the map reads the wording. */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? undefined : mappedStage(wording) ?? undefined),
  gaps: ENTRIES.filter((entry) => entry.stage === null).map((entry) => ({ wording: normalizeStatusWording(entry.wording!), note: entry.note! })),
  gapNote: (code, wording) => (!code && mappedStage(wording) === null
    ? "iMile's delivery day booked, on its last mile: it moves nothing, so the parcel keeps the stage it had." : undefined),
};
