import type { CarrierResult } from '../../core/result/index.js';
import { parseXpresion, xpresionNumber, type XpresionTenant } from '../airwings-india/xpresion.js';
import { khubaniStage } from './status.js';

/** Khubani Air Pack's Xpresion service, which the tracking page on khubaniairpack.com asks. */
export const KHUBANI_AIR_PACK: XpresionTenant = {
  carrier: 'khubani-air-pack', name: 'Khubani Air Pack', endpoint: 'https://xpresion.khubaniairpack.com/api/v1/Tracking/Tracking',
  origin: 'https://www.khubaniairpack.com', page: (number) => `https://www.khubaniairpack.com/tracking.html?awbno=${encodeURIComponent(number)}`,
  // The login the tracking page sends for every visitor, written in the page itself.
  visitor: { UserID: 'test1', Password: 'test@123' }, // gitleaks:allow
  // The page's "Delivery AWB No.", which opens the forwarding carrier's link with that number.
  forwarding: { number: 'VendorAWBNo1', link: 'VendorLinkURL', name: 'VendorName' },
  stage: khubaniStage,
};

export const normalizeKhubaniNumber = (raw: string): string => xpresionNumber(KHUBANI_AIR_PACK, raw);
export const parseKhubani = (body: string, raw: string, httpStatus = 200): CarrierResult => parseXpresion(KHUBANI_AIR_PACK, body, raw, httpStatus);
