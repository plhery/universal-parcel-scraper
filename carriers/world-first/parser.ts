import type { XpresionTenant } from '../airwings-india/xpresion.js';
import { xpresionWordingStage } from '../airwings-india/xpresionWording.js';

/** World First's Xpresion service, which the tracking page on worldfirst.in asks. */
export const WORLD_FIRST: XpresionTenant = {
  carrier: 'world-first', name: 'World First', endpoint: 'https://xpresion.worldfirst.in/api/v1/Tracking/Tracking',
  origin: 'https://worldfirst.in', page: (number) => `https://worldfirst.in/tracking.html?awbno=${encodeURIComponent(number)}`,
  // The login the tracking page sends for every visitor, written in the page itself.
  visitor: { UserID: 'band4', Password: 'band4xpr' }, // gitleaks:allow
  // The page's "Forwarding AWB No.", the forwarding carrier's number for the parcel.
  forwarding: { number: 'VendorAWBNo2', link: 'VendorLinkURL', name: 'VendorName2' },
  // No World First scan wording is recorded yet.
  stage: xpresionWordingStage,
};
