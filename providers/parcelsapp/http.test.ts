// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import {
  parcelsAppChecksum, parcelsAppClientHints, parcelsAppNonce, parcelsAppPage, parcelsAppRequest, parcelsAppSensor, parcelsAppTicket, parcelsAppUserAgent,
  ParcelsAppHttpClient, PARCELSAPP_API, PARCELSAPP_EGRESS_MISSES,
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
    expect(form.get('se')).toMatch(/,678,13,2660571653$/);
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

  it('gives the telemetry the call stack the page would, naming its tracking bundle, since ParcelsApp refuses "undefined"', () => {
    const stackOf = (bundle?: string) => {
      const telemetry = parcelsAppRequest('ZZ12345678900', null, null, bundle).get('se')!.split(',');
      expect(telemetry.slice(-3)).toEqual([String(telemetry.slice(0, -3).join(',').length), '13', expect.stringMatching(/^\d+$/)]);
      return Buffer.from(telemetry.at(-4)!, 'base64').toString().split('\n');
    };
    expect(stackOf()[0]).toBe('Error: DOWN');
    expect(stackOf().slice(1).every((line) => /^ {4}at (?:.*https:\/\/parcelsapp\.com\/redirect-protection\.js|Array\.forEach)/.test(line))).toBe(true);
    const bundle = 'https://assets.example/packs/js/application-0123456789abcdef.js';
    expect(stackOf(bundle)[1]).toBe(`    at C (${bundle}:1:18613)`);
    expect(stackOf(bundle).slice(4)).toEqual(stackOf().slice(1));
  });

  it("adds the page's sensor, its checksum over the ticket's nonce, since ParcelsApp refuses a request without it", () => {
    const ticket = `MS4xNzAwMDAwMDAwLjAxMjM0NTY3ODlhYmNkZWYuMTAuMC4wLjA.${'0'.repeat(64)}`;
    expect(parcelsAppNonce(ticket)).toBe('0123456789abcdef');
    for (const other of [undefined, null, '', 'MS4xLjIuMw.abcdef0123456789', '%%%.0']) expect(parcelsAppNonce(other)).toBeNull();
    const readings = 'v2.n0.cC159~M.f1v.i0-0-0.r1-1-l.d2-2-0-0-10-1-3-6-2-0-0-3-2-0.l40-25-http.h8-32.x20-0-38.Pp.b1470x832~0x123~M';
    // The bundle's hash, FNV-1a in base 36, over the ticket's nonce and the readings, or the readings alone without a ticket.
    expect(parcelsAppSensor(ticket, Date.UTC(2026, 11, 24))).toBe(`${readings}.~sw2hfy`);
    expect(parcelsAppSensor(null, Date.UTC(2026, 11, 24))).toBe(`${readings}.~l2fi7q`);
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
    // Chrome's published schedule: 159 in December 2026, 160 on 5 January 2027, then a version every two weeks.
    expect(chrome(Date.UTC(2025, 0, 1))).toBe('159');
    expect(chrome(Date.UTC(2027, 0, 4))).toBe('159');
    expect(chrome(Date.UTC(2027, 0, 5))).toBe('160');
    expect(chrome(Date.UTC(2027, 0, 19))).toBe('161');
    expect(chrome(Date.UTC(2027, 2, 30))).toBe('166');
    // About three weeks of the year's end pass without a cycle.
    expect(Number(chrome(Date.UTC(2028, 0, 25))) - Number(chrome(Date.UTC(2027, 0, 26)))).toBe(25);
  });

  it("sends Chrome's client hints for the version the User-Agent names, since ParcelsApp refuses a request without them", () => {
    // The brand string desktop Chrome 159 on a Mac sent, and Chrome 160's from the same rules.
    expect(parcelsAppUserAgent(Date.UTC(2026, 11, 24))).toContain('Chrome/159.0.0.0');
    expect(parcelsAppClientHints(Date.UTC(2026, 11, 24))).toEqual({
      'Sec-CH-UA': '"Google Chrome";v="159", "Not/A)Brand";v="8", "Chromium";v="159"', 'Sec-CH-UA-Mobile': '?0', 'Sec-CH-UA-Platform': '"macOS"',
    });
    expect(parcelsAppClientHints(Date.UTC(2027, 0, 5))['Sec-CH-UA']).toBe('"Chromium";v="160", "Google Chrome";v="160", "Not)A;Brand";v="99"');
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

  it('opens the tracking page for its ticket, then bounds the request, sends the session the page opened and omits caching and redirects', async () => {
    const ticket = 'MS4xNzAwMDAwMDAwLmFiY2QuMTAuMC4wLjA.0123456789abcdef0123456789abcdef';
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(`<script src="//assets.example/packs/js/application-0123456789abcdef.js"></script><script>window.parcelsTicket = "${ticket}";</script>`, {
        headers: [['Content-Type', 'text/html'], ['Set-Cookie', 'other=1; path=/'], ['Set-Cookie', '_parcel_session=anon%3D%3D--1; path=/; secure; HttpOnly']] }))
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
    // The API refuses a request without the anonymous session its page opened; no other cookie goes along.
    expect(headers.get('cookie')).toBe('_parcel_session=anon%3D%3D--1');
    expect(Buffer.from(form.get('se')!.split(',').at(-4)!, 'base64').toString()).toContain('(https://assets.example/packs/js/application-0123456789abcdef.js:1:');
  });

  const egressTicket = 'MS4xNzAwMDAwMDAwLmFiY2QuMTAuMC4wLjA.egress';
  const ticketPage = (ticket = egressTicket) => new Response(`<script>window.parcelsTicket = "${ticket}";</script>`, { headers: { 'Content-Type': 'text/html' } });
  const urlsOf = (fetcher: ReturnType<typeof vi.fn<typeof fetch>>) => fetcher.mock.calls.map(([url]) => String(url));
  /** An egress that brings the page with a ticket and answers the API with `answer`. */
  const egressOf = (answer: () => Promise<Response> = async () => Response.json({ states: [] })) => vi.fn<typeof fetch>()
    .mockImplementation(async (url) => (String(url) === PARCELSAPP_API ? answer() : ticketPage()));

  it("reads a lookup whole through one of the host's egresses, page then API, each in turn", async () => {
    const own = vi.fn<typeof fetch>();
    const first = egressOf(), second = egressOf();
    const http = new ParcelsAppHttpClient(own, [{ id: 'dc-1', fetcher: first }, { id: 'dc-2', fetcher: second }]);
    const routes = {};
    await expect(http.fetch('ZZ1234567XX', 1000, '01234', undefined, routes)).resolves.toEqual({ states: [] });
    expect(routes).toEqual({ page: 'datacenter', api: 'datacenter' });
    await http.fetch('ZZ1234567XX', 1000);
    await http.fetch('ZZ1234567XX', 1000);
    // The egress that waited longest reads the next lookup, and the lookup's own route sends nothing.
    expect([urlsOf(first), urlsOf(second)]).toEqual([
      [parcelsAppPage('ZZ1234567XX'), PARCELSAPP_API, parcelsAppPage('ZZ1234567XX'), PARCELSAPP_API], [parcelsAppPage('ZZ1234567XX'), PARCELSAPP_API]]);
    expect(own).not.toHaveBeenCalled();
    // The egress asks as the lookup's own route does: the page's ticket, the postcode, a browser's headers.
    const [, init] = first.mock.calls[1]!;
    const form = new URLSearchParams(String(init!.body));
    expect([form.get('pt'), form.get('extra[zipcode]')]).toEqual([egressTicket, '01234']);
    expect(new Headers(init!.headers).get('Sec-Fetch-Site')).toBe('same-origin');
    // Another client of the process shares the egresses' turns.
    await new ParcelsAppHttpClient(own, [{ id: 'dc-1', fetcher: first }, { id: 'dc-2', fetcher: second }]).fetch('ZZ1234567XX', 1000);
    expect([first.mock.calls.length, second.mock.calls.length]).toEqual([4, 4]);
  });

  it("asks on the lookup's own route with the egress's ticket when the API refuses the egress, and rests that egress", async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2026, 11, 1, 12) });
    try {
      // The answer, how long the egress rests after it, and whether the API refused the egress rather than failed.
      for (const [refusal, restMs, refusedEgress] of [
        [async () => Response.json({ error: 'NO_DATA' }), 6 * 3_600_000, true], [async () => Response.json({ error: 'IP_BLOCKED' }), 6 * 3_600_000, true],
        [async () => new Response('', { status: 403 }), 6 * 3_600_000, true], [async () => new Response('', { status: 429 }), 6 * 3_600_000, true],
        [async () => Response.json({ error: 'TICKET' }), 5 * 60_000, true], [async () => new Response('<html>Challenge</html>'), 5 * 60_000, false],
        [() => Promise.reject(new TypeError('fetch failed')), 5 * 60_000, false],
      ] as const) {
        const own = vi.fn<typeof fetch>().mockImplementation(async (url) => (String(url) === PARCELSAPP_API ? Response.json({ states: [] }) : ticketPage('MS4xNzAwMDAwMDAwLmFiY2QuMTAuMC4wLjA.own')));
        const refused = egressOf(refusal), healthy = egressOf();
        const http = new ParcelsAppHttpClient(own, [{ id: 'dc-1', fetcher: refused }, { id: 'dc-2', fetcher: healthy }]);
        const routes: Record<string, unknown> = {};
        await expect(http.fetch('ZZ1234567XX', 1000, null, undefined, routes)).resolves.toEqual({ states: [] });
        // The own route asks the API once, with the ticket the egress fetched, and opens no page.
        expect(urlsOf(own)).toEqual([PARCELSAPP_API]);
        expect(new URLSearchParams(String(own.mock.calls[0]![1]!.body)).get('pt')).toBe(egressTicket);
        expect(routes).toMatchObject({ page: 'datacenter', api: 'default' });
        expect(routes.egressRefused === true).toBe(refusedEgress);
        // While it rests the other egress reads every lookup; then it is asked again.
        for (let lookup = 0; lookup < 3; lookup += 1) await http.fetch('ZZ1234567XX', 1000);
        expect([refused.mock.calls.length, healthy.mock.calls.length]).toEqual([2, 6]);
        vi.setSystemTime(Date.now() + restMs - 1000);
        await http.fetch('ZZ1234567XX', 1000);
        expect(refused.mock.calls.length).toBe(2);
        vi.setSystemTime(Date.now() + 2000);
        await http.fetch('ZZ1234567XX', 1000);
        expect(refused.mock.calls.length).toBe(4);
      }
      // With every egress resting, the lookup reads as without the pool.
      const own = vi.fn<typeof fetch>().mockImplementation(async (url) => (String(url) === PARCELSAPP_API ? Response.json({ states: [] }) : ticketPage()));
      const only = egressOf(async () => Response.json({ error: 'NO_DATA' }));
      const http = new ParcelsAppHttpClient(own, [{ id: 'dc-1', fetcher: only }]);
      await http.fetch('ZZ1234567XX', 1000);
      const routes = {};
      await http.fetch('ZZ1234567XX', 1000, null, undefined, routes);
      expect(routes).toEqual({ page: 'default', api: 'default' });
      expect(urlsOf(own)).toEqual([PARCELSAPP_API, parcelsAppPage('ZZ1234567XX'), PARCELSAPP_API]);
      expect(only).toHaveBeenCalledTimes(2);
    } finally { vi.useRealTimers(); }
  });

  it('keeps each egress under the answers without data ParcelsApp allows an address, then lets it fetch pages only', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2026, 11, 1, 12) });
    try {
      const own = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ error: 'NO_DATA', carriers: ['Example Post'] }));
      const missing = egressOf(async () => Response.json({ error: 'NO_DATA', carriers: ['Example Post'] }));
      const http = new ParcelsAppHttpClient(own, [{ id: 'dc-1', fetcher: missing }]);
      // An answer without data is an answer, whichever address asked: it is not asked again.
      for (let lookup = 0; lookup < PARCELSAPP_EGRESS_MISSES; lookup += 1) await expect(http.fetch('ZZ1234567XX', 1000)).resolves.toMatchObject({ error: 'NO_DATA' });
      expect(own).not.toHaveBeenCalled();
      expect(missing).toHaveBeenCalledTimes(2 * PARCELSAPP_EGRESS_MISSES);
      // Its allowance spent, the egress still brings the page, and the lookup's own route asks the API with its ticket.
      const routes = {};
      await http.fetch('ZZ1234567XX', 1000, null, undefined, routes);
      expect(routes).toEqual({ page: 'datacenter', api: 'default' });
      expect(urlsOf(own)).toEqual([PARCELSAPP_API]);
      expect(urlsOf(missing).filter(url => url === PARCELSAPP_API)).toHaveLength(PARCELSAPP_EGRESS_MISSES);
      // An egress with allowance left goes first.
      const fresh = egressOf();
      const both = new ParcelsAppHttpClient(own, [{ id: 'dc-1', fetcher: missing }, { id: 'dc-2', fetcher: fresh }]);
      await both.fetch('ZZ1234567XX', 1000);
      await both.fetch('ZZ1234567XX', 1000);
      expect(fresh).toHaveBeenCalledTimes(4);
      // Half an hour on, the egress asks the API again.
      vi.setSystemTime(Date.now() + 30 * 60_000);
      await http.fetch('ZZ1234567XX', 1000);
      expect(urlsOf(missing).filter(url => url === PARCELSAPP_API)).toHaveLength(PARCELSAPP_EGRESS_MISSES + 1);
      // Answers with a history spend none of it.
      const answering = egressOf();
      const answered = new ParcelsAppHttpClient(own, [{ id: 'dc-1', fetcher: answering }]);
      for (let lookup = 0; lookup < PARCELSAPP_EGRESS_MISSES + 5; lookup += 1) await answered.fetch('ZZ1234567XX', 1000);
      expect(urlsOf(answering).filter(url => url === PARCELSAPP_API)).toHaveLength(PARCELSAPP_EGRESS_MISSES + 5);
    } finally { vi.useRealTimers(); }
  });

  it("leaves the lookup to its own route when an egress fails the page or brings no ticket, or the API refuses its ticket there", async () => {
    const ticket = 'MS4xNzAwMDAwMDAwLmFiY2QuMTAuMC4wLjA.ownroute';
    for (const egressAnswer of [() => Promise.reject(new TypeError('fetch failed')), async () => new Response('', { status: 403 }),
      async () => new Response('<html>Tracking</html>')]) {
      const own = vi.fn<typeof fetch>().mockResolvedValueOnce(ticketPage(ticket)).mockResolvedValueOnce(Response.json({ states: [] }))
        .mockResolvedValueOnce(ticketPage(ticket)).mockResolvedValueOnce(Response.json({ states: [] }));
      const egress = vi.fn<typeof fetch>().mockImplementation(egressAnswer);
      const http = new ParcelsAppHttpClient(own, [{ id: 'dc-1', fetcher: egress }]);
      const routes = {};
      await http.fetch('ZZ1234567XX', 1000, null, undefined, routes);
      expect(routes).toEqual({ page: 'default', api: 'default' });
      expect(urlsOf(own)).toEqual([parcelsAppPage('ZZ1234567XX'), PARCELSAPP_API]);
      expect(new URLSearchParams(String(own.mock.calls[1]![1]!.body)).get('pt')).toBe(ticket);
      // The egress rests after it, so the next lookup does not wait for it.
      await http.fetch('ZZ1234567XX', 1000);
      expect(egress).toHaveBeenCalledTimes(1);
    }
    // The API refuses the egress, then, on the lookup's own route, the ticket the egress fetched.
    const own = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ error: 'NO_DATA' })).mockResolvedValueOnce(ticketPage(ticket))
      .mockResolvedValueOnce(Response.json({ states: [] }));
    const routes = {};
    await expect(new ParcelsAppHttpClient(own, [{ id: 'dc-1', fetcher: egressOf(async () => Response.json({ error: 'NO_DATA' })) }])
      .fetch('ZZ1234567XX', 1000, null, undefined, routes)).resolves.toEqual({ states: [] });
    expect(urlsOf(own)).toEqual([PARCELSAPP_API, parcelsAppPage('ZZ1234567XX'), PARCELSAPP_API]);
    expect(new URLSearchParams(String(own.mock.calls[2]![1]!.body)).get('pt')).toBe(ticket);
    // The read says which routes it went through.
    expect(routes).toEqual({ page: 'default', api: 'default', egressRefused: true, egressTicketRefused: true });
    // A caller's abort is not left to the own route, on the page or on the API.
    for (const abortsOn of ['page', 'api']) {
      const controller = new AbortController();
      const aborting = vi.fn<typeof fetch>().mockImplementation(async (url) => {
        if ((String(url) === PARCELSAPP_API) !== (abortsOn === 'api')) return ticketPage();
        controller.abort();
        throw new DOMException('aborted', 'AbortError');
      });
      const untouched = vi.fn<typeof fetch>();
      await expect(new ParcelsAppHttpClient(untouched, [{ id: 'dc-1', fetcher: aborting }]).fetch('ZZ1234567XX', 1000, null, controller.signal)).rejects.toThrow();
      expect(untouched).not.toHaveBeenCalled();
    }
    // A request the API holds to the lookup's cap through an egress ends the lookup: no time is left for another route.
    const held = vi.fn<typeof fetch>().mockImplementation((url, init) => (String(url) === PARCELSAPP_API
      ? new Promise<Response>((_, reject) => { init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason)); }) : Promise.resolve(ticketPage())));
    const idle = vi.fn<typeof fetch>();
    const heldRoutes = {};
    await expect(new ParcelsAppHttpClient(idle, [{ id: 'dc-1', fetcher: held }]).fetch('ZZ1234567XX', 60, null, undefined, heldRoutes)).rejects.toThrow('unreachable');
    expect(idle).not.toHaveBeenCalled();
    expect(heldRoutes).toEqual({ page: 'datacenter', api: 'datacenter' });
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
