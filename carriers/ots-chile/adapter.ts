import { beartrackAdapter, type BeartrackTenant } from './beartrack.js';

/** OTS Chile's tracking page, which embeds Beartrack's widget: the widget knows OTS Chile by it. */
export const TENANT: BeartrackTenant = { carrier: 'ots-chile', provider: 'OTS Chile', site: 'https://www.otschile.cl/tracking' };

export const adapter = beartrackAdapter(TENANT);
