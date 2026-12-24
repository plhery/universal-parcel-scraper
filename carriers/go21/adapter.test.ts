import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, GO21_LOOKUP } from './adapter.js';
import { normalizeGo21Number, parseGo21Stream } from './parser.js';
import { statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const NUMBER = '292600000017';
const text = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const delivered = () => text('delivered.data');
const notFound = () => text('not-found.data');
const reply = (body: string, init: ResponseInit = {}) => new Response(body, { ...init, headers: { 'Content-Type': 'text/x-script', ...init.headers } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const replying = (response: () => Response) => vi.fn<typeof fetch>().mockImplementation(async () => response());
/** A reply with these milestones, each a sentence and its date, newest first. */
const stream = (rows: readonly (readonly [message: string, date: unknown])[], error?: string) => {
  const values: unknown[] = [];
  const put = (value: unknown): number => {
    const at = values.push(null) - 1;
    values[at] = Array.isArray(value) ? value.map(put)
      : value !== null && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, member]) => [`_${put(key)}`, put(member)])) : value;
    return at;
  };
  put({ data: { milestoneData: rows.map(([message, dateCreatedTime]) => ({ message, dateCreatedTime })), ...(error === undefined ? {} : { error }) } });
  return JSON.stringify(values);
};

describe('GO21 numbers', () => {
  it('takes twelve digits, and other letters and digits a reader names GO21 for', () => {
    expect(normalizeGo21Number(' 2926 0000 0017 ')).toBe(NUMBER);
    expect(normalizeGo21Number('abc-00017')).toBe('ABC00017');
    for (const other of ['', '1234567', 'ABCDEFGHIJ', 'A'.repeat(20), '1'.repeat(31), '2926/0000/0017']) {
      expect(() => normalizeGo21Number(other), other).toThrow('GO21 numbers are letters and digits');
    }
  });

  it('is offered for twelve digits from 292 alone', () => {
    expect(detectCarrierMatch(NUMBER).candidates).toContain('go21');
    expect(detectCarrierMatch('302600000017').candidates).not.toContain('go21');
  });
});

describe('GO21 tracking', () => {
  it('posts the number to the tracking page’s route', async () => {
    const fetcher = replying(() => reply(delivered()));
    await carrier(fetcher).track({ number: NUMBER });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe(GO21_LOOKUP);
    expect(init).toMatchObject({ method: 'POST', body: `trackingNumber=${NUMBER}`, redirect: 'manual' });
  });

  it('reads the milestones newest first on the facility’s clock, and who took the parcel', () => {
    const waiting = 'Package is at local facility waiting for the delivery schedule';
    const map = { stage_source: 'carrier_map' };
    expect(parseGo21Stream(delivered())).toEqual({
      status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Shipment was successfully delivered to ultimate cnee', last_update: null, last_update_local: '2026-03-06T16:32:23',
      expected_delivery: null, signed_by: 'synthetic person', timezone: 'Asia/Manila',
      events: [
        { local_time: '2026-03-06T16:32:23', description: 'Shipment was successfully delivered to ultimate cnee', stage: 'delivered', ...map },
        { local_time: '2026-03-06T10:26:41', description: 'Your package is out for delivery', stage: 'out_for_delivery', ...map },
        { local_time: '2026-03-06T10:21:10', description: waiting, stage: 'in_transit', ...map },
        // An attempt has its day alone, after that day's round.
        { local_time: '2026-03-05', description: 'Delivery attempt was unsuccessful due to consignee house closed', stage: 'failed_attempt', ...map },
        { local_time: '2026-03-05T10:13:07', description: 'Your package is out for delivery', stage: 'out_for_delivery', ...map },
        { local_time: '2026-03-05T10:09:55', description: waiting, stage: 'in_transit', ...map },
        { local_time: '2026-03-04T01:27:12', description: 'Package was forwarded to GO21 local delivery station', stage: 'in_transit', ...map },
        { local_time: '2026-03-04T01:26:58', description: 'Package has departed from GO21 sorting facility', stage: 'in_transit', ...map },
        { local_time: '2026-03-03T22:54:36', description: 'Package has arrived at GO21 sorting facility', stage: 'in_transit', ...map },
      ],
    });
  });

  it('keeps the taker’s name out of the sentence, and a delivery without one whole', () => {
    expect(parseGo21Stream(stream([['Shipment was successfully delivered to authorized representative, Synthetic, Person', '2026-03-06T16:32:23.000Z']])))
      .toMatchObject({ signed_by: 'Synthetic, Person', last_status_text: 'Shipment was successfully delivered to authorized representative' });
    const plain = parseGo21Stream(stream([['Shipment was successfully delivered', '2026-03-06T16:32:23.000Z']]));
    expect(plain).toMatchObject({ status: 'delivered', last_status_text: 'Shipment was successfully delivered' });
    expect(plain.signed_by).toBeUndefined();
  });

  it('stages a failed attempt for any reason, and leaves a sentence nobody knows without a stage', () => {
    const rows = [['Delivery attempt was unsuccessful due to synthetic reason', '2026-03-05'], ['Your package is out for delivery', '2026-03-05T10:13:07.000Z']] as const;
    expect(parseGo21Stream(stream(rows))).toMatchObject({ status: 'exception', current_stage: 'failed_attempt', last_update_local: '2026-03-05' });
    const unknown = parseGo21Stream(stream([['Synthetic sentence', '2026-03-05T11:13:07.000Z'], ...rows.slice(1)]));
    expect(unknown).toMatchObject({ current_stage: 'out_for_delivery', last_status_text: 'Synthetic sentence' });
    expect(unknown.events![0]).toEqual({ local_time: '2026-03-05T11:13:07', description: 'Synthetic sentence' });
  });

  it('turns a list that starts with the oldest milestone', () => {
    const turned = parseGo21Stream(stream([['Package has arrived at GO21 sorting facility', '2026-03-03T22:54:36.000Z'],
      ['Package has departed from GO21 sorting facility', '2026-03-04T01:26:58.000Z']]));
    expect(turned.last_update_local).toBe('2026-03-04T01:26:58');
  });

  it('keeps an unknown number, an empty history, a refusal and a moved route apart', async () => {
    const cases: [Response, string][] = [
      [reply(notFound()), 'not_found'],
      [reply(stream([], 'Please try again later.')), 'indeterminate'],
      [reply('', { status: 302, headers: { Location: 'https://www.go21.com.ph/' } }), 'transport'],
      [reply('', { status: 404 }), 'transport'],
      [reply('<html><title>Attention Required! | Cloudflare</title></html>', { status: 403 }), 'challenge'],
      [reply('<html><head><title>Just a moment...</title></head></html>'), 'challenge'],
      [reply('', { status: 429, headers: { 'Retry-After': '30' } }), 'rate_limited'],
      [reply('', { status: 503 }), 'maintenance'],
      [reply('<html><body>Track My Package</body></html>'), 'schema'],
      [reply('[{"_1":2},"data",{}]'), 'schema'],
      [reply('[broken'), 'schema'],
    ];
    for (const [response, kind] of cases) {
      await expect(carrier(replying(() => response.clone())).track({ number: NUMBER }), kind).rejects.toMatchObject({ kind });
    }
  });

  it('refuses a milestone without a sentence or a real date', () => {
    for (const row of [['', '2026-03-06T16:32:23.000Z'], ['Your package is out for delivery', '2026-02-30T10:00:00.000Z'],
      ['Your package is out for delivery', '2026-03-06T25:00:00.000Z'], ['Your package is out for delivery', null]] as const) {
      expect(() => parseGo21Stream(stream([row])), JSON.stringify(row)).toThrow('invalid milestone');
    }
  });

  it('sends a request that fails to reach the site once more', async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('fetch failed')).mockResolvedValue(reply(delivered()));
    await expect(carrier(fetcher).track({ number: NUMBER })).resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('recognizes a number its tracker holds, and not one it does not', async () => {
    await expect(carrier(replying(() => reply(delivered()))).recognize!(NUMBER))
      .resolves.toMatchObject({ known: true, lastActivityLocal: '2026-03-06T16:32:23' });
    await expect(carrier(replying(() => reply(notFound()))).recognize!(NUMBER)).resolves.toEqual({ known: false });
    const fetcher = replying(() => reply(delivered()));
    await expect(carrier(fetcher).recognize!('292')).resolves.toEqual({ known: false });
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe('GO21 status map', () => {
  it('stages every sentence it lists, once each', () => {
    const wordings = statuses.entries.map((entry) => normalizeStatusWording(entry.wording));
    expect(new Set(wordings).size).toBe(wordings.length);
    for (const entry of statuses.entries) expect(statusMap.stage(null, normalizeStatusWording(entry.wording)), entry.wording).toBe(entry.stage);
    expect(statusMap.stage(null, 'synthetic sentence')).toBeUndefined();
  });
});
