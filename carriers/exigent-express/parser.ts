import type { CarrierResult } from '../../core/result/index.js';
import { normalizeCourierPortalNumber, parseCourierPortal, type CourierPortalTenant } from '../logisimple/portal.js';
import { exigentExpressStage } from './status.js';

export const PROVIDER = 'ExigentExpress';
export const CARRIER = 'exigent-express';
export const EXIGENT_EXPRESS_ORIGIN = 'https://exigentexpress.pt';

export const EXIGENT_EXPRESS: CourierPortalTenant = {
  carrier: CARRIER, provider: PROVIDER, origin: EXIGENT_EXPRESS_ORIGIN,
  // The portal software's form examples and its other tenants' codes are twelve digits.
  layout: /^\d{12}$/, layoutMessage: 'Enter a twelve-digit ExigentExpress shipment code',
  stage: exigentExpressStage,
};

export const normalizeExigentExpressNumber = (raw: string): string => normalizeCourierPortalNumber(raw, EXIGENT_EXPRESS);
export const parseExigentExpress = (html: string, number: string): CarrierResult => parseCourierPortal(html, number, EXIGENT_EXPRESS);
