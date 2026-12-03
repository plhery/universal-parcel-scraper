import type { XpresionTenant } from '../airwings-india/xpresion.js';
import { xpresionWordingStage } from '../airwings-india/xpresionWording.js';

/** Courierwala Express's Xpresion service, which the tracking page on courierwalaexpress.in asks. */
export const COURIERWALA_EXPRESS: XpresionTenant = {
  carrier: 'courierwala-express', name: 'Courierwala Express', endpoint: 'https://xpresion.courierwalaexpress.in/api/v1/Tracking/Tracking',
  origin: 'https://courierwalaexpress.in', page: (number) => `https://courierwalaexpress.in/track-shipment.html?txtawbno=${encodeURIComponent(number)}`,
  // The login the tracking page sends for every visitor, written in the page itself.
  visitor: { UserID: 'CUSTRC', Password: '83D54B1C37' }, // gitleaks:allow
  // The page's "Delivery AWB No.", the forwarding carrier's number for the parcel.
  forwarding: { number: 'VendorAWBNo2', link: 'VendorLinkURL1', name: 'VendorName2' },
  // No Courierwala Express scan wording is recorded yet.
  stage: xpresionWordingStage,
};
