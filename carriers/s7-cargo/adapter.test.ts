import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';
import { parseTracking } from './parser.js';

const found = readFileSync(new URL('./fixtures/found.json', import.meta.url), 'utf8');
const awb = '421-12345675';
const track = (reply: () => Response, number = awb) => {
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply());
  return { fetcher, result: adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null }).track({ number }) };
};

it('reads the stages of the requested air waybill newest first, on station clocks', async () => {
  const { fetcher, result } = track(() => new Response(found), '42112345675');
  await expect(result).resolves.toMatchObject({
    status: 'unknown', last_status_text: 'Груз выдан получателю', last_update_local: '2025-01-11T09:40',
  });
  expect(fetcher).toHaveBeenCalledExactlyOnceWith('https://cargo.s7.ru/api/cargo-tracking/421-12345675', expect.anything());
  const { events } = await result;
  expect(events).toHaveLength(4);
  expect(events?.[3]).toEqual({ description: 'Принят к перевозке', location: 'Новосибирск (OVB)', local_time: '2025-01-09T11:00' });
});

it('reads the weight when the stages agree on it', () => {
  expect(parseTracking(found, awb).weight_kg).toBe(15);
  expect(parseTracking(found.replace('"weight": 15', '"weight": 7'), awb)).not.toHaveProperty('weight_kg');
  expect(parseTracking(found.replace('"weight": 15', '"weight": null'), awb).weight_kg).toBe(15);
  expect(parseTracking(found.replaceAll('"weight": 15', '"weight": 0'), awb)).not.toHaveProperty('weight_kg');
});

it('keeps an offset the reply states', () => {
  const stated = found.replace('"2025-01-11T09:40:00"', '"2025-01-11T09:40:00+03:00"');
  expect(parseTracking(stated, awb)).toMatchObject({ last_update: '2025-01-11T09:40:00+03:00' });
});

it('reads the empty reply as not found and another waybill as indeterminate', async () => {
  await expect(track(() => new Response(null, { status: 204 })).result).rejects.toMatchObject({ kind: 'not_found' });
  expect(() => parseTracking(found, '421-00000011')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
});

it('rejects other numbers, challenge pages and malformed replies', async () => {
  await expect(track(() => new Response(found), '262-99999990').result).rejects.toMatchObject({ kind: 'invalid_input' });
  await expect(track(() => new Response('<html><body>Access denied</body></html>')).result).rejects.toMatchObject({ kind: 'challenge' });
  await expect(track(() => new Response('', { status: 403 })).result).rejects.toMatchObject({ kind: 'challenge' });
  await expect(track(() => new Response('{"number":')).result).rejects.toMatchObject({ kind: 'schema' });
  await expect(track(() => new Response('{"number":"421-12345675"}')).result).rejects.toMatchObject({ kind: 'schema' });
});
