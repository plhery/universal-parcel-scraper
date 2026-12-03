import type { XpresionTenant } from '../airwings-india/xpresion.js';
import { xpresionWordingStage } from '../airwings-india/xpresionWording.js';

/** Accord Global Express's Xpresion service, which the tracking page on accordglobalexpress.com asks. */
export const ACCORD_GLOBAL_EXPRESS: XpresionTenant = {
  carrier: 'accord-global-express', name: 'Accord Global Express', endpoint: 'https://accord360.com/api/v1/Tracking/Tracking',
  origin: 'https://accordglobalexpress.com', page: (number) => `https://accordglobalexpress.com/Track.html?txtawbno=${encodeURIComponent(number)}`,
  // The login the tracking page sends for every visitor, written in the page itself.
  visitor: { UserID: 'api', Password: 'KSZ/QecIzFM6nnRPv3XGHw==' }, // gitleaks:allow
  // The page's "Delivery AWB No.", the forwarding carrier's number for the parcel.
  forwarding: { number: 'VendorAWBNo2', link: 'VendorLinkURL1', name: 'VendorName2' },
  // No Accord Global Express scan wording is recorded yet.
  stage: xpresionWordingStage,
};
