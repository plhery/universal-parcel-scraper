import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * Wordings the trace page's script gives an icon, in the order it tests them: a row's status containing one takes
 * its stage. A row that negates its wording, such as a failed delivery, goes to the shared wording rules instead.
 */
const WORDINGS: readonly (readonly [string, Stage])[] = [
  ['BERHASIL TERKIRIM', 'delivered'],
  ['DIBAWA KURIR', 'out_for_delivery'],
  ['TIBA', 'in_transit'],
  ['BERANGKAT', 'in_transit'],
  ['PICKUP', 'accepted'],
  ['DATA KIRIMAN TELAH DITERIMA', 'registered'],
];
const CODES: ReadonlyMap<string, Stage> = new Map(WORDINGS);
const NEGATED = /\b(?:GAGAL|TIDAK|BELUM|BATAL)\b/;

/** The wording of the page's list a status contains, unless it negates it. */
export function firstLogisticsCode(status: string): string | undefined {
  const upper = status.toUpperCase();
  if (NEGATED.test(upper)) return undefined;
  return WORDINGS.find(([wording]) => upper.includes(wording))?.[0];
}

export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? CODES.get(code) : undefined),
  gaps: [],
};
