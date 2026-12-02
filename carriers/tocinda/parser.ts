import type { CarrierResult } from '../../core/result/index.js';
import { normalizeRetomsNumber, parseRetoms, RETOMS_MAX_BYTES, type RetomsTenant } from '../kuayuan-express/retoms.js';
import { retomsStage, retomsStatusMap } from '../kuayuan-express/retoms-status.js';

export const PROVIDER = 'Tocinda';
export const TOCINDA_MAX_BYTES = RETOMS_MAX_BYTES;
/** The endpoint Tocinda's track query page posts to, on the bare address its site links, over plain HTTP. */
export const TOCINDA_API = 'http://120.78.152.35/api/re-toms/v1';

/**
 * Tocinda's tenant of the re-toms order system. Its page signs each request with
 * the key its script gives every visitor, leaving the login key out. Its scans
 * are staged by the platform's codes, else by their wording. The shipment may
 * name the number asked as Tocinda's or the line's, and the line's number is kept
 * only for a carrier that claims it. The recipient's name and town are not kept.
 */
export const TOCINDA: RetomsTenant = {
  carrier: 'tocinda', provider: PROVIDER, api: TOCINDA_API, page: 'http://120.78.152.35/#/baseData/TrackQuery',
  // No public number shows Tocinda's layout, so the adapter takes any 6 to 30 letters and digits with a digit.
  number: /^(?=[A-Z]*\d)[A-Z0-9]{6,30}$/, numberFormat: '6 to 30 letters and digits, with a digit',
  // The key the page's script signs every request with; every visitor gets the same one.
  auth: { signingKey: 'ECTOMS', withoutLoginKey: true }, // gitleaks:allow
  // The answer for a number the tracker has nothing for, in English and in Chinese.
  notFound: /^(?:Trajectory Information does not exist|轨迹信息不存在)$/i,
  stage: retomsStage, statusMap: retomsStatusMap, place: { maxLength: 160, officeTown: true },
  identity: ['shipper_hawbcode', 'server_hawbcode'],
};

/** A Tocinda number in upper case, as the tracker reads it. */
export const normalizeTocindaNumber = (raw: string): string => normalizeRetomsNumber(raw, TOCINDA);

/** The reply of the track query page's `getTrackInfoOutside` call for one Tocinda number. */
export const parseTocinda = (payload: unknown, raw: string): CarrierResult => parseRetoms(payload, raw, TOCINDA);
