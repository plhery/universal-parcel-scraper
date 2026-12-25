import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/** The order was cancelled. */
export const isCancelled = (code: string): boolean => code === 'AARAAL' || code === 'AARAAR';

/** The driver came and left a notice. */
export const isNoticeLeft = (code: string): boolean => code === 'RENAVI' || code === 'IE77';

/** The goods were found as ordered, which ends the issue an earlier code opened. */
export const isCompliant = (code: string): boolean => code.includes('RCA');

/** Goods with an issue. */
export const isIssue = (code: string): boolean => code.includes('AVA') && !isCompliant(code);

/** A delivery done, when the order's own status says so too. */
export const isDelivery = (code: string): boolean => code.startsWith('LIV');

/**
 * The stage of a scan's code, by the families the tracking page's script reads them in (view.js of its
 * jph-delivery-tracking plugin). A code outside them, or of a delivery, says nothing alone.
 */
export function jpHomeStage(code: string): Stage | undefined {
  if (isCancelled(code) || isIssue(code)) return 'exception';
  if (isNoticeLeft(code)) return 'failed_attempt';
  if (code.startsWith('ATURL')) return 'registered';
  if (code.startsWith('REC')) return 'in_transit';
  if (code.startsWith('CHALIV')) return 'out_for_delivery';
  if (isDelivery(code)) return undefined;
  if (code.includes('INC') || code.includes('REF')) return 'exception';
  if (code.includes('RDV') || code === 'PRINET' || code.includes('HUB') || code.includes('AGE')) return 'in_transit';
  return undefined;
}

export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? jpHomeStage(code) : undefined),
  gaps: [],
  gapNote: (code) => (code && isDelivery(code) ? 'A delivery only when the order’s own status says it is delivered.' : undefined),
};
