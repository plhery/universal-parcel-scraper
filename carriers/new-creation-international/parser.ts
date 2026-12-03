import type { XpresionTenant } from '../airwings-india/xpresion.js';
import { xpresionWordingStage } from '../airwings-india/xpresionWording.js';

/** New Creation International's Xpresion service, which the tracking page on ncintl.co.in asks. */
export const NEW_CREATION_INTERNATIONAL: XpresionTenant = {
  carrier: 'new-creation-international', name: 'New Creation International', endpoint: 'https://xpresion.ncintl.co.in/api/v1/Tracking/Tracking',
  origin: 'https://ncintl.co.in', page: (number) => `https://ncintl.co.in/tracking.aspx?awbno=${encodeURIComponent(number)}`,
  // The login the tracking page sends for every visitor, written in the page itself.
  visitor: { UserID: 'test1', Password: 'test@123' }, // gitleaks:allow
  // The page's "Forwarding AWB No.", the forwarding carrier's number for the parcel.
  forwarding: { number: 'VendorAWBNo1', link: 'VendorLinkURL', name: 'VendorName' },
  // No New Creation International scan wording is recorded yet.
  stage: xpresionWordingStage,
};
