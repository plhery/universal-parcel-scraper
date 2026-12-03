import { InvalidInputError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { parseIplus, type IplusTenant } from './iplus.js';
import { statusMap } from './status.js';

export const PROVIDER = 'Domex Expreso';
export const TRACKING_URL = 'https://domex-online.iplus.com.do/lg-es/ut/Estatus.aspx';

/** A Domex guide as its tracker prints it: WX and twelve digits. */
export function domexGuide(raw: string): string {
  const guide = raw.trim().toUpperCase();
  if (!/^WX\d{12}$/.test(guide)) throw new InvalidInputError(PROVIDER, 'Domex Expreso tracking needs its WX guide number');
  return guide;
}

export const TENANT: IplusTenant = { id: 'domex-do', provider: PROVIDER, url: TRACKING_URL, statusMap, guide: domexGuide };

export function parseDomex(html: string, guide: string): CarrierResult {
  return parseIplus(TENANT, html, guide);
}
