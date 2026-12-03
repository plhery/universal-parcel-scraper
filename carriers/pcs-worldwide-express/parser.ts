import type { XpresionTenant } from '../airwings-india/xpresion.js';
import { xpresionWordingStage } from '../airwings-india/xpresionWording.js';

/** PCS Worldwide Express's Xpresion service, which the tracking page on www.pcsexp.in asks. */
export const PCS_WORLDWIDE_EXPRESS: XpresionTenant = {
  carrier: 'pcs-worldwide-express', name: 'PCS Worldwide Express', endpoint: 'https://xpresion.pcsexp.in/api/v1/Tracking/Tracking',
  origin: 'http://www.pcsexp.in', page: (number) => `http://www.pcsexp.in/tracking.html?awbno=${encodeURIComponent(number)}`,
  // The login the tracking page sends for every visitor, written in the page itself.
  visitor: { UserID: 'CARD', Password: 'zn+lfiytw+c=' }, // gitleaks:allow
  // The page's "Forwarding AWB No.", the forwarding carrier's number for the parcel.
  forwarding: { number: 'VendorAWBNo1', link: 'VendorLinkURL', name: 'VendorName' },
  // No PCS Worldwide Express scan wording is recorded yet.
  stage: xpresionWordingStage,
};
