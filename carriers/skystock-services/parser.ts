import type { XpresionTenant } from '../airwings-india/xpresion.js';
import { xpresionWordingStage } from '../airwings-india/xpresionWording.js';

/** Skystock Services's Xpresion service, which the tracking page on skystockservices.in asks. */
export const SKYSTOCK_SERVICES: XpresionTenant = {
  carrier: 'skystock-services', name: 'Skystock Services', endpoint: 'https://xpresion.skystockservices.in/api/v1/Tracking/Tracking',
  origin: 'https://skystockservices.in', page: () => 'https://skystockservices.in/tracking.html',
  // The login the tracking page sends for every visitor, written in the page itself.
  visitor: { UserID: 'CARD', Password: 'card@123' }, // gitleaks:allow
  // The page's "Forwarding AWB No.", the forwarding carrier's number for the parcel.
  forwarding: { number: 'VendorAWBNo1', link: 'VendorLinkURL', name: 'VendorName' },
  // No Skystock Services scan wording is recorded yet.
  stage: xpresionWordingStage,
};
