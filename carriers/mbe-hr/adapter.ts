import type { CarrierResult } from '../../core/result/index.js';
import { mbeHubAdapter, normalizeMbeNumber, parseMbeHub, type MbeCountry } from '../mbe-it/hub.js';

export const PROVIDER = 'mbe-hr';
const CROATIA: MbeCountry = { id: PROVIDER, name: 'MBE Croatia', country: 'HR' };

/** An MBE Croatia shipment or package code, with its hyphens, or the courier's own number for a package. */
export const normalizeMbeHrNumber = (raw: string): string => normalizeMbeNumber(raw, CROATIA.country, CROATIA.id, CROATIA.name);

/** The hub's reply for one number, as the adapter reads it. */
export const parseMbeHr = (payload: unknown, raw: string): CarrierResult => parseMbeHub(payload, normalizeMbeHrNumber(raw), CROATIA.id, CROATIA.name);

export const adapter = mbeHubAdapter(CROATIA);
