import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * The last mile's receipt of the parcel's data, and no wording of Super Parcel Track's own: its rows are English and
 * staged by the shared wording rules, and a row they do not read has no stage. DPD's data record of the sender's goods issue, which the line relays among its first
 * scans while the parcel is still in China, as YunExpress's and SXW Express's lines do, is a notice.
 */
export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => (wording === 'parcel data received' ? 'registered' : undefined),
  gaps: [{ wording: 'sender goods issue', note: "DPD's data record of the sender's goods issue, placed at its depot while the parcel is still in China: no scan, so the parcel keeps the stage of the scan before it." }],
};
