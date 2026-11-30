import type { CarrierResult } from '../../core/result/index.js';
import { normalizeCourierPortalNumber, parseCourierPortal, type CourierPortalTenant } from '../logisimple/portal.js';
import { interCourierStage } from './status.js';

export const PROVIDER = 'Intercourier';
export const CARRIER = 'inter-courier';
export const INTER_COURIER_ORIGIN = 'https://intercourier.pt';

export const INTER_COURIER: CourierPortalTenant = {
  carrier: CARRIER, provider: PROVIDER, origin: INTER_COURIER_ORIGIN,
  // The form's examples, now and in its earlier version, are twelve digits.
  layout: /^\d{12}$/, layoutMessage: 'Enter a twelve-digit Intercourier shipment code',
  stage: interCourierStage,
};

export const normalizeInterCourierNumber = (raw: string): string => normalizeCourierPortalNumber(raw, INTER_COURIER);
export const parseInterCourier = (html: string, number: string): CarrierResult => parseCourierPortal(html, number, INTER_COURIER);
