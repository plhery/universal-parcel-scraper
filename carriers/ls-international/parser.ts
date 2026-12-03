import type { XpresionTenant } from '../airwings-india/xpresion.js';
import { xpresionWordingStage } from '../airwings-india/xpresionWording.js';

/** LS International Couriers's Xpresion service, which the tracking page on lsinternational.in asks. */
export const LS_INTERNATIONAL: XpresionTenant = {
  carrier: 'ls-international', name: 'LS International Couriers', endpoint: 'https://xpresion.lsinternational.in/api/v1/Tracking/Tracking',
  origin: 'https://lsinternational.in', page: (number) => `https://lsinternational.in/home/tracking?awbno=${encodeURIComponent(number)}`,
  // The login the tracking page sends for every visitor, written in the page itself.
  visitor: { UserID: 'CARD', Password: 'zn+lfiytw+c=' }, // gitleaks:allow
  // The page's "Delivery AWB No.", the forwarding carrier's number for the parcel.
  forwarding: { number: 'VendorAWBNo2', link: 'VendorLinkURL', name: 'VendorName2' },
  // No LS International Couriers scan wording is recorded yet.
  stage: xpresionWordingStage,
};
