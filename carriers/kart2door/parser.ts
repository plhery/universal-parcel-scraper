import type { CarrierResult } from '../../core/result/index.js';
import { ecomTrackingOwnNumber, parseEcomTracking, type EcomTrackingTenant } from '../deliverdirect/ecomtracking.js';

/** Kart2Door's portal, whose Tracking menu opens its EcomTracking page. */
export const KART2DOOR: EcomTrackingTenant = { carrier: 'kart2door', name: 'Kart2Door', host: 'www.kart2door.com', path: '/EcomTracking' };

export const normalizeKart2DoorNumber = (raw: string): string => ecomTrackingOwnNumber(KART2DOOR, raw);
export const parseKart2Door = (html: string, raw: string): CarrierResult => parseEcomTracking(KART2DOOR, html, raw);
