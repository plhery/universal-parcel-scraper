import type { XpresionTenant } from '../airwings-india/xpresion.js';
import { xpresionWordingStage } from '../airwings-india/xpresionWording.js';

/** TWN Logistics's Xpresion service, which the tracking page on twnlog.com asks. */
export const TWN_LOGISTICS: XpresionTenant = {
  carrier: 'twn-logistics', name: 'TWN Logistics', endpoint: 'https://xpresion.twnlog.com/api/v1/Tracking/Tracking',
  origin: 'https://twnlog.com', page: (number) => `https://twnlog.com/tracking.html?awbno=${encodeURIComponent(number)}`,
  // The login the tracking page sends for every visitor, written in the page itself.
  visitor: { UserID: 'CARD', Password: 'card@123' }, // gitleaks:allow
  // The page's "Forwarding AWB No.", the forwarding carrier's number for the parcel.
  forwarding: { number: 'VendorAWBNo1', link: 'VendorLinkURL', name: 'VendorName' },
  // No TWN Logistics scan wording is recorded yet.
  stage: xpresionWordingStage,
};
