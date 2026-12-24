import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, lookupUrl, PAGE } from './adapter.js';
import { macSpeedysToken, normalizeMacSpeedysNumber, parseMacSpeedysReply } from './parser.js';

// The synthetic reply's number.
const NUMBER = 'TEST0000000001';

const raw = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const html = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=UTF-8' } });
const json = (body: string, status = 200, headers: Record<string, string> = {}) =>
  new Response(body, { status, headers: { 'Content-Type': 'application/json; charset=UTF-8', ...headers } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const replying = (...responses: Response[]) => {
  const fetcher = vi.fn<typeof fetch>();
  for (const response of responses) fetcher.mockResolvedValueOnce(response);
  return fetcher;
};
const track = (reply: Response, number = NUMBER) => carrier(replying(html(raw('page.html')), reply)).track({ number });

describe("MacSpeedy's HTTP adapter", () => {
  it('reads the token off the home page, asks the plugin with it and keeps the status as text', async () => {
    const fetcher = replying(html(raw('page.html')), json(raw('parcel.json')));
    const result = await carrier(fetcher).track({ number: 'test 0000000001' });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(String(fetcher.mock.calls[0]![0])).toBe(PAGE);
    expect(String(fetcher.mock.calls[1]![0])).toBe(lookupUrl(NUMBER, '0a1b2c3d4e'));
    expect(String(fetcher.mock.calls[1]![0])).toBe(
      'https://www.macspeedys.com/wp-content/plugins/Macspeedys/public/ajax.php?action=track_parcels&token=0a1b2c3d4e&tracking_number=TEST0000000001');
    expect(result).toEqual({ status: 'unknown', provider_code: 'Arrived at Lusaka depot & ready', last_status_text: 'Arrived at Lusaka depot & ready',
      last_update: null, receiver_address: 'Lusaka', summary_only: true, events: [] });
  });

  it('keeps a destination that is a country as the country, and does without one', () => {
    const parcels = JSON.parse(raw('parcel.json')) as Record<string, unknown>[];
    const to = (destination_name: unknown) => parseMacSpeedysReply([{ ...parcels[0], destination_name }], NUMBER);
    expect(to('Zambia')).toMatchObject({ destination_country: 'ZM' });
    expect(to('Zambia')).not.toHaveProperty('receiver_address');
    for (const value of [null, '', 7, {}]) for (const field of ['destination_country', 'receiver_address']) expect(to(value)).not.toHaveProperty(field);
  });

  it('reads an empty list as not found', async () => {
    await expect(track(json(raw('not-found.json')))).rejects.toMatchObject({ kind: 'not_found' });
  });

  it('keeps an expired token, a page without one, rate limits and malformed replies apart from not found', async () => {
    await expect(track(json(raw('expired-token.json'), 403))).rejects.toMatchObject({ kind: 'transport' });
    await expect(track(html('<title>Just a moment...</title>', 403))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(carrier(replying(html('<html>maintenance</html>'))).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'schema' });
    await expect(carrier(replying(html('', 503))).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'transport' });
    await expect(track(json('', 429, { 'Retry-After': '30' }))).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(track(html('<html>error</html>'))).rejects.toMatchObject({ kind: 'schema' });
    await expect(track(json('{"tracking_number":"TEST0000000001"}'))).rejects.toMatchObject({ kind: 'schema' });
    await expect(track(json('[{"tracking_number":"TEST0000000001","status":""}]'))).rejects.toMatchObject({ kind: 'schema' });
  });

  it('takes only a parcel under the whole number asked', () => {
    const parcels = JSON.parse(raw('parcel.json')) as Record<string, unknown>[];
    expect(() => parseMacSpeedysReply([{ ...parcels[0], tracking_number: 'TEST00000000012' }], NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const result = parseMacSpeedysReply([{ ...parcels[0], tracking_number: 'TEST9', status: 'Other' }, parcels[0]], NUMBER);
    expect(result.last_status_text).toBe('Arrived at Lusaka depot & ready');
  });

  it('finds the token only in the form’s script', () => {
    expect(macSpeedysToken(raw('page.html'))).toBe('0a1b2c3d4e');
    expect(macSpeedysToken("var params = { action: 'other', token: '0a1b2c3d4e' }")).toBeNull();
  });

  it('accepts six to forty letters or digits', () => {
    expect(normalizeMacSpeedysNumber(' tba 0000 0000 01 ')).toBe('TBA0000000001');
    for (const number of ['12345', 'A'.repeat(41), 'TEST/0001', '']) {
      expect(() => normalizeMacSpeedysNumber(number)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });
});
