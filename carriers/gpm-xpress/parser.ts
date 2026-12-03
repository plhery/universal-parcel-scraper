import type { XpresionTenant } from '../airwings-india/xpresion.js';
import { xpresionWordingStage } from '../airwings-india/xpresionWording.js';

/** GPM Xpress Logistics's Xpresion service, which the tracking page on track.gpmxps.com asks. */
export const GPM_XPRESS: XpresionTenant = {
  carrier: 'gpm-xpress', name: 'GPM Xpress Logistics', endpoint: 'https://xpresion.gpmxps.com/api/v1/Tracking/Tracking',
  origin: 'https://track.gpmxps.com', page: (number) => `https://track.gpmxps.com/?tracking_id=${encodeURIComponent(number)}`,
  // The login the tracking page sends for every visitor, written in the page itself.
  visitor: { UserID: 'CARD', Password: 'card@123' }, // gitleaks:allow
  // The page's "Forwarding AWB No.", the forwarding carrier's number for the parcel.
  forwarding: { number: 'VendorAWBNo1', link: 'VendorLinkURL', name: 'VendorName' },
  // No GPM Xpress Logistics scan wording is recorded yet.
  stage: xpresionWordingStage,
};
