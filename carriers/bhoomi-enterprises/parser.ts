import type { XpresionTenant } from '../airwings-india/xpresion.js';
import { xpresionWordingStage } from '../airwings-india/xpresionWording.js';

/** Bhoomi Enterprises's Xpresion service, which the tracking page on bhoomi-enterprises.in asks. */
export const BHOOMI_ENTERPRISES: XpresionTenant = {
  carrier: 'bhoomi-enterprises', name: 'Bhoomi Enterprises', endpoint: 'https://xpresion.bhoomi-enterprises.in/api/v1/Tracking/Tracking',
  origin: 'https://bhoomi-enterprises.in', page: (number) => `https://bhoomi-enterprises.in/Tracking.html?awbno=${encodeURIComponent(number)}`,
  // The login the tracking page sends for every visitor, written in the page itself.
  visitor: { UserID: 'Test1', Password: 'zn+lfiytw+c=' }, // gitleaks:allow
  // The page's "Forwarding AWB No.", the forwarding carrier's number for the parcel.
  forwarding: { number: 'VendorAWBNo1', link: 'VendorLinkURL', name: 'VendorName' },
  // No Bhoomi Enterprises scan wording is recorded yet.
  stage: xpresionWordingStage,
};
