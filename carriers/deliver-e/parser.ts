import type { CarrierResult } from '../../core/result/index.js';
import { ecomTrackingOwnNumber, parseEcomTracking, type EcomTrackingTenant } from '../deliverdirect/ecomtracking.js';

/** deliver-e's portal, whose Track package menu opens its EcomTracking page, at the lowercase path it redirects to. */
export const DELIVER_E: EcomTrackingTenant = { carrier: 'deliver-e', name: 'deliver-e', host: 'www.deliver-e.com', path: '/ecomtracking' };

export const normalizeDeliverENumber = (raw: string): string => ecomTrackingOwnNumber(DELIVER_E, raw);
export const parseDeliverE = (html: string, raw: string): CarrierResult => parseEcomTracking(DELIVER_E, html, raw);
