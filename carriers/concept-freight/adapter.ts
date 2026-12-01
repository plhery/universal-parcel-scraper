import { wbprotrkAdapter, type WbprotrkTenant } from '../numark-transportation/wbprotrk.js';

/** Concept Freight's PRO trace on its own host. No row of it has been seen, so no wording has a stage. */
export const tenant: WbprotrkTenant = {
  provider: 'concept-freight', name: 'Concept Freight', tracker: 'https://www.conceptfreight.com/cgi-bin/wbprotrk', stage: () => undefined,
};

export const adapter = wbprotrkAdapter(tenant);
