import type { CarrierEvent } from '../../core/result/index.js';
import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { yweRelayedStage } from '../ywe/status.js';

// Arrivals and departures, export clearance at the origin (670), flights and the hand-over to the local courier.
const MOVEMENTS = new Set(['300', '400', '420', '500', '670', '700', '800', '1000', '1150']);

// Where the parcel was left, who took it or a phone number after a scan's own words.
const DETAIL = /[.\s]*(?:\b(?:position|recipient|consignee|signed\s+by|received\s+by|phone)\s*[:：]|签收人|收件人|电话).*$/;

export function lmParcelStage(code: string | null, wording: string): Stage | undefined {
  if (code === '100') return 'registered';
  if (code && MOVEMENTS.has(code)) return 'in_transit';
  if (code === '850') return 'customs';
  const text = normalizeStatusWording(wording);
  if (code === '1215') {
    // The US last mile's own scans, in two wordings: with a closing period, its facilities name the kind of
    // facility or its code ("Parcel received by Local Facility.").
    const scan = text.replace(DETAIL, '').replace(/\.$/, '');
    // USPS adds its delivery window: "Out for Delivery, Expected Delivery Between 9:00am and 1:00pm".
    if (/^(?:parcel is )?out for delivery(?:, expected delivery (?:by|between) .+)?$/.test(scan)) return 'out_for_delivery';
    if (scan === 'processing at designated facility' || scan === 'processing at origin facility'
      || scan === 'in transit to destination facility' || scan === 'in transit to next facility'
      || /^parcel (?:received by|departed from) \S.*$/.test(scan)
      // USPS accepting the parcel follows the hand-over, so it is a movement too.
      || scan === 'arrived at hub' || /^(?:accepted at|arrived at|departed) usps (?:.+ )?facility$/.test(scan)) return 'in_transit';
  }
  if (code === '1300' && /^(?:parcel has been )?delivered(?:[., ]|$)/.test(text)) return 'delivered';
  // YWE's scans, its failed deliveries among them, as its own map reads them.
  return code === null || isLastMileCode(code) ? yweRelayedStage(text) : undefined;
}

/** The last mile's codes, whose wording is the delivering carrier's own: what the map doesn't know is left to the shared rules. */
export const isLastMileCode = (code: string): boolean => code === '1215' || code === '1300';

/**
 * The clearance agent can record the parcel after customs has let it go: the agent taking it to hand it on, not a new
 * clearance. Such a record, the scans given newest first, keeps the stage of the scan before it, with no source of its own.
 */
export function keepAgentAfterClearance(events: readonly CarrierEvent[]): void {
  let cleared = false;
  let before: CarrierEvent | undefined;
  for (const event of [...events].reverse()) {
    if (cleared && before?.stage && event.provider_code === '850') Object.assign(event, { stage: before.stage, stage_source: 'none' });
    if (event.provider_code === '1000') cleared = true;
    if (event.stage) before = event;
  }
}

export const statusMap: CarrierStatusMap = {
  stage: lmParcelStage,
  gaps: [
    { code: '430', note: 'Assigning a last-mile reference is administrative: the parcel keeps the stage of the scan before it.' },
    { code: '423', note: 'The last-mile label made at the sort facility is administrative: the parcel keeps the stage of the scan before it.' },
  ],
};
