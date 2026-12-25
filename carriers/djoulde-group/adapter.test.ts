import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { trackingNumberForLink } from '../../core/catalog/index.js';
import { adapter, ANON_KEY, DjouldeTracker, parseDjouldeReplies } from './adapter.js';
import { djouldeNumber } from './number.js';

// A made-up number, and the project's answer for a number it holds no parcel under, as it gave it.
const UNKNOWN = 'DJG-2020-00000001';
const NOT_FOUND = '[]';
// Synthetic found replies in the shapes the tracking page reads: the parcel's row, then its status changes.
const INFO = [{ tracking_number: UNKNOWN, status: 'En transit', created_at: '2026-11-10T15:20:11.123456+00:00', direction: 'canada_to_guinea',
  actual_departure_date: '2026-11-14', estimated_delivery_date: '2026-11-28' }];
const HISTORY = [
  { new_status: 'Embarqué', changed_at: '2026-11-14T13:02:45.5+00:00' },
  { new_status: 'En transit', changed_at: '2026-11-15T09:00:00+00:00' },
];
const RPC = 'https://qfaylipfqfixrugdgkcx.supabase.co/rest/v1/rpc/';
const reply = (body: unknown, init: ResponseInit = {}) => new Response(typeof body === 'string' ? body : JSON.stringify(body),
  { status: 200, headers: { 'Content-Type': 'application/json' }, ...init });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Djoulde Group', () => {
  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['Djoulde Group', 'DjouldeGroup']) expect(carrierIdFromName(name), name).toBe('djoulde-group');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('djoulde-group');
  });

  it('asks the parcel function as the tracking page does, and reads an empty list as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(NOT_FOUND));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(String(fetcher.mock.calls[0]![0])).toBe(`${RPC}get_public_tracking_info`);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'POST', body: JSON.stringify({ p_tracking_number: UNKNOWN }), redirect: 'manual',
      headers: { apikey: ANON_KEY, Authorization: `Bearer ${ANON_KEY}`, Origin: 'https://www.trackingdjouldegroup.com',
        Referer: `https://www.trackingdjouldegroup.com/track?q=${UNKNOWN}` } });
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('reads a parcel’s changes newest first, with its registration, destination and estimate', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url) => reply(String(url).endsWith('get_public_tracking_info') ? INFO : HISTORY));
    const result = await new DjouldeTracker({ fetcher }).fetch(UNKNOWN, { budgetMs: 5000 });
    expect(String(fetcher.mock.calls[1]![0])).toBe(`${RPC}get_public_status_history`);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', provider_code: 'En transit', last_status_text: 'En transit',
      last_update: '2026-11-15T09:00:00Z', expected_delivery: '2026-11-28', destination_country: 'GN' });
    expect(result.events!.map((event) => [event.time, event.description, event.stage])).toEqual([
      ['2026-11-15T09:00:00Z', 'En transit', 'in_transit'],
      ['2026-11-14T13:02:45.500Z', 'Embarqué', 'in_transit'],
      ['2026-11-10T15:20:11.123Z', 'Créé', 'accepted'],
    ]);
  });

  it('keeps a recorded registration once, drops repeated changes and the estimate of a delivered parcel', () => {
    const history = [...HISTORY, HISTORY[1], { new_status: 'Créé', changed_at: '2026-11-10T15:21:00+00:00' },
      { new_status: 'Livré', changed_at: '2026-11-27T11:30:00-05:00' }];
    const result = parseDjouldeReplies([{ ...INFO[0], status: 'Livré', direction: 'guinea_to_canada' }], history, UNKNOWN);
    expect(result.events!.map((event) => event.description)).toEqual(['Livré', 'En transit', 'Embarqué', 'Créé']);
    expect(result).toMatchObject({ status: 'delivered', expected_delivery: null, destination_country: 'CA', last_update: '2026-11-27T11:30:00-05:00' });
  });

  it('gives the estimate neither for a parcel that waits at the office or was cancelled nor once a change has passed it', () => {
    const expected = (status: string, changed_at: string, direction = 'canada_to_guinea') =>
      parseDjouldeReplies([{ ...INFO[0], status, direction }], [...HISTORY, { new_status: status, changed_at }], UNKNOWN).expected_delivery;
    expect(expected('En livraison', '2026-11-28T09:00:00+00:00')).toBe('2026-11-28');
    expect(expected('En livraison', '2026-11-29T01:00:00+00:00')).toBeNull();
    // In Canada it is still the evening before.
    expect(expected('En livraison', '2026-11-29T01:00:00+00:00', 'guinea_to_canada')).toBe('2026-11-28');
    for (const settled of ['Disponible pour retrait', 'Annulé']) expect(expected(settled, '2026-11-26T09:00:00+00:00'), settled).toBeNull();
  });

  it('never reads a failure, another parcel or a malformed reply as not found', async () => {
    const read = (info: unknown, history: unknown = HISTORY) => () => parseDjouldeReplies(info, history, UNKNOWN);
    expect(read([{ ...INFO[0], tracking_number: 'DJG-2020-00000002' }])).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read([INFO[0], INFO[0]])).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read([{ ...INFO[0], created_at: '2026-11-10 15:20:11' }])).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read([{ ...INFO[0], estimated_delivery_date: '2026-02-30' }])).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(INFO, [{ new_status: '', changed_at: '2026-11-15T09:00:00+00:00' }])).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(INFO, { data: [] })).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('error')).toThrow(expect.objectContaining({ kind: 'schema' }));
    for (const [response, kind] of [[reply('{"message":"Invalid API key"}', { status: 401 }), 'transport'],
      [reply('{"code":"PGRST202"}', { status: 404 }), 'transport'], [reply('<html>error</html>'), 'schema'],
      [new Response('<html>Just a moment</html>', { status: 403, headers: { 'cf-mitigated': 'challenge' } }), 'challenge'],
      [reply('{}', { status: 429, headers: { 'Retry-After': '30' } }), 'rate_limited']] as const) {
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => response.clone());
      await expect(new DjouldeTracker({ fetcher }).fetch(UNKNOWN, { budgetMs: 5000 }), kind).rejects.toMatchObject({ kind });
    }
  });

  it('sends nothing for a number the page would not ask for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['', 'DJG-2026-123', 'DJG-2026-123456', 'DJG-26-12345678', 'XJG-2026-12345678', `${UNKNOWN},${UNKNOWN}`]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
    expect(djouldeNumber('djg-2026-1234')).toBe('DJG-2026-1234');
  });

  it('gives a number stored without its hyphens back its hyphens, for the lookup and the link', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(NOT_FOUND));
    await expect(adapter(environment(fetcher)).track({ number: 'DJG202000000001' })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher.mock.calls[0]![1]!.body).toBe(JSON.stringify({ p_tracking_number: UNKNOWN }));
    expect(trackingNumberForLink('djoulde-group', 'DJG202000000001')).toBe(UNKNOWN);
    expect(trackingNumberForLink('djoulde-group', 'djg-2026-1234')).toBe('DJG-2026-1234');
  });
});
