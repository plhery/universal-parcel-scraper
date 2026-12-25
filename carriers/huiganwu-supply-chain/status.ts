/**
 * Huiganwu Supply Chain's rows, by their wording: its own English sentences from Nanchang to the warehouse in the
 * United States, then USPS's scans in USPS's words. A text neither reads goes through the shared wording rules.
 */
import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { uspsStage } from '../usps/status.js';
import statuses from './statuses.json' with { type: 'json' };

// The line's rows name its centre at the start and again in 【】, and an older one names the country before the airport.
const keyed = (wording: string): string => wording.replace(/^.{1,60}? processing center(?=,| has received\b)/, '… processing center')
  .replace(/【[^】]{0,80}】/g, '【…】').replace(/^china, (?=arriving at the international airport\b)/, '');

const WORDINGS: ReadonlyMap<string, Stage> = new Map(statuses.entries
  .map((entry) => [keyed(normalizeStatusWording(entry.wording)), entry.stage as Stage]));

// USPS's scan, with its own sentence after an arrow on some rows: "Out for Delivery", "Delivered, In/At Mailbox -> Your
// item was delivered …".
const USPS_ROW = /\busps\b|\bpost office\b| -> your item\b|^(?:delivered, |out for delivery$|in transit to next facility$|delayed, in transit\b)/;

/** USPS's reading of a row in its words. The line has moved the parcel by then, so USPS's acceptance is a hand-over on the way. */
function uspsRowStage(wording: string): Stage | undefined {
  if (!USPS_ROW.test(wording)) return undefined;
  const stage = uspsStage(wording.split(' -> ', 1)[0]!);
  return stage === 'accepted' ? 'in_transit' : stage ?? undefined;
}

const mapped = (wording: string): Stage | undefined => WORDINGS.get(keyed(wording)) ?? uspsRowStage(wording);

/** A row's stage: the map, else the shared wording rules, else none. */
export function huiganwuStage(description: string): ClassifiedWording | null {
  const stage = mapped(normalizeStatusWording(description));
  if (stage) return { stage, source: 'carrier_map' };
  const worded = classifyWording(description, 'in_transit');
  return worded.source !== 'none' ? worded : null;
}

/** What the map says about a row's wording. */
export const statusMap: CarrierStatusMap = { stage: (_code, wording) => mapped(wording), gaps: [] };
