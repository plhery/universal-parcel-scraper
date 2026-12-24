import { describe, expect, it, vi } from 'vitest';
import { parseTrackingInput } from '../detection/index.js';
import { carriedLink, resolveShopTrackingLink, shopTrackingLink, shopTrackingLinks } from './index.js';

const CODE = '0123456789abcdef'.repeat(3);
const PAGE = `https://track.bpost.cloud/btr/web/#/search?itemCode2=${CODE}`;
const mailed = (extra = '') => `https://track.bpost.cloud/btr/web/#/search?lang=fr&itemCode2=${CODE}&postalCode=1000${extra}&utm_medium=email`;
const clicked = (address: string) => `https://communication.bpost.be/CL0/${encodeURIComponent(address).replace('%3A', ':')}/1/0102018c-0a1b-000000/0a1b2c=345`;
const answer = (body: unknown, status = 200) => vi.fn<typeof fetch>(async () => new Response(JSON.stringify(body), { status }));
// Synthetic: 24 digits in the layout of bpost's parcel barcodes.
const NUMBER = '323200000000000000000001';

describe("bpost's mailed links", () => {
  it('are recognized on their own and under the click link that carries them, once each and without the postcode', () => {
    for (const link of [mailed(), mailed('&prefRedirect=pickupPoint'), clicked(mailed())]) {
      expect(shopTrackingLink(link), link).toEqual({ platform: 'redirect', url: PAGE });
      expect(parseTrackingInput(link), link).toMatchObject({ trackingNumber: '', source: 'none' });
    }
    expect(carriedLink(clicked(mailed()))).toBe(mailed());
    expect(shopTrackingLinks(`${clicked(mailed())}\n${clicked(mailed('&prefRedirect=safeplace'))}`)).toHaveLength(1);
    for (const link of [`https://track.bpost.cloud/btr/web/#/search?itemCode=${NUMBER}`, `https://track.bpost.cloud/btr/web/#/home?itemCode2=${CODE}`,
      `https://track.bpost.cloud/btr/web/#/search?itemCode2=${CODE}0`, `https://track.bpost.cloud.example/btr/web/#/search?itemCode2=${CODE}`]) {
      expect(shopTrackingLink(link), link).toBeUndefined();
    }
  });

  it("name the parcel by the barcode bpost's tracker answers with", async () => {
    const fetcher = answer({ items: [{ itemCode: NUMBER, receiver: { name: 'Synthetic' } }] });
    await expect(resolveShopTrackingLink(clicked(mailed()), { fetcher })).resolves
      .toEqual({ platform: 'redirect', status: 'resolved', parcels: [{ trackingNumber: NUMBER, carrier: 'bpost', confidence: 'high' }] });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0]![0]).toBe(`https://track.bpost.cloud/track/items?itemIdentifier=${CODE}&enc=true`);
  });

  it('say why they name none', async () => {
    for (const [fetcher, reason] of [
      [answer({ error: 'NO_DATA_FOUND' }), 'not_found'], [answer({ error: 'OTHER' }), 'unavailable'], [answer({ items: [] }), 'unavailable'],
      [answer({ items: [{ itemCode: 'x' }] }), 'unavailable'], [answer({ items: [{ itemCode: NUMBER }, { itemCode: NUMBER }] }), 'unavailable'],
      [answer({}, 429), 'rate_limited'], [answer({}, 403), 'refused'], [answer({}, 500), 'unavailable'],
      [vi.fn<typeof fetch>(async () => new Response('<html>')), 'unavailable'], [vi.fn<typeof fetch>(async () => { throw new TypeError('failed'); }), 'unavailable'],
    ] as const) {
      await expect(resolveShopTrackingLink(mailed(), { fetcher })).resolves.toEqual({ platform: 'redirect', status: 'unresolved', reason });
    }
    const controller = new AbortController(); controller.abort();
    const stopped = vi.fn<typeof fetch>(async () => { throw new DOMException('stopped', 'AbortError'); });
    await expect(resolveShopTrackingLink(mailed(), { fetcher: stopped, signal: controller.signal })).rejects.toThrow('stopped');
  });
});
