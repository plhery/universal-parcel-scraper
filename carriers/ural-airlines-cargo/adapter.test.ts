import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';
import { parseTracking } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
const found = fixture('found');
const missing = fixture('not-found');
const awb = '262-99999990';
const track = (reply: () => Response, number = awb) => {
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply());
  return { fetcher, result: adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null }).track({ number }) };
};

it('reads the movements of the requested air waybill newest first', async () => {
  const { fetcher, result } = track(() => new Response(found), '26299999990');
  await expect(result).resolves.toMatchObject({
    status: 'in_transit', current_stage: 'in_transit', provider_code: 'ARR', last_status_text: 'Arrived', last_update: '2025-01-10T07:35:00Z',
  });
  expect(fetcher).toHaveBeenCalledExactlyOnceWith('https://cargo.uralairlines.ru/api/cargo/262-99999990', expect.anything());
  const { events } = await result;
  expect(events).toHaveLength(3);
  expect(events?.[2]).toEqual({
    description: 'Received from Shipper', provider_code: 'RCS', stage: 'accepted', stage_source: 'carrier_map',
    location: 'YEKATERINBURG (SVX)', time: '2025-01-09T09:00:00Z',
  });
});

it('falls back to the station clock without the instant', () => {
  const local = found.replace('"time_utc": "2025-01-10T07:35:00.000Z", ', '');
  expect(parseTracking(local, awb).events?.find((event) => event.provider_code === 'ARR')).toMatchObject({ local_time: '2025-01-10T10:35' });
});

it('reads the 404 that names the waybill as not found, and another waybill as indeterminate', async () => {
  await expect(track(() => new Response(missing, { status: 404 })).result).rejects.toMatchObject({ kind: 'not_found' });
  expect(() => parseTracking(missing, '262-00000011', 404)).toThrow(expect.objectContaining({ kind: 'schema' }));
  expect(() => parseTracking(found, '262-00000011')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  expect(() => parseTracking('{"status":500,"error":"timeout"}', awb)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
});

it('rejects other numbers, challenge pages and malformed replies', async () => {
  await expect(track(() => new Response(found), '421-99999990').result).rejects.toMatchObject({ kind: 'invalid_input' });
  await expect(track(() => new Response('<html><script>qrator</script></html>')).result).rejects.toMatchObject({ kind: 'challenge' });
  await expect(track(() => new Response('', { status: 401 })).result).rejects.toMatchObject({ kind: 'challenge' });
  await expect(track(() => new Response('{"data":')).result).rejects.toMatchObject({ kind: 'schema' });
  await expect(track(() => new Response('{"status":200,"data":{}}')).result).rejects.toMatchObject({ kind: 'schema' });
});
