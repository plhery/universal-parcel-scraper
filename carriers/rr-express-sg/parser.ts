import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { InvalidInputError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { parseGetOnline, type GetOnlineMember } from '../skynet-worldwide/getonline.js';
import { rrExpressStage } from './status.js';

export const PROVIDER = 'RR Express';
/** The GETOnline page Frontier Force hosts for RR Express, `stid=rr`. */
export const RR_EXPRESS_TRACKER = 'https://tracking.frontierforce.com/go/plm-tracking';
// The tracker takes any reference and checks none; this keeps out what cannot be one.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{8,20}$/;
// A run of zeros is a placeholder, not a consignment number.
const PLACEHOLDER = /^0+$/;

/** A reference for RR Express's tracker: eight to twenty letters and digits with at least one digit, not all zeros. */
export function normalizeRrExpressNumber(raw: string): string {
  const number = raw.length <= 64 ? normalizeTrackingNumber(raw).toUpperCase() : '';
  if (!NUMBER.test(number) || PLACEHOLDER.test(number)) throw new InvalidInputError(PROVIDER, 'RR Express consignment numbers are eight to twenty letters and digits');
  return number;
}

export const RR_EXPRESS: GetOnlineMember = {
  carrier: 'rr-express-sg', provider: PROVIDER, name: 'RR Express', stid: 'rr', tracker: RR_EXPRESS_TRACKER,
  normalize: normalizeRrExpressNumber, stage: rrExpressStage,
};

/** The tracker's page for one consignment, `go/plm-tracking?stid=rr&cn=`. */
export const parseRrExpress = (html: string, rawNumber: string): CarrierResult => parseGetOnline(html, rawNumber, RR_EXPRESS);
