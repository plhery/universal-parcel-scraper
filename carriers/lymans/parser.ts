import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { InvalidInputError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { parseGetOnline, type GetOnlineMember } from '../skynet-worldwide/getonline.js';
import { lymansStage } from './status.js';

export const PROVIDER = 'LYMANS Courier Logistic';
/** The GETOnline page Frontier Force hosts for LYMANS, `stid=lymans`. */
export const LYMANS_TRACKER = 'https://tracking.frontierforce.com/go/plm-tracking';
// The tracker takes any reference and checks none; this keeps out what cannot be one.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{8,20}$/;
// A run of zeros is a placeholder, not a shipment number.
const PLACEHOLDER = /^0+$/;

/** A reference for LYMANS's tracker: eight to twenty letters and digits with at least one digit, not all zeros. */
export function normalizeLymansNumber(raw: string): string {
  const number = raw.length <= 64 ? normalizeTrackingNumber(raw).toUpperCase() : '';
  if (!NUMBER.test(number) || PLACEHOLDER.test(number)) throw new InvalidInputError(PROVIDER, 'LYMANS shipment numbers are eight to twenty letters and digits');
  return number;
}

export const LYMANS: GetOnlineMember = {
  carrier: 'lymans', provider: PROVIDER, name: 'LYMANS', stid: 'lymans', tracker: LYMANS_TRACKER,
  normalize: normalizeLymansNumber, stage: lymansStage,
};

/** The tracker's page for one shipment, `go/plm-tracking?stid=lymans&cn=`. */
export const parseLymans = (html: string, rawNumber: string): CarrierResult => parseGetOnline(html, rawNumber, LYMANS);
