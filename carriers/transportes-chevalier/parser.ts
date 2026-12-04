import type { CarrierResult } from '../../core/result/index.js';
import { parseFivePostal } from '../certipostal/fivepostal.js';
import { TENANT } from './adapter.js';

export const provider = TENANT.carrier;

/** Transportes Chevalier's reply for one guide, read by the shared FivePostal reader. */
export function parseTracking(body: string, number: string, status: number): CarrierResult {
  return parseFivePostal(body, number, status, TENANT);
}
