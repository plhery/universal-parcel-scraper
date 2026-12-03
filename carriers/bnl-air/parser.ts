import type { XpresionTenant } from '../airwings-india/xpresion.js';
import { xpresionWordingStage } from '../airwings-india/xpresionWording.js';

/** BNL Air Service's Xpresion service, which the tracking page on www.bnlair.in asks. */
export const BNL_AIR: XpresionTenant = {
  carrier: 'bnl-air', name: 'BNL Air Service', endpoint: 'http://cloud.bnlair.in/api/v1/Tracking/Tracking',
  origin: 'http://www.bnlair.in', page: (number) => `http://www.bnlair.in/tracking.html?awbno=${encodeURIComponent(number)}`,
  // The login the tracking page sends for every visitor, written in the page itself.
  visitor: { UserID: 'test1', Password: '1ZdCQ1KUfEcQ9QQsPd/7vw==' }, // gitleaks:allow
  // The page's "Forwarding AWB No.", the forwarding carrier's number for the parcel.
  forwarding: { number: 'VendorAWBNo1', link: 'VendorLinkURL', name: 'VendorName' },
  // No BNL Air Service scan wording is recorded yet.
  stage: xpresionWordingStage,
};
