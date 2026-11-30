import type { AdapterFactory } from '../../core/adapter/index.js';
import { classifyWording } from '../../core/status/index.js';
import { itdidaAdapter, itdidaNumber, type ItdidaTenant } from '../whwdt/itdida.js';

/**
 * Feijiang International's ITDIDA tenant, read as the platform's reply. It publishes no number layout, so the lookup's
 * own range of letters and digits is asked. No Feijiang International wording has been seen, so the map is empty and
 * a row takes the shared wording rules; a row they do not read has no stage.
 */
export const TENANT: ItdidaTenant = {
  carrier: 'feijiang', provider: 'Feijiang International', host: 'feijiang.itdida.com', normalize: (raw) => itdidaNumber(raw, 'Feijiang International'),
  stage: (wording) => {
    const worded = classifyWording(wording, 'in_transit');
    return worded.source === 'none' ? null : worded;
  },
  statusMap: { stage: () => undefined, gaps: [] },
};

export const adapter: AdapterFactory = itdidaAdapter(TENANT);
