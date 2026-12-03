import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';
import { MOVICARGA_SEARCH_KEY, movicargaToken, normalizeMovicargaNumber, parseMovicarga } from './parser.js';

// The synthetic found parcel, and the invented number whose real reply not-found.txt keeps.
const FOUND = 'TEST0000000001';
const INVENTED = 'ZZ0000000001';
const SEARCH = 'https://tracking-ca.fareye.co/app/rest/get_universal_tracking_url';
const STATUSES = 'https://tracking-ca.fareye.co/app/rest/get_last_mile_and_status_details';

type Statuses = Record<string, unknown> & { processStatusLogDomainList: { processStatusLogDto: Record<string, unknown>[] }[] };
const read = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = () => JSON.parse(read('found.json')) as Statuses;
const logsOf = (reply: Statuses) => reply.processStatusLogDomainList[0]!.processStatusLogDto;
const withLogs = (reply: Statuses, logs: Record<string, unknown>[]) => ({ ...reply, processStatusLogDomainList: [{ ...reply.processStatusLogDomainList[0], processStatusLogDto: logs }] });
const text = (body: string, init: ResponseInit = {}) => new Response(body, { ...init, headers: { 'Content-Type': 'text/plain' } });
const json = (body: unknown, init: ResponseInit = {}) => new Response(JSON.stringify(body), { ...init, headers: { 'Content-Type': 'application/json' } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
// The search's reply, then the statuses' reply, for any further call.
const replies = (search: () => Response, after: () => Response = () => json(found())) =>
  vi.fn<typeof fetch>().mockImplementation(async (url) => (String(url).startsWith(SEARCH) ? search() : after()));

describe('Movicarga numbers', () => {
  it('takes letters, digits and hyphens with a digit, in capitals', () => {
    expect(normalizeMovicargaNumber(' test 0000000001 ')).toBe(FOUND);
    expect(normalizeMovicargaNumber('mc-1234')).toBe('MC-1234');
    for (const other of ['', 'ABC', 'ABCDEFGH', 'TEST/0001', 'X'.repeat(40) + '1']) {
      expect(() => normalizeMovicargaNumber(other), other).toThrow('letters, digits and hyphens');
    }
  });
});

describe('Movicarga tracking adapter', () => {
  it("searches the number with Movicarga's key, as its button's page does, then reads the statuses of the first page", async () => {
    const fetcher = replies(() => text(read('search.txt')));
    await expect(carrier(fetcher).track({ number: 'test0000000001' })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(2);
    const [search, searchInit] = fetcher.mock.calls[0]!;
    expect(String(search)).toBe(`${SEARCH}?encodedString=${encodeURIComponent(MOVICARGA_SEARCH_KEY)}&param1=${FOUND}&settingType=BASIC`);
    expect(searchInit).toMatchObject({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal) });
    const token = movicargaToken(read('search.txt'));
    expect(atob(token)).toContain(', es,');
    expect(String(fetcher.mock.calls[1]![0])).toBe(`${STATUSES}?url=${encodeURIComponent(token)}&isReturn=false&isMultiShipment=false&universalTracking=true`);
    expect(carrier(fetcher)).toMatchObject({ id: 'movicarga', recordsSteps: true, steps: ['direct', 'retry'] });
  });

  it("reads the search's NO URL FOUND as not found, without a second request, and recognizes accordingly", async () => {
    const fetcher = replies(() => text(read('not-found.txt')));
    await expect(carrier(fetcher).track({ number: INVENTED })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    await expect(carrier(fetcher).recognize!(INVENTED)).resolves.toEqual({ known: false });
    await expect(carrier(replies(() => text(read('search.txt')))).recognize!(FOUND)).resolves.toMatchObject({ known: true });
    const unasked = replies(() => text(read('search.txt')));
    await expect(carrier(unasked).recognize!('ABC')).resolves.toEqual({ known: false });
    await expect(carrier(unasked).track({ number: 'ABC' })).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(unasked).not.toHaveBeenCalled();
  });

  it('keeps refusals, block pages, error replies and redirects apart from a missing parcel', async () => {
    const answer = async (search: () => Response, after?: () => Response) => carrier(replies(search, after))
      .track({ number: FOUND }, { budgetMs: 2000 }).catch((error: unknown) => error);
    const html = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'text/html' } });
    const listed = () => text(read('search.txt'));
    expect(await answer(() => html('<html><title>403 Forbidden</title></html>', 403))).toMatchObject({ kind: 'challenge' });
    expect(await answer(() => html('<html><title>Just a moment...</title><script>_cf_chl_opt={}</script></html>'))).toMatchObject({ kind: 'challenge' });
    expect(await answer(() => html('<html><body>FarEye</body></html>'))).toMatchObject({ kind: 'schema' });
    expect(await answer(() => text('[https://tracking.fareye.co/universal-tracking?c3ludGhldGljIE1vdmljYXJnYQ==#/]'))).toMatchObject({ kind: 'schema' });
    expect(await answer(() => text(''))).toMatchObject({ kind: 'schema' });
    expect(await answer(() => text('Too Many Requests', { status: 429 }))).toMatchObject({ kind: 'rate_limited' });
    expect(await answer(() => text('Service Unavailable', { status: 503 }))).toMatchObject({ kind: 'maintenance' });
    expect(await answer(() => new Response(null, { status: 302, headers: { Location: 'https://www.fareye.com/' } }))).toMatchObject({ kind: 'transport' });
    expect(await answer(listed, () => new Response(null, { status: 400 }))).toMatchObject({ kind: 'indeterminate' });
    expect(await answer(listed, () => new Response('{', { headers: { 'Content-Type': 'application/json' } }))).toMatchObject({ kind: 'schema' });
  });
});

describe('Movicarga replies', () => {
  it('reads the statuses newest first on their UTC clock, staged by the shared wording rules', () => {
    const result = parseMovicarga(found(), FOUND);
    expect(result.events!.map(({ time, description, stage }) => [time, description, stage])).toEqual([
      ['2026-03-03T19:47:31Z', 'Entregado', 'delivered'],
      ['2026-03-03T14:02:09Z', 'En ruta de entrega', 'out_for_delivery'],
      ['2026-03-03T13:05:40Z', 'Asignado al repartidor', undefined],
      ['2026-03-02T22:41:12Z', 'Recibido en almacén', 'in_transit'],
      ['2026-03-02T15:10:00Z', 'Pedido confirmado', undefined],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'wording:language',
      last_status_text: 'Entregado', last_update: '2026-03-03T19:47:31Z', expected_delivery: null });
    expect(result.events!.every((event) => !event.local_time)).toBe(true);
  });

  it("keeps only the tracked job's statuses, rejects another parcel's, and leaves a parcel without statuses open", () => {
    const reply = found();
    const pickup = { referenceNumber: [FOUND], processStatusLogDto: logsOf(reply).map((log) => ({ ...log, processMasterId: 99, status: 'Recolectado' })) };
    const both = { ...reply, processStatusLogDomainList: [...reply.processStatusLogDomainList, pickup] };
    expect(parseMovicarga(both, FOUND).events).toHaveLength(5);
    expect(() => parseMovicarga(reply, INVENTED)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseMovicarga(withLogs(reply, []), FOUND)).toThrow(expect.objectContaining({ name: 'NoHistoryError', kind: 'indeterminate' }));
    expect(() => parseMovicarga({ ...reply, processStatusLogDomainList: null }, FOUND)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('refuses statuses it cannot read', () => {
    const reply = found();
    expect(() => parseMovicarga([], FOUND)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseMovicarga({ ...reply, processStatusLogDomainList: {} }, FOUND)).toThrow(expect.objectContaining({ kind: 'schema' }));
    for (const broken of [{ statusClientTime: '2026-03-03 24:00:00' }, { statusClientTime: null }, { status: '' }, { referenceNumber: null }]) {
      expect(() => parseMovicarga(withLogs(reply, [{ ...logsOf(reply)[0], ...broken }]), FOUND), JSON.stringify(broken))
        .toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });
});
