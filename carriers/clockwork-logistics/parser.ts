import type { XpresionTenant } from '../airwings-india/xpresion.js';
import { xpresionWordingStage } from '../airwings-india/xpresionWording.js';

/** Clockwork Logistics's Xpresion service, which the tracking page on clockworklogistics.net asks. */
export const CLOCKWORK_LOGISTICS: XpresionTenant = {
  carrier: 'clockwork-logistics', name: 'Clockwork Logistics', endpoint: 'https://cloud.clockworklogistics.net/api/v1/Tracking/Tracking',
  origin: 'https://clockworklogistics.net', page: (number) => `https://clockworklogistics.net/tracking.html?awbno=${encodeURIComponent(number)}`,
  // The login the tracking page sends for every visitor, written in the page itself.
  visitor: { UserID: 'CARD', Password: 'zn+lfiytw+c=' }, // gitleaks:allow
  // The page's "Forwarding AWB No.", the forwarding carrier's number for the parcel.
  forwarding: { number: 'VendorAWBNo1', link: 'VendorLinkURL', name: 'VendorName' },
  // No Clockwork Logistics scan wording is recorded yet.
  stage: xpresionWordingStage,
};
