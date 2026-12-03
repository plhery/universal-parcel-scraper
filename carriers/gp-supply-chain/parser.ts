import type { XpresionTenant } from '../airwings-india/xpresion.js';
import { xpresionWordingStage } from '../airwings-india/xpresionWording.js';

/** GP Supply Chain's Xpresion service, which the tracking page on customer.gpsupplychain.com asks. */
export const GP_SUPPLY_CHAIN: XpresionTenant = {
  carrier: 'gp-supply-chain', name: 'GP Supply Chain', endpoint: 'https://xpresion1.gpsupplychain.com/api/v1/Tracking/Tracking',
  origin: 'https://customer.gpsupplychain.com', page: (number) => `https://customer.gpsupplychain.com/tracking.aspx?txtAwb=${encodeURIComponent(number)}`,
  // The login the tracking page sends for every visitor, written in the page itself.
  visitor: { UserID: 'test1', Password: 'test@123' }, // gitleaks:allow
  // The page's "Forwarding AWB No.", the forwarding carrier's number for the parcel.
  forwarding: { number: 'VendorAWBNo1', link: 'VendorLinkURL', name: 'VendorName' },
  // No GP Supply Chain scan wording is recorded yet.
  stage: xpresionWordingStage,
};
