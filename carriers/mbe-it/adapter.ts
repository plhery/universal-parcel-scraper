import type { CarrierResult } from '../../core/result/index.js';
import { mbeHubAdapter, MbeHubTracker, normalizeMbeNumber, parseMbeHub, type MbeCountry } from './hub.js';

export const PROVIDER = 'mbe-it';
const ITALY: MbeCountry = { id: PROVIDER, name: 'MBE Italy', country: 'IT' };

/** An MBE Italy shipment or package code, with its hyphens, or the courier's own number for a package. */
export const normalizeMbeItNumber = (raw: string): string => normalizeMbeNumber(raw, ITALY.country, ITALY.id, ITALY.name);

/** The hub's reply for one number, as the adapter reads it. */
export const parseMbeIt = (payload: unknown, raw: string): CarrierResult => parseMbeHub(payload, normalizeMbeItNumber(raw), ITALY.id, ITALY.name);

export class MbeItTracker extends MbeHubTracker {
  constructor(options: ConstructorParameters<typeof MbeHubTracker>[1] = {}) { super(ITALY, options); }
}

export const adapter = mbeHubAdapter(ITALY);
