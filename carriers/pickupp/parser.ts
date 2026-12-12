/**
 * Pickupp Hong Kong's public order reply, `gateway.hk.pickupp.io/v2/public/backbone/order/`, which
 * the merchant portal's tracking page reads, as [the Pickupp gateway](gateway.ts) describes.
 */
import type { CarrierResult } from '../../core/result/index.js';
import { normalizePickuppOrderNumber, parsePickuppOrder, type PickuppRegion } from './gateway.js';
import { pickuppAction } from './status.js';

export const PROVIDER = 'Pickupp Hong Kong';
export const CARRIER = 'pickupp';
export const TIMEZONE = 'Asia/Hong_Kong';

export const PICKUPP_HK: PickuppRegion = {
  carrier: CARRIER, provider: PROVIDER, suffix: 'HK', timezone: TIMEZONE,
  order: 'https://gateway.hk.pickupp.io/v2/public/backbone/order/', portal: 'https://portal.hk.pickupp.io', action: pickuppAction,
};

/** A Pickupp Hong Kong order number: PU, twelve digits and HK. */
export const normalizePickuppHkNumber = (raw: string): string => normalizePickuppOrderNumber(raw, PICKUPP_HK);

/** The gateway's reply for one order number, with its HTTP status. */
export const parsePickuppHk = (text: string, raw: string, status = 200): CarrierResult => parsePickuppOrder(text, raw, PICKUPP_HK, status);
