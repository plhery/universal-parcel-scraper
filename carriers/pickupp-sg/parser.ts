/**
 * Pickupp Singapore's public order reply, `gateway.sg.pickupp.io/v2/public/backbone/order/`, which
 * the merchant portal's tracking page reads. Pickupp Hong Kong's gateway answers alike, so the
 * reading is shared in [the Pickupp gateway](../pickupp/gateway.ts).
 */
import type { CarrierResult } from '../../core/result/index.js';
import { normalizePickuppOrderNumber, parsePickuppOrder, type PickuppRegion } from '../pickupp/gateway.js';
import { pickuppSgAction } from './status.js';

export const PROVIDER = 'Pickupp Singapore';
export const CARRIER = 'pickupp-sg';
export const TIMEZONE = 'Asia/Singapore';

export const PICKUPP_SG: PickuppRegion = {
  carrier: CARRIER, provider: PROVIDER, suffix: 'SG', timezone: TIMEZONE,
  order: 'https://gateway.sg.pickupp.io/v2/public/backbone/order/', portal: 'https://portal.sg.pickupp.io', action: pickuppSgAction,
};

/** A Pickupp Singapore order number: PU, twelve digits and SG. */
export const normalizePickuppSgNumber = (raw: string): string => normalizePickuppOrderNumber(raw, PICKUPP_SG);

/** The gateway's reply for one order number, with its HTTP status. */
export const parsePickuppSg = (text: string, raw: string, status = 200): CarrierResult => parsePickuppOrder(text, raw, PICKUPP_SG, status);
