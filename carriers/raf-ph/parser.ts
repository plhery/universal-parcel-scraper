import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { InvalidInputError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { parseGetOnline, type GetOnlineMember } from '../skynet-worldwide/getonline.js';
import { rafStage } from './status.js';

export const PROVIDER = 'RAF International Forwarding';
/** The GETOnline page Frontier Force hosts for RAF, `stid=raf`. */
export const RAF_TRACKER = 'https://tracking.frontierforce.com/go/plm-tracking';
// The tracker takes any reference and checks none; this keeps out what cannot be one.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{8,20}$/;
// A run of zeros is a placeholder, not a shipment number.
const PLACEHOLDER = /^0+$/;

/** A reference for RAF's tracker: eight to twenty letters and digits with at least one digit, not all zeros. */
export function normalizeRafNumber(raw: string): string {
  const number = raw.length <= 64 ? normalizeTrackingNumber(raw).toUpperCase() : '';
  if (!NUMBER.test(number) || PLACEHOLDER.test(number)) throw new InvalidInputError(PROVIDER, 'RAF shipment numbers are eight to twenty letters and digits');
  return number;
}

export const RAF: GetOnlineMember = {
  carrier: 'raf-ph', provider: PROVIDER, name: 'RAF', stid: 'raf', tracker: RAF_TRACKER,
  normalize: normalizeRafNumber, stage: rafStage,
};

/** The tracker's page for one shipment, `go/plm-tracking?stid=raf&cn=`. */
export const parseRaf = (html: string, rawNumber: string): CarrierResult => parseGetOnline(html, rawNumber, RAF);
