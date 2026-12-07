// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import {
  parcelsAppChecksum, parcelsAppClientHints, parcelsAppNonce, parcelsAppPage, parcelsAppRequest, parcelsAppSensor, parcelsAppTicket, parcelsAppUserAgent,
  ParcelsAppHttpClient, PARCELSAPP_API,
} from './http.js';

describe('ParcelsApp public request protocol', () => {
  it.each([
    ['', 3354383590], ['a', 2293853823], ['ab', 323377070], ['abc', 3461430521],
    ['abcd', 2695833576], ['abcde', 1806874370],
  ] as const)('keeps the seed and partial-block checksum for %j', (text, hash) => {
    expect(parcelsAppChecksum(text)).toBe(hash);
  });

  it('form-encodes the shifted identifier twice and binds telemetry to the normalized number', () => {
    const form = new URLSearchParams(parcelsAppRequest('zz 123-456.78900').toString());
    const shifted = decodeURIComponent(form.get('trackingId')!);
    expect([...shifted].map((char) => String.fromCharCode((char.charCodeAt(0) - 76 + 126) % 126)).join('')).toBe('ZZ12345678900');
    expect(form.get('se')).toMatch(/,214,13,1378910874$/);
    const [outer, , inner] = form.get('se')!.split(',').map((size) => size.split('x').map(Number));
    expect(inner![0]).toBeLessThanOrEqual(outer![0]!);
    expect(inner![1]).toBeLessThanOrEqual(outer![1]!);
    expect(form.get('se')).not.toBe(parcelsAppRequest('ZZ12345678901').get('se'));
    expect([...form.keys()]).toEqual(['trackingId', 'carrier', 'language', 'country', 'platform', 'wd', 'c', 'p', 'l', 'se', 's2']);
    // The page's ticket travels as pt, with its version.
    const ticketed = parcelsAppRequest('ZZ12345678900', null, 'MS4xLjIuMw.abcdef0123456789');
    expect([ticketed.get('pt'), ticketed.get('ptv')]).toEqual(['MS4xLjIuMw.abcdef0123456789', '1']);
    expect(ticketed.get('se')).toBe(parcelsAppRequest('ZZ12345678900').get('se'));
  });

  it("adds the page's sensor, its checksum over the ticket's nonce, since ParcelsApp refuses a request without it", () => {
    const ticket = `MS4xNzAwMDAwMDAwLjAxMjM0NTY3ODlhYmNkZWYuMTAuMC4wLjA.${'0'.repeat(64)}`;
    expect(parcelsAppNonce(ticket)).toBe('0123456789abcdef');
    for (const other of [undefined, null, '', 'MS4xLjIuMw.abcdef0123456789', '%%%.0']) expect(parcelsAppNonce(other)).toBeNull();
    const readings = 'v2.n0.cC158~M.f1v.i0-0-0.r1-1-l.l40-25-http.h8-32.x20-0-38.Pp.b1470x832~0x123~M';
    // The bundle's hash, FNV-1a in base 36, over the ticket's nonce and the readings, or the readings alone without a ticket.
    expect(parcelsAppSensor(ticket, Date.UTC(2027, 0, 20))).toBe(`${readings}.~xcu9eu`);
    expect(parcelsAppSensor(null, Date.UTC(2027, 0, 20))).toBe(`${readings}.~4rc32m`);
    // The readings name the Chrome version the User-Agent names, and the window the telemetry describes.
    const form = parcelsAppRequest('ZZ12345678900', null, ticket);
    expect(form.get('s2')).toBe(parcelsAppSensor(ticket));
    expect(form.get('s2')).toContain(`.cC${/Chrome\/(\d+)/.exec(parcelsAppUserAgent())![1]}~M.`);
    const [outer, , inner] = form.get('se')!.split(',');
    const [width, height] = outer!.split('x').map(Number), [, innerHeight] = inner!.split('x').map(Number);
    expect(form.get('s2')).toContain(`.b${outer}~${width! - width!}x${height! - innerHeight!}~M.~`);
  });

  it('reads the ticket the tracking page issues, and nothing else as one', () => {
    const page = (script: string) => `<html><head><script>\n  ${script}\n</script></head></html>`;
    expect(parcelsAppTicket(page('window.parcelsTicket = "MS4xNzAwMDAwMDAwLmFiY2QuMTAuMC4wLjA.0123456789abcdef0123456789abcdef";')))
      .toBe('MS4xNzAwMDAwMDAwLmFiY2QuMTAuMC4wLjA.0123456789abcdef0123456789abcdef');
    for (const script of ['window.parcelsTicket = "";', 'window.parcelsTicket = "<script>alert(1)</script>";', 'window.otherTicket = "MS4xNzAwMDAwMDAwLmFiY2Q.0123";']) {
      expect(parcelsAppTicket(page(script)), script).toBeUndefined();
    }
  });

  it('names the Chrome version stable releases have reached, since ParcelsApp refuses an outdated one', () => {
    const chrome = (date: number) => parcelsAppUserAgent(date).match(/Chrome\/(\d+)\.0\.0\.0 Safari\/537\.36$/)?.[1];
    expect(chrome(Date.UTC(2025, 9, 28))).toBe('142');
    expect(chrome(Date.UTC(2025, 10, 24))).toBe('142');
    expect(chrome(Date.UTC(2025, 10, 25))).toBe('143');
    // ParcelsApp refused Chrome 149 and earlier, and answered 150 and later, in November 2026.
    expect(Number(chrome(Date.UTC(2026, 10, 19)))).toBeGreaterThanOrEqual(150);
    expect(chrome(Date.UTC(2025, 0, 1))).toBe('142');
  });

  it("sends Chrome's client hints for the version the User-Agent names, since ParcelsApp refuses a request without them", () => {
    // The brand string desktop Chrome 158 on a Mac sent, and Chrome 142's from the same rules.
    expect(parcelsAppUserAgent(Date.UTC(2027, 0, 20))).toContain('Chrome/158.0.0.0');
    expect(parcelsAppClientHints(Date.UTC(2027, 0, 20))).toEqual({
      'Sec-CH-UA': '"Chromium";v="158", "Not.A/Brand";v="24", "Google Chrome";v="158"', 'Sec-CH-UA-Mobile': '?0', 'Sec-CH-UA-Platform': '"macOS"',
    });
    expect(parcelsAppClientHints(Date.UTC(2025, 9, 28))['Sec-CH-UA']).toBe('"Chromium";v="142", "Google Chrome";v="142", "Not_A Brand";v="99"');
  });

  it('preserves leading zeros and alphanumeric postcodes, without allowing extra fields', () => {
    for (const postcode of ['01234', 'SW1A 1AA', '12-345', '01234&extra[email]=test']) {
      const form = new URLSearchParams(parcelsAppRequest('ZZ12345678900', ` ${postcode} `).toString());
      expect(form.get('extra[zipcode]')).toBe(postcode);
      expect(form.has('extra[email]')).toBe(false);
      expect(form.get('se')).toBe(parcelsAppRequest('ZZ12345678900').get('se'));
    }
    for (const postcode of [undefined, null, '', '  ']) expect(parcelsAppRequest('ZZ12345678900', postcode).has('extra[zipcode]')).toBe(false);
  });

  it('opens the tracking page for its ticket, then bounds the request and omits caching, redirects and cookies', async () => {
    const ticket = 'MS4xNzAwMDAwMDAwLmFiY2QuMTAuMC4wLjA.0123456789abcdef0123456789abcdef';
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(`<script>window.parcelsTicket = "${ticket}";</script>`, { headers: { 'Content-Type': 'text/html' } }))
      .mockResolvedValueOnce(Response.json({ states: [] }));
    await new ParcelsAppHttpClient(fetcher).fetch('ZZ12345678900', 1000.75, '01234');
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([parcelsAppPage('ZZ12345678900'), PARCELSAPP_API]);
    expect(fetcher).toHaveBeenCalledWith(PARCELSAPP_API, expect.objectContaining({
      method: 'POST', cache: 'no-store', redirect: 'error', signal: expect.any(AbortSignal),
    }));
    const form = new URLSearchParams(String(fetcher.mock.calls[1]![1]!.body));
    expect([form.get('pt'), form.get('ptv'), form.get('extra[zipcode]')]).toEqual([ticket, '1', '01234']);
    expect(new Headers(fetcher.mock.calls[0]![1]!.headers).get('User-Agent')).toBe(parcelsAppUserAgent());
    expect(new Headers(fetcher.mock.calls[0]![1]!.headers).get('Sec-CH-UA')).toBe(parcelsAppClientHints()['Sec-CH-UA']);
    expect(new Headers(fetcher.mock.calls[0]![1]!.headers).has('cookie')).toBe(false);
    // Chrome's fetch metadata: a navigation for the page, the page's own request for the API.
    expect(new Headers(fetcher.mock.calls[0]![1]!.headers).get('Sec-Fetch-Mode')).toBe('navigate');
    expect(new Headers(fetcher.mock.calls[0]![1]!.headers).get('Sec-Fetch-Dest')).toBe('document');
    const headers = new Headers(fetcher.mock.calls[1]![1]!.headers);
    expect(Object.fromEntries(['Sec-Fetch-Site', 'Sec-Fetch-Mode', 'Sec-Fetch-Dest'].map((name) => [name, headers.get(name)])))
      .toEqual({ 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' });
    expect(headers.get('Content-Type')).toContain('application/x-www-form-urlencoded');
    expect(headers.get('User-Agent')).toMatch(/^Mozilla\/5\.0 \(Macintosh;.* Chrome\/\d/);
    expect(headers.get('User-Agent')).toBe(parcelsAppUserAgent());
    for (const [name, value] of Object.entries(parcelsAppClientHints())) expect(headers.get(name)).toBe(value);
    expect(headers.get('Sec-CH-UA')).toContain(`"Google Chrome";v="${/Chrome\/(\d+)/.exec(parcelsAppUserAgent())![1]}"`);
    expect(headers.get('Accept-Language')).toBe('en-US,en;q=0.9');
    expect(headers.get('Accept')).toBe('application/json, text/javascript, */*; q=0.01');
    expect(headers.has('cookie')).toBe(false);
  });

  it("fetches the page through the host's egresses in turn and asks the API on the lookup's own route", async () => {
    const ticket = 'MS4xNzAwMDAwMDAwLmFiY2QuMTAuMC4wLjA.egress';
    const page = (body = `<script>window.parcelsTicket = "${ticket}";</script>`) => new Response(body, { headers: { 'Content-Type': 'text/html' } });
    const own = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ states: [] }));
    const first = vi.fn<typeof fetch>().mockImplementation(async () => page());
    const second = vi.fn<typeof fetch>().mockImplementation(async () => page());
    const http = new ParcelsAppHttpClient(own, [{ id: 'dc-1', fetcher: first }, { id: 'dc-2', fetcher: second }]);
    const routes = {};
    await http.fetch('ZZ1234567XX', 1000, null, undefined, routes);
    expect(routes).toEqual({ page: 'datacenter' });
    await http.fetch('ZZ1234567XX', 1000);
    expect([first.mock.calls.length, second.mock.calls.length]).toEqual([1, 1]);
    expect(own.mock.calls.map(([url]) => String(url))).toEqual([PARCELSAPP_API, PARCELSAPP_API]);
    expect(new URLSearchParams(String(own.mock.calls[0]![1]!.body)).get('pt')).toBe(ticket);
  });

  it("leaves the page to the lookup's own route when an egress fails it, brings no ticket, or the API refuses its ticket", async () => {
    const ticket = 'MS4xNzAwMDAwMDAwLmFiY2QuMTAuMC4wLjA.ownroute';
    const page = (body = `<script>window.parcelsTicket = "${ticket}";</script>`) => new Response(body, { headers: { 'Content-Type': 'text/html' } });
    const urls = (fetcher: ReturnType<typeof vi.fn<typeof fetch>>) => fetcher.mock.calls.map(([url]) => String(url));
    for (const egressAnswer of [() => Promise.reject(new TypeError('fetch failed')), async () => new Response('', { status: 403 }),
      async () => page('<html>Tracking</html>')]) {
      const own = vi.fn<typeof fetch>().mockResolvedValueOnce(page()).mockResolvedValueOnce(Response.json({ states: [] }));
      await new ParcelsAppHttpClient(own, [{ id: 'dc-1', fetcher: vi.fn<typeof fetch>().mockImplementation(egressAnswer) }]).fetch('ZZ1234567XX', 1000);
      expect(urls(own)).toEqual([parcelsAppPage('ZZ1234567XX'), PARCELSAPP_API]);
      expect(new URLSearchParams(String(own.mock.calls[1]![1]!.body)).get('pt')).toBe(ticket);
    }
    const own = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ error: 'NO_DATA' })).mockResolvedValueOnce(page())
      .mockResolvedValueOnce(Response.json({ states: [] }));
    const egress = vi.fn<typeof fetch>().mockResolvedValueOnce(page('<script>window.parcelsTicket = "MS4xNzAwMDAwMDAwLmFiY2QuMTAuMC4wLjA.refused";</script>'));
    const routes = {};
    await expect(new ParcelsAppHttpClient(own, [{ id: 'dc-1', fetcher: egress }]).fetch('ZZ1234567XX', 1000, null, undefined, routes))
      .resolves.toEqual({ states: [] });
    expect(urls(own)).toEqual([PARCELSAPP_API, parcelsAppPage('ZZ1234567XX'), PARCELSAPP_API]);
    // The read says which routes it went through.
    expect(routes).toEqual({ page: 'default', egressTicketRefused: true });
    // A number ParcelsApp has no data for is an answer, whichever network fetched the ticket.
    const answered = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ error: 'NO_DATA', carriers: ['Example Post'] }));
    await expect(new ParcelsAppHttpClient(answered, [{ id: 'dc-1', fetcher: vi.fn<typeof fetch>().mockResolvedValueOnce(page()) }])
      .fetch('ZZ1234567XX', 1000)).resolves.toMatchObject({ error: 'NO_DATA' });
    expect(answered).toHaveBeenCalledTimes(1);
    // A caller's abort is not left to the own route.
    const controller = new AbortController();
    const aborting = vi.fn<typeof fetch>().mockImplementation(async () => { controller.abort(); throw new DOMException('aborted', 'AbortError'); });
    const untouched = vi.fn<typeof fetch>();
    await expect(new ParcelsAppHttpClient(untouched, [{ id: 'dc-1', fetcher: aborting }]).fetch('ZZ1234567XX', 1000, null, controller.signal)).rejects.toThrow();
    expect(untouched).not.toHaveBeenCalled();
  });

  it('rejects invalid input before reaching the network', async () => {
    const fetcher = vi.fn<typeof fetch>();
    const http = new ParcelsAppHttpClient(fetcher);
    await expect(http.fetch('https://localhost', 1000)).rejects.toThrow('Invalid tracking number');
    for (const timeout of [0, -1, NaN, Infinity]) await expect(http.fetch('ZZ12345678900', timeout)).rejects.toThrow('timeout must be positive');
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('rejects oversized and non-JSON responses', async () => {
    const page = () => new Response('<html>Tracking</html>');
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(page()).mockResolvedValueOnce(new Response('', { headers: { 'Content-Length': '2000001' } }))
      .mockResolvedValueOnce(page()).mockResolvedValueOnce(new Response('<html>Challenge</html>'));
    const http = new ParcelsAppHttpClient(fetcher);
    await expect(http.fetch('ZZ12345678900', 1000)).rejects.toThrow('unexpectedly large');
    await expect(http.fetch('ZZ12345678900', 1000)).rejects.toThrow('invalid tracking response');
    // Without a ticket on the page the API is still asked, and answers for itself.
    expect(new URLSearchParams(String(fetcher.mock.calls[1]![1]!.body)).has('pt')).toBe(false);
  });
});
