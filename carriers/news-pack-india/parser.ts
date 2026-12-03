import type { XpresionTenant } from '../airwings-india/xpresion.js';
import { xpresionWordingStage } from '../airwings-india/xpresionWording.js';

/** News Pack India's Xpresion service, which the tracking page on newspackindia.com asks. */
export const NEWS_PACK_INDIA: XpresionTenant = {
  carrier: 'news-pack-india', name: 'News Pack India', endpoint: 'https://xpresion.newspackindia.com/api/v1/Tracking/Tracking',
  origin: 'https://newspackindia.com', page: () => 'https://newspackindia.com/track-now/',
  // The login the tracking page sends for every visitor, written in the page itself.
  visitor: { UserID: 'TEST1', Password: '496611B81A' }, // gitleaks:allow
  // The page's "Forwarding No.", the forwarding carrier's number for the parcel.
  forwarding: { number: 'VendorAWBNo1', link: 'VendorLinkURL', name: 'VendorName' },
  // No News Pack India scan wording is recorded yet.
  stage: xpresionWordingStage,
};
