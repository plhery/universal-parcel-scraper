import type { CarrierResult } from '../../core/result/index.js';
import { normalizeCourierPortalNumber, parseCourierPortal, type CourierPortalTenant } from '../logisimple/portal.js';
import { fozPostStage } from './status.js';

export const PROVIDER = 'Foz Post';
export const CARRIER = 'foz-post';
export const FOZ_POST_ORIGIN = 'https://fozpost.com';

export const FOZ_POST: CourierPortalTenant = {
  carrier: CARRIER, provider: PROVIDER, origin: FOZ_POST_ORIGIN,
  // The form's examples and the public sample are twelve digits.
  layout: /^\d{12}$/, layoutMessage: 'Enter a twelve-digit Foz Post shipment code',
  stage: fozPostStage,
};

export const normalizeFozPostNumber = (raw: string): string => normalizeCourierPortalNumber(raw, FOZ_POST);
export const parseFozPost = (html: string, number: string): CarrierResult => parseCourierPortal(html, number, FOZ_POST);
