import type { CarrierResult } from '../../core/result/index.js';
import { parseXpresion, xpresionNumber, type XpresionTenant } from '../airwings-india/xpresion.js';
import { aicsStage } from './status.js';

const AICS: Omit<XpresionTenant, 'endpoint' | 'visitor'> = {
  carrier: 'aics', name: 'AICS', origin: 'https://aics.in',
  page: (number) => `https://aics.in/tracking/?tracking_number=${encodeURIComponent(number)}`,
  // The page asks by reference, `Type` R, for every number, with all fields.
  request: { Type: 'R', ShowAllFields: 'Yes' },
  // The page's "Delivery Number" is the delivering partner's number; it shows no link for it.
  forwarding: { number: 'VendorAWBNo2', link: 'VendorLinkURL', name: 'VendorName' },
  showsService: true,
  stage: aicsStage,
};

/** The Xpresion service AICS's tracking page asks for numbers that start with 30, with the login it sends every visitor. */
export const AICS_FRANCHISE: XpresionTenant = {
  ...AICS, endpoint: 'https://franchise.arihantcourier.com/api/v1/Tracking/Tracking',
  visitor: { UserID: 'Arjun1', password: 'Arjun@1' }, // gitleaks:allow
};

/** The Xpresion service AICS's tracking page asks for every other number, with the login it sends every visitor. */
export const AICS_SHIP: XpresionTenant = {
  ...AICS, endpoint: 'https://ship.arihantcourier.com/api/v1/Tracking/Tracking',
  visitor: { UserID: 'SFG123', password: 'SFG123' }, // gitleaks:allow
};

export const normalizeAicsNumber = (raw: string): string => xpresionNumber(AICS_SHIP, raw);

/** The service the tracking page asks for a number, by its first two digits. */
export const aicsService = (raw: string): XpresionTenant => (normalizeAicsNumber(raw).startsWith('30') ? AICS_FRANCHISE : AICS_SHIP);

export const parseAics = (body: string, raw: string, httpStatus = 200): CarrierResult => parseXpresion(AICS_SHIP, body, raw, httpStatus);
