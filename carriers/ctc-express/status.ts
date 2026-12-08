import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * The status codes of CTC's tracker and the labels its page gives them. A pickup's first row is the
 * order (新單); 取件 rows are the pickup, 轉運 rows the transfer between stations and 配送 rows the
 * delivery round.
 */
const CODES: ReadonlyMap<string, readonly [Stage, string]> = new Map([
  ['new_order', ['registered', '新單']],
  ['pickup_exception', ['exception', '取件異常']],
  ['pickup_departure', ['accepted', '已取件']],
  ['pickup_arrived', ['in_transit', '取件到站']],
  ['transfer_departure', ['in_transit', '轉運中']],
  ['transfer_arrived', ['in_transit', '轉運到站']],
  // Kept at the station, as after a delivery round that did not hand it over.
  ['back_to_station', ['in_transit', '回站保管']],
  ['delivery_departure', ['out_for_delivery', '配送中']],
  ['delivery_exception', ['exception', '配送異常']],
  ['delivery_arrived', ['delivered', '配送完成']],
  ['cancelled', ['exception', '取消']],
]);

/** Codes that say nothing about where the parcel is, with the page's label. */
const UNSTAGED: ReadonlyMap<string, string> = new Map([
  ['modified', '空趟'],
  ['closed_normal', '正常結案'],
  ['closed_notification_order', '通知完成'],
]);

/** Driver assignments and an abnormal closing, which the page leaves out of the history. */
export const HIDDEN_CODES: ReadonlySet<string> = new Set(['dispatched', 'dispatch_rejected', 'closed_exception']);

/** The stage the map gives a status code. */
export function ctcMappedStage(code: string): Stage | undefined {
  return CODES.get(code)?.[0];
}

/** The page's label for a status code, when the map knows it. */
export function ctcLabel(code: string): string | undefined {
  return CODES.get(code)?.[1] ?? UNSTAGED.get(code);
}

export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? ctcMappedStage(code) : undefined),
  gaps: [
    { code: 'modified', note: '空趟, an empty run: a driver went out and came back without the parcel. It does not say where the parcel is.' },
    { code: 'closed_normal', note: '正常結案, the order closed normally: bookkeeping after the last scan, so the parcel keeps the stage of the scan before it.' },
    { code: 'closed_notification_order', note: '通知完成, the notice order is done: bookkeeping that does not say where the parcel is.' },
  ],
};
