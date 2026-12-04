import type { CarrierResult } from '../../core/result/index.js';
import { TENANT } from './adapter.js';
import { parseFivePostal } from './fivepostal.js';

export const provider = TENANT.carrier;

/** Certipostal's reply for one guide, read by the shared FivePostal reader. */
export function parseTracking(body: string, number: string, httpStatus: number): CarrierResult {
  return parseFivePostal(body, number, httpStatus, TENANT);
}
