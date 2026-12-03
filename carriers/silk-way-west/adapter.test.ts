import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';
import { checkWaybill } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
const waybill = fixture('waybill');
const updates = fixture('updates');
const missing = fixture('not-found');
const track = (replies: (() => Response)[], number = '501-99999990') => {
  const fetcher = vi.fn<typeof fetch>();
  for (const reply of replies) fetcher.mockImplementationOnce(async () => reply());
  return { fetcher, result: adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null }).track({ number }) };
};

it('confirms the waybill, then reads its status updates newest first on station clocks', async () => {
  const { fetcher, result } = track([() => new Response(waybill), () => new Response(updates)], '50199999990');
  await expect(result).resolves.toMatchObject({
    status: 'in_transit', provider_code: 'ARR', last_status_text: 'Arrived', last_update_local: '2025-01-10T06:40',
  });
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
    'https://sww.enxt.solutions/api/TrackAndTrace/501-99999990',
    'https://sww.enxt.solutions/api/Messages/GetFSUData?prefix=501&serial=99999990',
  ]);
  const { events } = await result;
  expect(events).toHaveLength(3);
  expect(events?.[1]).toEqual({
    description: 'Departed on flight 7L0000', provider_code: 'DEP', stage: 'in_transit', stage_source: 'carrier_map',
    location: 'GYD', local_time: '2025-01-10T02:15',
  });
});

it('reads ENXT’s 404 as not found and keeps other failures apart', async () => {
  const { fetcher, result } = track([() => new Response(missing, { status: 404 })]);
  await expect(result).rejects.toMatchObject({ kind: 'not_found' });
  expect(fetcher).toHaveBeenCalledOnce();
  expect(() => checkWaybill('{"status":404}', '99999990', 404)).toThrow(expect.objectContaining({ kind: 'schema' }));
  expect(() => checkWaybill(waybill, '00000011', 200)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  await expect(track([() => new Response(waybill), () => new Response(null, { status: 204 })]).result)
    .rejects.toMatchObject({ kind: 'indeterminate' });
});

it('rejects other numbers, challenge pages and malformed replies', async () => {
  await expect(track([() => new Response(waybill)], '421-99999990').result).rejects.toMatchObject({ kind: 'invalid_input' });
  await expect(track([() => new Response('<html><body>Checking your browser</body></html>')]).result).rejects.toMatchObject({ kind: 'challenge' });
  await expect(track([() => new Response('', { status: 403 })]).result).rejects.toMatchObject({ kind: 'challenge' });
  await expect(track([() => new Response('{"prefix":')]).result).rejects.toMatchObject({ kind: 'schema' });
  await expect(track([() => new Response(waybill), () => new Response('{"rows":[]}')]).result).rejects.toMatchObject({ kind: 'schema' });
});
