import type { XpresionTenant } from '../airwings-india/xpresion.js';
import { xpresionWordingStage } from '../airwings-india/xpresionWording.js';

/** Sky Blue Express's Xpresion service, which the tracking page on skyblueex.com asks. */
export const SKY_BLUE_EXPRESS: XpresionTenant = {
  carrier: 'sky-blue-express', name: 'Sky Blue Express', endpoint: 'https://xpresion.gpmxps.com/api/v1/Tracking/Tracking',
  origin: 'https://skyblueex.com', page: (number) => `https://skyblueex.com/tracking.html?txtawbno=${encodeURIComponent(number)}`,
  // The login the tracking page sends for every visitor, written in the page itself.
  visitor: { UserID: 'CARD', Password: 'card@123' }, // gitleaks:allow
  // The page also asks for every field.
  request: { Type: 'A', RequiredUrl: 'yes', ShowAllFields: 'yes' },
  // The page's "Forwarding AWB No.", the forwarding carrier's number for the parcel.
  forwarding: { number: 'VendorAWBNo1', link: 'VendorLinkURL', name: 'VendorName' },
  // No Sky Blue Express scan wording is recorded yet.
  stage: xpresionWordingStage,
};
