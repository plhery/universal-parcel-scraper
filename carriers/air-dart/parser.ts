import type { XpresionTenant } from '../airwings-india/xpresion.js';
import { xpresionWordingStage } from '../airwings-india/xpresionWording.js';

/** Air Dart's Xpresion service, which the tracking page on airdartlogistics.com asks. */
export const AIR_DART: XpresionTenant = {
  carrier: 'air-dart', name: 'Air Dart', endpoint: 'https://xpresion.airdartlogistics.com/api/v1/Tracking/Tracking',
  origin: 'https://airdartlogistics.com', page: () => 'https://airdartlogistics.com/tracking/index.html',
  // The login the tracking page sends for every visitor, written in the page itself.
  visitor: { UserID: 'CARD', Password: 'card@123' }, // gitleaks:allow
  // The page's "Forwarding AWB No.", the forwarding carrier's number for the parcel.
  forwarding: { number: 'VendorAWBNo1', link: 'VendorLinkURL', name: 'VendorName' },
  // No Air Dart scan wording is recorded yet.
  stage: xpresionWordingStage,
};
