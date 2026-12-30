import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/** The heading Temu files the shop's own steps under, from the order to the packed parcel. */
export const ORDERED = 'Order Placed';

type Entry = { code: string; wording?: string; stage: string };
const ENTRIES = statuses.entries as Entry[];
// Temu's own steps, each worded one way.
const WORDINGS = new Map(ENTRIES.flatMap((entry) => entry.wording ? [[normalizeStatusWording(entry.wording), entry.stage as Stage] as const] : []));
/** The delivery carrier's waybill with its number after the wording: "Waybill Generated for …". */
const WAYBILL_FOR = /^(waybill generated for) (?=[a-z-]*\d)[a-z0-9]+(?:-[a-z0-9]+)*$/;
// The heading a step is filed under, for a scan of the delivery carrier's, which Temu relays in its words.
const HEADINGS = new Map(ENTRIES.flatMap((entry) => entry.wording ? [] : [[entry.code, entry.stage as Stage] as const]));

/** The words of a relayed problem scan, whose reason follows in brackets: "Issue Parcel Reason【…】". */
const ISSUE = /^issue parcel reason\s*【([^】]*)】/i;
/** A courier who came and met nobody, or could not call ahead. */
const UNREACHED = /cannot be reached|no answer|not (?:at )?home|not available|unavailable|unreachable/i;

/**
 * A step's stage: Temu's own wording, else what a relayed scan's wording says, else its heading. A
 * heading that says the same settles the scan's wording. A problem scan's heading only says how far the
 * parcel is, so its reason decides, and one that says nothing is an exception.
 */
export function temuOrderStage(heading: string | null, wording: string): ClassifiedWording | null {
  const own = WORDINGS.get(normalizeStatusWording(wording).replace(WAYBILL_FOR, '$1 …'));
  if (own) return { stage: own, source: 'carrier_map' };
  const issue = ISSUE.exec(wording.trim())?.[1];
  if (issue !== undefined) return { stage: UNREACHED.test(issue) ? 'failed_attempt' : 'exception', source: 'carrier_map' };
  // The names of the sites a scan brackets say nothing of the parcel.
  const worded = classifyWording(wording.replace(/【[^】]*】/g, ' '), 'in_transit');
  const filed = heading === null ? undefined : HEADINGS.get(heading);
  if (worded.source !== 'none' && worded.stage !== 'in_transit' && worded.stage !== filed) return worded;
  if (filed) return { stage: filed, source: 'carrier_map' };
  if (worded.source !== 'none' || heading === null) return worded.source === 'none' ? null : worded;
  const headed = classifyWording(heading, 'in_transit');
  return headed.source === 'none' ? null : headed;
}

export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => {
    const read = temuOrderStage(code, wording);
    return read?.source === 'carrier_map' ? read.stage : undefined;
  },
  gaps: [],
};
