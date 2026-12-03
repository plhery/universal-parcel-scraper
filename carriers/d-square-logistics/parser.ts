import type { XpresionTenant } from '../airwings-india/xpresion.js';
import { xpresionWordingStage } from '../airwings-india/xpresionWording.js';

/** D Square Logistics's Xpresion service, which the tracking page on dsquare.co.in asks. */
export const D_SQUARE_LOGISTICS: XpresionTenant = {
  carrier: 'd-square-logistics', name: 'D Square Logistics', endpoint: 'https://xpresion.dsquare.co.in/api/v1/Tracking/Tracking',
  origin: 'https://dsquare.co.in', page: (number) => `https://dsquare.co.in/track-your-shipment.html?txtawbno=${encodeURIComponent(number)}`,
  // The login the tracking page sends for every visitor, written in the page itself.
  visitor: { UserID: 'test1', Password: 'zn+lfiytw+c=' }, // gitleaks:allow
  // The page's "Delivery AWB No.", the forwarding carrier's number for the parcel.
  forwarding: { number: 'VendorAWBNo2', link: 'VendorLinkURL', name: 'VendorName2' },
  // No D Square Logistics scan wording is recorded yet.
  stage: xpresionWordingStage,
};
