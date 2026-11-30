import { normalizeTrackingNumber } from '../../core/detection/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { languageStageStatus } from '../../core/status/index.js';
import { normalizeKingtransNumber, parseKingtransRecord, type KingtransTenant } from '../yinghui/kingtrans.js';
import { statusMap, tianzhengStage, tianzhengStatusStage } from './status.js';

export const PROVIDER = 'Tianzheng International Freight';
export const CARRIER = 'tianzheng';
export const TIANZHENG_ORIGIN = 'https://zstz.kingtrans.cn';

const ONWARD = /^[A-Z0-9]{6,40}$/;
// DPD UK's fourteen-digit parcel number.
const DPD_UK_PARCEL = /^\d{14}$/;
const DPD_UK_HOSTS = new Set(['dpd.co.uk', 'www.dpd.co.uk', 'track.dpd.co.uk']);

/** The host of the record's `trackurl`, the delivering network's tracking page, or none. */
function trackHost(value: string): string | undefined {
  try {
    const url = new URL(value);
    return /^https?:$/.test(url.protocol) ? url.hostname.toLowerCase() : undefined;
  } catch {
    return undefined;
  }
}

/**
 * What the record says beyond its rows. The partner's number (`transbillid`) is the delivering
 * network's, which the result names DPD UK when the record's `trackurl` is DPD UK's tracking page
 * and the number is a DPD UK parcel number. The record's `trackstatus` is the carrier's word on the
 * parcel: the line's staff type the rows, and a signed-for record may stop at a customs row.
 */
function readTrack(result: CarrierResult, attribute: (name: string) => string): CarrierResult {
  const onward = normalizeTrackingNumber(attribute('transbillid'));
  const handed = ONWARD.test(onward) && !['billid', 'newbillid'].some((name) => normalizeTrackingNumber(attribute(name)) === onward);
  const host = trackHost(attribute('trackurl'));
  const dpdUk = handed && DPD_UK_PARCEL.test(onward) && host !== undefined && DPD_UK_HOSTS.has(host);
  const stage = tianzhengStatusStage(attribute('trackstatus'));
  return {
    ...result,
    ...(stage ? { status: languageStageStatus(stage), current_stage: stage, current_stage_source: 'carrier_map' } : {}),
    ...(dpdUk ? { delivery_carrier: 'dpd-uk' } : {}),
    ...(handed ? { delivery_tracking_number: onward } : {}),
  };
}

export const TIANZHENG: KingtransTenant = {
  carrier: CARRIER, provider: PROVIDER, origin: TIANZHENG_ORIGIN, stage: tianzhengStage, statusMap, track: readTrack,
};

export const normalizeTianzhengNumber = (raw: string): string => normalizeKingtransNumber(raw, PROVIDER);
/** Tianzheng's record for one waybill from its Kingtrans tracker. */
export const parseTianzheng = (xml: string, number: string): CarrierResult => parseKingtransRecord(xml, number, TIANZHENG);
