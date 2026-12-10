import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { chinaPostLabel, chinaPostRelayedStage } from '../china-post/status.js';
import statuses from './statuses.json' with { type: 'json' };

const WORDINGS = new Map<string, Stage>(statuses.entries.filter((entry) => entry.stage)
  .map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage]));
// The rows listed without a stage: notices that move nothing.
const GAPS = statuses.entries.filter((entry) => !entry.stage)
  .map((entry) => ({ wording: normalizeStatusWording(entry.wording), note: entry.note ?? '' }));
// The hand-over to another last-mile carrier, which goes on with that carrier's number.
const NEW_VENDOR = /^the warehouse changed the last-mile vendor\b/;
// USPS's notice that the origin post is preparing the item, relayed with USPS's sentence after an arrow.
const ORIGIN_POST_NOTICE = /^origin post is preparing shipment -> /;
const ORIGIN_POST_NOTE = GAPS.find(({ wording }) => wording === 'origin post is preparing shipment')?.note;
const REPEATED = /^(.+?)\s*\(\1\)$/;
// A row that is a waybill alone, the last-mile carrier's (GOFO's "GFUS…"), written when BYT labels the parcel for it.
const WAYBILL_ROW = /^[a-z]{2,4}\d{10,30}$/;
const WAYBILL_NOTE = 'The last-mile carrier\'s waybill written as a row of its own, which hands the parcel on rather than moving '
  + 'it: the parcel keeps the stage of the scan before it.';

/**
 * The stage BYT's map gives a row, by its `normalizeStatusWording` wording. A row's kind code,
 * when it has one, groups many wordings and decides nothing. China Post's scans, which BYT relays
 * in Chinese for the parcels it posts, are listed by their label without its places in 【】
 * ("邮件到达处理中心【…】"), or read as China Post's own relayed wordings are.
 */
export function bytStage(_code: string | null, given: string): Stage | undefined {
  // A wording written again in parentheses, as rows stored before the adapter dropped the copy hold it.
  const wording = REPEATED.exec(given)?.[1] ?? given;
  return WORDINGS.get(wording) ?? (NEW_VENDOR.test(wording) ? 'in_transit'
    : (wording.includes('【') ? WORDINGS.get(normalizeStatusWording(chinaPostLabel(wording))) : undefined) ?? chinaPostRelayedStage(wording));
}

export const statusMap: CarrierStatusMap = {
  stage: bytStage,
  gaps: GAPS,
  gapNote: (_code, wording) => (ORIGIN_POST_NOTICE.test(wording) ? ORIGIN_POST_NOTE
    : WAYBILL_ROW.test(wording) ? WAYBILL_NOTE : undefined),
};
