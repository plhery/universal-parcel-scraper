import type { CarrierResult } from '../../core/result/index.js';
import { TENANT } from './adapter.js';
import { parseMultitrack } from './multitrack.js';

export const provider = TENANT.provider;

/** Calidex's reply to the Guía search, read by the platform's shared reader. */
export function parseTracking(raw: string, number: string): CarrierResult {
  return parseMultitrack(raw, number, TENANT);
}
