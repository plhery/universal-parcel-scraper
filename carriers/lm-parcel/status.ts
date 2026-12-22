import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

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
    if (scan === 'out for delivery' || scan === 'parcel is out for delivery') return 'out_for_delivery';
    if (scan === 'processing at designated facility' || scan === 'processing at origin facility'
      || scan === 'in transit to destination facility' || scan === 'in transit to next facility'
      || /^parcel (?:received by|departed from) \S.*$/.test(scan)) return 'in_transit';
  }
  if (code === '1300' && /^delivered(?:[., ]|$)/.test(text)) return 'delivered';
  return undefined;
}

export const statusMap: CarrierStatusMap = {
  stage: lmParcelStage,
  gaps: [
    { code: '430', note: 'Assigning a last-mile reference is administrative: the parcel keeps the stage of the scan before it.' },
    { code: '423', note: 'The last-mile label made at the sort facility is administrative: the parcel keeps the stage of the scan before it.' },
  ],
};
