import type { XpresionTenant } from '../airwings-india/xpresion.js';
import { xpresionWordingStage } from '../airwings-india/xpresionWording.js';

/** Uniti Courier & Cargo's Xpresion service, which the tracking page on uniticourier.com asks. */
export const UNITI_COURIER: XpresionTenant = {
  carrier: 'uniti-courier', name: 'Uniti Courier & Cargo', endpoint: 'https://xpresion.uniticourier.com/api/v1/Tracking/Tracking',
  origin: 'https://uniticourier.com', page: (number) => `https://uniticourier.com/tracking.html?txtawbno=${encodeURIComponent(number)}`,
  // The login the tracking page sends for every visitor, written in the page itself.
  visitor: { UserID: 'CARD', Password: '123456' }, // gitleaks:allow
  // The page's "Forwarding AWB No.", the forwarding carrier's number for the parcel.
  forwarding: { number: 'VendorAWBNo1', link: 'VendorLinkURL', name: 'VendorName' },
  // No Uniti Courier & Cargo scan wording is recorded yet.
  stage: xpresionWordingStage,
};
