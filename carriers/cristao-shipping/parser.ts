import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { InvalidInputError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { parseGetOnline, type GetOnlineMember } from '../skynet-worldwide/getonline.js';
import { cristaoStage } from './status.js';

export const PROVIDER = 'Cristao Shipping & Marine Logistics';
/** The GETOnline page Frontier Force hosts for Cristao, `stid=cristao`. */
export const CRISTAO_TRACKER = 'https://tracking.frontierforce.com/go/plm-tracking';
// The tracker takes any reference and checks none; this keeps out what cannot be one.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{8,20}$/;
// A run of zeros is a placeholder, not a shipment number.
const PLACEHOLDER = /^0+$/;

/** A reference for Cristao's tracker: eight to twenty letters and digits with at least one digit, not all zeros. */
export function normalizeCristaoNumber(raw: string): string {
  const number = raw.length <= 64 ? normalizeTrackingNumber(raw).toUpperCase() : '';
  if (!NUMBER.test(number) || PLACEHOLDER.test(number)) throw new InvalidInputError(PROVIDER, 'Cristao shipment numbers are eight to twenty letters and digits');
  return number;
}

export const CRISTAO: GetOnlineMember = {
  carrier: 'cristao-shipping', provider: PROVIDER, name: 'Cristao', stid: 'cristao', tracker: CRISTAO_TRACKER,
  normalize: normalizeCristaoNumber, stage: cristaoStage,
};

/** The tracker's page for one shipment, `go/plm-tracking?stid=cristao&cn=`. */
export const parseCristao = (html: string, rawNumber: string): CarrierResult => parseGetOnline(html, rawNumber, CRISTAO);
