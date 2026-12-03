import type { XpresionTenant } from '../airwings-india/xpresion.js';
import { xpresionWordingStage } from '../airwings-india/xpresionWording.js';

/** DelFast Online's Xpresion service, which the tracking page on delfast.online asks. */
export const DELFAST: XpresionTenant = {
  carrier: 'delfast', name: 'DelFast Online', endpoint: 'https://xpresion.skystockservices.in/api/v1/Tracking/Tracking',
  origin: 'https://delfast.online', page: (number) => `https://delfast.online/tracking.html?tracking_id=${encodeURIComponent(number)}`,
  // The login the tracking page sends for every visitor, written in the page itself.
  visitor: { UserID: 'CARD', Password: 'card@123' }, // gitleaks:allow
  // The page's "Forwarding AWB No.", the forwarding carrier's number for the parcel.
  forwarding: { number: 'VendorAWBNo1', link: 'VendorLinkURL', name: 'VendorName' },
  // No DelFast Online scan wording is recorded yet.
  stage: xpresionWordingStage,
};
