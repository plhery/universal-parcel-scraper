import type { XpresionTenant } from '../airwings-india/xpresion.js';
import { xpresionWordingStage } from '../airwings-india/xpresionWording.js';

/** Shipzii's Xpresion service, which the tracking page on shipezii.com asks. */
export const SHIPZII: XpresionTenant = {
  carrier: 'shipzii', name: 'Shipzii', endpoint: 'https://xpresion.shipezii.com/api/v1/Tracking/Tracking',
  origin: 'https://shipezii.com', page: () => 'https://shipezii.com/tracking.html',
  // The login the tracking page sends for every visitor, written in the page itself.
  visitor: { UserID: 'test1', Password: 'test@123' }, // gitleaks:allow
  // The page's "Forwarding AWB No.", the forwarding carrier's number for the parcel.
  forwarding: { number: 'VendorAWBNo2', link: 'VendorLinkURL', name: 'VendorName2' },
  // No Shipzii scan wording is recorded yet.
  stage: xpresionWordingStage,
};
