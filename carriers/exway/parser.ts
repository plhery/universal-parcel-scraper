import type { XpresionTenant } from '../airwings-india/xpresion.js';
import { xpresionWordingStage } from '../airwings-india/xpresionWording.js';

/** Exway's Xpresion service, which the tracking page on exway.in asks. */
export const EXWAY: XpresionTenant = {
  carrier: 'exway', name: 'Exway', endpoint: 'https://cloud.exway.in/api/v1/Tracking/Tracking',
  origin: 'https://exway.in', page: () => 'https://exway.in/Tracking.html',
  // The login the tracking page sends for every visitor, written in the page itself.
  visitor: { UserID: 'test1', Password: 'test1@123' }, // gitleaks:allow
  // The page's "Forwarding No.", the forwarding carrier's number for the parcel.
  forwarding: { number: 'VendorAWBNo1', link: 'VendorLinkURL', name: 'VendorName' },
  // No Exway scan wording is recorded yet.
  stage: xpresionWordingStage,
};
