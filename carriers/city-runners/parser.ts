import type { XpresionTenant } from '../airwings-india/xpresion.js';
import { xpresionWordingStage } from '../airwings-india/xpresionWording.js';

/** International City Runners's Xpresion service, which the tracking page on cityrunners.net asks. */
export const CITY_RUNNERS: XpresionTenant = {
  carrier: 'city-runners', name: 'International City Runners', endpoint: 'https://cloud.cityrunners.net/api/v1/Tracking/Tracking',
  origin: 'https://cityrunners.net', page: () => 'https://cityrunners.net/tracking.html',
  // The login the tracking page sends for every visitor, written in the page itself.
  visitor: { UserID: 'test1', Password: 'test@123' }, // gitleaks:allow
  // The page's "Forwarding AWB No.", the forwarding carrier's number for the parcel.
  forwarding: { number: 'VendorAWBNo1', link: 'VendorLinkURL', name: 'VendorName' },
  // No International City Runners scan wording is recorded yet.
  stage: xpresionWordingStage,
};
