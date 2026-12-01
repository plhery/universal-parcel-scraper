import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { parseTrackingInput } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { normalizeWbprotrkPro } from '../numark-transportation/wbprotrk.js';
import { adapter, JTS_TENANT, parseJts } from './adapter.js';
import { jtsStage, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'latin1');
const delivered = fixture('delivered');
const notFound = fixture('not-found');
const PRO = '20006501';
const UNKNOWN = '999999990';

const instance = (fetcher: typeof fetch) => adapter({
  fetcher, userAgent: 'JTS test agent', env: {}, recorder: NOOP_RECORDER, trawl: null, browserExecutablePath: null,
});

describe('JTS Express PRO trace', () => {
  it('reads the statuses newest first, with the delivery clock before ten and terminals with their state', () => {
    const result = parseJts(delivered, PRO);
    expect(result).toMatchObject({
      status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'DELIVERED', last_update: null, last_update_local: '2004-06-15T08:15:00',
      receiver_address: 'MIAMI, FL',
    });
    expect(result.events).toEqual([
      { description: 'DELIVERED', local_time: '2004-06-15T08:15:00', stage: 'delivered', stage_source: 'carrier_map' },
      { description: 'LINE', local_time: '2004-06-13', location: 'CARSON, CA.', stage: 'in_transit', stage_source: 'carrier_map' },
      { description: 'PICK UP MADE', local_time: '2004-06-10', location: 'CARSON, CA.', stage: 'accepted', stage_source: 'carrier_map' },
      { description: 'PICKED UP', local_time: '2004-06-10', stage: 'registered', stage_source: 'carrier_map' },
    ]);
    // The signer, the manifest numbers, the partner's phone and the references stay behind.
    const written = JSON.stringify(result);
    for (const hidden of ['SAMPLE', '00001168', '555.555', 'FLXI', '33126', 'INGLEWOOD']) expect(written).not.toContain(hidden);
  });

  it('reads the trace’s own answers for a missing bill and a number with a letter', () => {
    expect(() => parseJts(notFound, UNKNOWN)).toThrow(NotFoundError);
    expect(() => parseJts(notFound, PRO)).toThrow(IndeterminateError);
    expect(() => parseJts(fixture('invalid'), 'QQZZ00001')).toThrow(InvalidInputError);
    expect(() => parseJts(delivered.replace('> 815<', '>8:15<'), PRO)).toThrow(SchemaError);
  });

  it('takes five to nine digits', () => {
    expect(normalizeWbprotrkPro(JTS_TENANT, ' 2000 6501 ')).toBe(PRO);
    for (const number of ['1234', '1234567890', '2000650A', '']) expect(() => normalizeWbprotrkPro(JTS_TENANT, number)).toThrow(InvalidInputError);
  });

  it('asks the trace as its form does, with the caller’s signal and user agent', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(delivered, { headers: { 'Content-Type': 'text/html; charset=ISO-8859-1' } }));
    await expect(instance(fetcher).track({ number: PRO })).resolves.toMatchObject({ current_stage: 'delivered' });
    await expect(instance(fetcher).track({ number: '1234567890' })).rejects.toThrow(InvalidInputError);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe('http://tgif.jtsexpress.com/cgi-bin/wbprotrk?wbfb=20006501&wbscac=&idbutton=Trace');
    expect(new Headers(init?.headers).get('User-Agent')).toBe('JTS test agent');
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it('tries once more after a failed connection', async () => {
    const flaky = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('fetch failed')).mockResolvedValue(new Response(notFound));
    await expect(instance(flaky).track({ number: UNKNOWN })).rejects.toThrow(NotFoundError);
    expect(flaky).toHaveBeenCalledTimes(2);
  });

  it('reads the PRO number from a link to the trace', () => {
    expect(parseTrackingInput('http://tgif.jtsexpress.com/cgi-bin/wbprotrk?wbfb=20006501&wbscac=&idbutton=Trace'))
      .toMatchObject({ trackingNumber: PRO, carrier: 'jts-express', source: 'link' });
  });

  it('records every wording the map knows with the stage it gives', () => {
    for (const entry of statuses.entries) {
      expect(statusMap.stage(null, normalizeStatusWording(entry.wording)), entry.wording).toBe(entry.stage);
      expect(jtsStage(entry.wording.toLowerCase()), entry.wording).toBe(entry.stage);
    }
  });
});
