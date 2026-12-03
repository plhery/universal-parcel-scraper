import type { XpresionTenant } from '../airwings-india/xpresion.js';
import { xpresionWordingStage } from '../airwings-india/xpresionWording.js';

/** LTL Couriers's Xpresion service, which the tracking page on ltlexpress.in asks. */
export const LTL_COURIERS: XpresionTenant = {
  carrier: 'ltl-couriers', name: 'LTL Couriers', endpoint: 'https://xpresion.ltlexpress.in/api/v1/Tracking/Tracking',
  origin: 'https://ltlexpress.in', page: () => 'https://ltlexpress.in/tracking.html',
  // The login the tracking page sends for every visitor, written in the page itself.
  visitor: { UserID: 'CARD', Password: 'card@123' }, // gitleaks:allow
  // The page's "Forwarding AWB No.", the forwarding carrier's number for the parcel.
  forwarding: { number: 'VendorAWBNo1', link: 'VendorLinkURL', name: 'VendorName' },
  // No LTL Couriers scan wording is recorded yet.
  stage: xpresionWordingStage,
};
