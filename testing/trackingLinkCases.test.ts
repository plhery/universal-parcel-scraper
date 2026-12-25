import { describe, expect, it } from 'vitest';
import { CARRIER_CATALOG } from '../generated/catalog.js';
import { parcelTrackingLinks } from '../core/catalog/parcel.js';
import { CARRIERS, localizedCarrierUrl } from '../core/catalog/index.js';
import { parseTrackingInput } from '../core/detection/index.js';
import type { CarrierId } from '../generated/catalog.js';
import { trackingLinkCases, uncheckedTrackingLinks } from './trackingLinkCases.js';

function linkHost(carrier: CarrierId, number: string, provider?: string): string | undefined {
  const [link] = parcelTrackingLinks({ carrier, trackingNumber: number, trackingProvider: provider }, 'en');
  return link && new URL(link.url).hostname;
}

// People track these carriers on the carrier's own page: they have a dedicated
// adapter or no automatic tracking. Universal carriers are tracked through
// shared providers, whose links the provider cases cover.
const carrierOwned = Object.entries(CARRIER_CATALOG)
  .filter(([, carrier]) => carrier.tracking.mode !== 'automatic' || carrier.tracking.adapter !== 'universal')
  .map(([id]) => id as CarrierId);
const checkedHosts = new Set(trackingLinkCases.map((item) => linkHost(item.carrier, item.number, item.provider)));

describe('rendered tracking link coverage', () => {
  it('opens every carrier-owned tracking page daily or records why it cannot', () => {
    const unchecked = carrierOwned.filter((carrier) => {
      // A link that is the carrier's search page is opened by the weekly check of those pages.
      if (CARRIERS[carrier].trackingUrl?.('ZZ0000000000') === CARRIERS[carrier].trackingSearchUrl) return false;
      const host = linkHost(carrier, 'ZZ0000000000');
      return host !== undefined && !checkedHosts.has(host) && !uncheckedTrackingLinks[carrier];
    });
    expect(unchecked, 'Add a case to trackingLinkCases or a reason to uncheckedTrackingLinks').toEqual([]);
  });

  it('keeps exclusions only for carrier-owned links no case opens', () => {
    for (const carrier of Object.keys(uncheckedTrackingLinks) as CarrierId[]) {
      expect(carrierOwned).toContain(carrier);
      expect(checkedHosts.has(linkHost(carrier, 'ZZ0000000000'))).toBe(false);
    }
  });

  it('forwards each synthetic number unless the case says the link carries none', () => {
    for (const item of trackingLinkCases) {
      const [link] = parcelTrackingLinks({
        carrier: item.carrier, trackingNumber: item.number, trackingProvider: item.provider,
      }, 'en');
      expect(link, item.carrier).toBeDefined();
      if (item.forwarding !== 'none') expect(decodeURIComponent(link!.url), item.carrier).toContain(item.number);
    }
  });

  it('reads the parcel back from the carrier\'s page in every language', () => {
    for (const { carrier, number } of trackingLinkCases) {
      if (!('pageLanguages' in CARRIER_CATALOG[carrier])) continue;
      const [link] = parcelTrackingLinks({ carrier, trackingNumber: number });
      const { carrier: read, trackingNumber } = parseTrackingInput(link!.url);
      for (const locale of ['en', 'de', 'fr', 'it', 'es', 'pt', 'pl']) {
        const url = localizedCarrierUrl(carrier, link!.url, locale);
        expect(parseTrackingInput(url), url).toMatchObject({ carrier: read, trackingNumber });
      }
    }
  });
});
