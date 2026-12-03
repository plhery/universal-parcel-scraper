import type { XpresionTenant } from '../airwings-india/xpresion.js';
import { xpresionWordingStage } from '../airwings-india/xpresionWording.js';

/** Merchants Courier's Xpresion service, which the tracking page on www.merchantscourier.in asks. */
export const MERCHANTS_COURIER: XpresionTenant = {
  carrier: 'merchants-courier', name: 'Merchants Courier', endpoint: 'https://cloud.merchantscourier.in/api/v1/Tracking/Tracking',
  origin: 'http://www.merchantscourier.in', page: (number) => `http://www.merchantscourier.in/tracking.html?awbno=${encodeURIComponent(number)}`,
  // The login the tracking page sends for every visitor, written in the page itself.
  visitor: { UserID: 'test1', Password: 'test@123' }, // gitleaks:allow
  // The page's forwarding number, the forwarding carrier's number for the parcel.
  forwarding: { number: 'VendorAWBNo1', link: 'VendorLinkURL', name: 'VendorName' },
  // No Merchants Courier scan wording is recorded yet.
  stage: xpresionWordingStage,
};
