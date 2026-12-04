import type { CarrierResult } from '../../core/result/index.js';
import { parseFivePostal } from '../certipostal/fivepostal.js';
import { TENANT } from './adapter.js';

export const provider = TENANT.carrier;

/** Pronto Envíos's reply for one guide, read by the shared FivePostal reader. */
export function parseTracking(body: string, number: string, httpStatus: number): CarrierResult {
  return parseFivePostal(body, number, httpStatus, TENANT);
}
