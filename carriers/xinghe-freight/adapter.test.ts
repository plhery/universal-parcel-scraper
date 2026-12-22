import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { GZYL_ORIGIN } from '../gzyl/parser.js';
import { adapter, XingheFreightTracker, xingheFreightNumber } from './adapter.js';
import carrier from './carrier.json' with { type: 'json' };
import { statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const NUMBER = 'GZXH9999999980YQ';
const UNKNOWN = 'GZXH0000000099YQ';
// GZYL's synthetic replies, with the number in GZYL's place: the tenant is GZYL's.
const GZYL_NUMBER = 'GZTEST00000001';
const READ_AT = Date.parse('2026-03-06T00:00:00Z');
const fixture = (name: string) => readFileSync(new URL(`../gzyl/fixtures/${name}`, import.meta.url), 'utf8').replaceAll(GZYL_NUMBER, NUMBER);
const json = (body: string) => new Response(body, { headers: { 'Content-Type': 'text/html;charset=UTF-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Xinghe Freight numbers', () => {
  it('takes the universal providers’ name for the forwarder, and its Chinese one', () => {
    for (const name of ['GZXH', 'Xinghe Freight', '星和货运']) expect(carrierIdFromName(name), name).toBe('xinghe-freight');
  });
});

describe('Xinghe Freight tracking adapter', () => {
  it('asks GZYL’s Hualei tracker, which the site’s tracking form opens, for the whole number', async () => {
    vi.useFakeTimers({ now: READ_AT, toFake: ['Date'] });
    try {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json(fixture('track.json')));
      const result = await new XingheFreightTracker({ fetcher, recorder: NOOP_RECORDER }).fetch(NUMBER.toLowerCase());
      expect(String(fetcher.mock.calls[0]![0])).toBe(`${GZYL_ORIGIN}/selectTrack.htm?documentCode=${NUMBER}`);
      expect(result).toMatchObject({ current_stage: 'customs', current_stage_source: 'carrier_map', destination_country: 'CH' });
      expect(result.events?.at(-1)).toMatchObject({ description: 'Order information received', stage: 'registered' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('asks for a number typed without its last letter, or with another letter for it, with the Q in its place', async () => {
    for (const typed of [NUMBER.slice(0, -1), `${NUMBER.slice(0, -1)}Z`]) {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json(fixture('track.json')));
      await expect(adapter(environment(fetcher)).track({ number: typed }), typed).resolves.toMatchObject({ current_stage: 'customs' });
      expect(String(fetcher.mock.calls[0]![0]), typed).toBe(`${GZYL_ORIGIN}/selectTrack.htm?documentCode=${NUMBER}`);
      expect(detectCarrierMatch(typed), typed).toMatchObject({ carrier: 'xinghe-freight', confidence: 'high' });
    }
    expect(xingheFreightNumber('gzxh 9999999980 y')).toBe(NUMBER);
    expect(xingheFreightNumber('gzxh 9999999980 yw')).toBe(NUMBER);
    for (const number of [NUMBER, 'GZXH9999999980X', 'GZXH9999999980ZX', 'GZXH9999999980YQQQ', 'GZXH9999999980Y1']) {
      expect(xingheFreightNumber(number), number).toBe(number);
    }
    for (const number of ['GZXH9999999980ZX', 'GZXH9999999980YQQQ', 'GZXH999999998YZ', 'GZXH9999999980Y1']) {
      expect(detectCarrierMatch(number).carrier, number).not.toBe('xinghe-freight');
    }
  });

  it('refuses a waybill a digit short or long before asking, as a number Xinghe does not issue', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['GZXH999999998YQ', 'GZXH99999999800YQ', 'GZXH999999998Y', 'gzxh 999999998 yq']) {
      await expect(adapter(environment(fetcher)).track({ number }, { signal: AbortSignal.abort(), budgetMs: 1 }), number)
        .rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('settles the interface’s no-row answer with the page', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('no-track.json')))
      .mockResolvedValueOnce(json(fixture('page-unknown.html').replaceAll('NOTFOUND000001', UNKNOWN)));
    await expect(adapter(environment(fetcher)).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[1]![0])).toBe(`${GZYL_ORIGIN}/trackIndex.htm`);
  });

  it('maps the rows universal providers relay as GZYL’s map does, and the app reads the map', () => {
    for (const entry of statuses.entries) expect(statusMap.stage(null, normalizeStatusWording(entry.wording)), entry.wording).toBe(entry.stage);
    expect(statusMapAnswer({ carrier: 'xinghe-freight', providerCode: null, description: 'Arrive at the cross border receiving point' }))
      .toEqual({ kind: 'mapped', stage: 'accepted' });
    expect(statusMapAnswer({ carrier: 'xinghe-freight', providerCode: null, description: 'Synthetic wording' })).toEqual({ kind: 'unknown' });
  });

  it('links its plain-HTTP tracker', () => {
    expect(carrier.portal.url).toBe('http://134.175.243.207:8082/trackIndex.htm?documentCode={trackingNumber}');
    expect(carrier.portal).not.toHaveProperty('canaryUrl');
    expect(carrier.links).toEqual([]);
  });
});
