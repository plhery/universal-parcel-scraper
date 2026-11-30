import type { CarrierResult } from '../../core/result/index.js';
import { normalizeCourierPortalNumber, parseCourierPortal, type CourierPortalTenant } from '../logisimple/portal.js';
import { ranExpressStage } from './status.js';

export const PROVIDER = 'RAN Express';
export const CARRIER = 'ran-express';
export const RAN_EXPRESS_ORIGIN = 'https://ranexpress.pt';

export const RAN_EXPRESS: CourierPortalTenant = {
  carrier: CARRIER, provider: PROVIDER, origin: RAN_EXPRESS_ORIGIN,
  // The portal software's form examples and its other tenants' codes are twelve digits.
  layout: /^\d{12}$/, layoutMessage: 'Enter a twelve-digit RAN Express shipment code',
  stage: ranExpressStage,
};

export const normalizeRanExpressNumber = (raw: string): string => normalizeCourierPortalNumber(raw, RAN_EXPRESS);
export const parseRanExpress = (html: string, number: string): CarrierResult => parseCourierPortal(html, number, RAN_EXPRESS);
