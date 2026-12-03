import type { CarrierResult } from '../../core/result/index.js';
import { ecomTrackingOwnNumber, parseEcomTracking, type EcomTrackingTenant } from './ecomtracking.js';

/** DeliverDirect's portal, whose Tracking menu and search form open its EcomTracking page. */
export const DELIVERDIRECT: EcomTrackingTenant = { carrier: 'deliverdirect', name: 'DeliverDirect', host: 'www.deliverdirect.com', path: '/EcomTracking' };

export const normalizeDeliverDirectNumber = (raw: string): string => ecomTrackingOwnNumber(DELIVERDIRECT, raw);
export const parseDeliverDirect = (html: string, raw: string): CarrierResult => parseEcomTracking(DELIVERDIRECT, html, raw);
