import { normalizeTrackingNumber } from '../../core/detection/normalize.js';

/** A waybill's `QH` and twelve digits without its `FS`. */
const WITHOUT_ENDING = /^QH\d{12}$/;

/**
 * The number with the `FS` of a waybill given without it put back, since the
 * tracker finds a waybill only whole. Any other number is returned normalized.
 * The tracking link's form is `urlForms` in carrier.json.
 */
export function fsqhWaybill(raw: string): string {
  const number = normalizeTrackingNumber(raw);
  return WITHOUT_ENDING.test(number) ? `${number}FS` : number;
}
