import type { CarrierResult } from '../../core/result/index.js';
import { normalizeRetomsNumber, parseRetoms, RETOMS_MAX_BYTES, type RetomsTenant } from '../kuayuan-express/retoms.js';
import { retomsStage, retomsStatusMap } from '../kuayuan-express/retoms-status.js';

export const PROVIDER = 'Huanyi International';
export const HUANYI_MAX_BYTES = RETOMS_MAX_BYTES;
/** The endpoint Huanyi's track query page posts to, on the bare address its site links, over plain HTTP. */
export const HUANYI_API = 'http://39.108.229.155/api/re-toms/v1';

/**
 * Huanyi's tenant of the re-toms order system. Its page signs each request with
 * the key its script gives every visitor, leaving the login key out. Its scans
 * are staged by the platform's codes, else by their wording. The shipment may
 * name the number asked as Huanyi's or the line's, and the line's number is kept
 * only for a carrier that claims it. The recipient's name and town are not kept.
 */
export const HUANYI: RetomsTenant = {
  carrier: 'huanyi-international', provider: PROVIDER, api: HUANYI_API, page: 'http://39.108.229.155/#/baseData/TrackQuery',
  // No public number shows Huanyi's layout, so the adapter takes any 6 to 30 letters and digits with a digit.
  number: /^(?=[A-Z]*\d)[A-Z0-9]{6,30}$/, numberFormat: '6 to 30 letters and digits, with a digit',
  // The key the page's script signs every request with; every visitor gets the same one.
  auth: { signingKey: 'ECTOMS', withoutLoginKey: true }, // gitleaks:allow
  // The answer for a number the tracker has nothing for, in English and in Chinese.
  notFound: /^(?:Trajectory Information does not exist|轨迹信息不存在)$/i,
  stage: retomsStage, statusMap: retomsStatusMap, place: { maxLength: 160, officeTown: true },
  identity: ['shipper_hawbcode', 'server_hawbcode'],
};

/** A Huanyi number in upper case, as the tracker reads it. */
export const normalizeHuanyiNumber = (raw: string): string => normalizeRetomsNumber(raw, HUANYI);

/** The reply of the track query page's `getTrackInfoOutside` call for one Huanyi number. */
export const parseHuanyi = (payload: unknown, raw: string): CarrierResult => parseRetoms(payload, raw, HUANYI);
