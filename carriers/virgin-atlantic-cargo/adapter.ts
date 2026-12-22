import { createOfferAndOrderAdapter } from '../swiss-worldcargo/adapter.js';
import type { OfferAndOrderPortal } from '../swiss-worldcargo/parser.js';
import { virginAtlanticCargoStage, virginAtlanticCargoWording } from './status.js';

/** Virgin Atlantic Cargo's myVS, its copy of the Offer and Order portal SWISS WorldCargo runs. */
export const virginPortal: OfferAndOrderPortal = {
  provider: 'virgin-atlantic-cargo', name: 'Virgin Atlantic Cargo', prefix: '932', tenant: 'VS', site: 'https://myvs.virginatlanticcargo.com',
  stage: virginAtlanticCargoStage, wording: virginAtlanticCargoWording,
};

export const adapter = createOfferAndOrderAdapter(virginPortal);
