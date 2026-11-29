import type { CarrierResult } from '../../core/result/index.js';
import { normalizeLanqiaoPageNumber, parseLanqiaoPage, type LanqiaoPageTenant } from './lanqiaoPage.js';
import { lxsStage, statusMap } from './status.js';

export const PROVIDER = 'Longxinshun Logistics';
export const CARRIER = 'xmlxswl';

/** Longxinshun on Lanqiao's tracking platform, under the company id its site links with. */
export const LONGXINSHUN: LanqiaoPageTenant = { carrier: CARRIER, provider: PROVIDER, companyId: '73320', stage: lxsStage, statusMap };

/** A Longxinshun waybill number, without spaces or hyphens. */
export const normalizeLxsNumber = (raw: string): string => normalizeLanqiaoPageNumber(raw, PROVIDER);

/** Reads the platform's reply for one number under the firm's company id, through the shared reader in `lanqiaoPage.ts`. */
export const parseLxs = (body: string, raw: string, readAt = Date.now()): CarrierResult => parseLanqiaoPage(body, raw, LONGXINSHUN, readAt);
