import type { XpresionTenant } from '../airwings-india/xpresion.js';
import { xpresionWordingStage } from '../airwings-india/xpresionWording.js';

/** Global Express (India)'s Xpresion service, which the tracking page on globalexpresslogistic.com asks. */
export const GLOBAL_EXPRESS_IN: XpresionTenant = {
  carrier: 'global-express-in', name: 'Global Express (India)', endpoint: 'https://xpresion.globalexpresslogistic.com/api/v1/Tracking/Tracking',
  origin: 'https://globalexpresslogistic.com', page: (number) => `https://globalexpresslogistic.com/tracking.html?txtawbno=${encodeURIComponent(number)}`,
  // The login the tracking page sends for every visitor, written in the page itself.
  visitor: { UserID: 'test1', Password: 'test@123' }, // gitleaks:allow
  // The page's "Forwarding AWB No.", the forwarding carrier's number for the parcel.
  forwarding: { number: 'VendorAWBNo1', link: 'VendorLinkURL', name: 'VendorName' },
  // No Global Express (India) scan wording is recorded yet.
  stage: xpresionWordingStage,
};
