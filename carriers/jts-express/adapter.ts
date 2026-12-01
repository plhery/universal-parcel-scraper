import type { CarrierResult } from '../../core/result/index.js';
import { parseWbprotrk, wbprotrkAdapter, type WbprotrkTenant } from '../numark-transportation/wbprotrk.js';
import { jtsStage } from './status.js';

export const PROVIDER = 'jts-express';

/** The classic PRO trace JTS Express's site links. It answers plain HTTP only. */
export const JTS_TRACKER = 'http://tgif.jtsexpress.com/cgi-bin/wbprotrk';

export const JTS_TENANT: WbprotrkTenant = {
  provider: PROVIDER, name: 'JTS Express', tracker: JTS_TRACKER, stage: jtsStage,
};

/** Reads the trace's page for one PRO number. */
export const parseJts = (html: string, pro: string): CarrierResult => parseWbprotrk(html, pro, JTS_TENANT);

export const adapter = wbprotrkAdapter(JTS_TENANT);
