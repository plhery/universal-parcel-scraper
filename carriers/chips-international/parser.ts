import type { XpresionTenant } from '../airwings-india/xpresion.js';
import { xpresionWordingStage } from '../airwings-india/xpresionWording.js';

/** Chips International's Xpresion service, which the tracking page on chipsinternational.in asks. */
export const CHIPS_INTERNATIONAL: XpresionTenant = {
  carrier: 'chips-international', name: 'Chips International', endpoint: 'https://chipsinternational.in/api/v1/Tracking/Tracking',
  origin: 'https://chipsinternational.in', page: (number) => `https://chipsinternational.in/tracking.html?awbno=${encodeURIComponent(number)}`,
  // The login the tracking page sends for every visitor, written in the page itself.
  visitor: { UserID: 'API', Password: 'Api@69912' }, // gitleaks:allow
  // The page's "Forwarding AWB No.", the forwarding carrier's number for the parcel.
  forwarding: { number: 'VendorAWBNo1', link: 'VendorLinkURL', name: 'VendorName' },
  // No Chips International scan wording is recorded yet.
  stage: xpresionWordingStage,
};
