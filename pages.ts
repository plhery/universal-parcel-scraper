import { CARRIER_PAGES } from './generated/carrierPages.js';
import type { CarrierId } from './generated/catalog.js';
import type { CarrierPages } from './core/catalog/types.js';

export type { CarrierPages };

/**
 * The carrier's search and help pages, each when it has one. They live in their own module, so a browser bundle loads
 * them only where a screen links to them; pass a page to `localizedCarrierUrl` as before.
 */
export function carrierPages(id: CarrierId): CarrierPages {
  return Object.hasOwn(CARRIER_PAGES, id) ? { ...CARRIER_PAGES[id] } : {};
}
