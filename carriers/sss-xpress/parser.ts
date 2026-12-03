import type { XpresionTenant } from '../airwings-india/xpresion.js';
import { xpresionWordingStage } from '../airwings-india/xpresionWording.js';

/** SSS Xpress's Xpresion service, which the tracking page on sssxpress.in asks. */
export const SSS_XPRESS: XpresionTenant = {
  carrier: 'sss-xpress', name: 'SSS Xpress', endpoint: 'https://xpresion.sssxpress.in/api/v1/Tracking/Tracking',
  origin: 'https://sssxpress.in', page: (number) => `https://sssxpress.in/tracking.html?awbno=${encodeURIComponent(number)}`,
  // The login the tracking page sends for every visitor, written in the page itself.
  visitor: { UserID: 'CARD', Password: 'card@123' }, // gitleaks:allow
  // The page's "Forwarding AWB No.", the forwarding carrier's number for the parcel.
  forwarding: { number: 'VendorAWBNo2', link: 'VendorLinkURL1', name: 'VendorName2' },
  // No SSS Xpress scan wording is recorded yet.
  stage: xpresionWordingStage,
};
