import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { delayedFetcher } from '../../core/testing/hang.js';
import { fakeBudgetClock } from '../../testing/budgetClock.js';
import { viewerText } from '../../testing/viewerText.js';
import { createTracker } from '../../facade/index.js';
import { adapter, ANDESMAR_HISTORY, ANDESMAR_PAGE, ANDESMAR_SEARCH, AndesmarTracker } from './adapter.js';
import { normalizeAndesmarGuide, parseAndesmar, readAndesmarGuide, readAndesmarHistory } from './parser.js';
import { andesmarStage, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

// The guide Andesmar's API documentation gives. The fixtures are its replies, with the recipient,
// the invoice, the customer's reference and the history's street and phone replaced; the missing
// reply is a made-up guide's.
const GUIDE = 'R-5308-2371963';
const GUIDE_TEXT = '5308-2371963-R';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
const json = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
// Answers the search and the history by their address.
const routed = (search: () => Response, history: () => Response) => vi.fn<typeof fetch>().mockImplementation(async (url) =>
  (String(url) === ANDESMAR_HISTORY ? history() : search()));
const sample = () => routed(() => json(fixture('search-delivered')), () => json(fixture('history-delivered')));
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const guideRow = () => readAndesmarGuide(fixture('search-delivered'), normalizeAndesmarGuide(GUIDE));
const wrapped = (table: unknown[]) => JSON.stringify({ d: JSON.stringify({ Table: table }) });

describe('Andesmar Cargas HTTP adapter', () => {
  it('asks the guide search, then the history, as the tracking page does', async () => {
    const fetcher = sample();
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new AndesmarTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' r 5308 2371963 ', { budgetMs: 1000.5 }))
      .resolves.toMatchObject({ current_stage: 'delivered' });
    expect(fetcher.mock.calls.map(([url, init]) => [String(url), init?.body])).toEqual([
      [ANDESMAR_SEARCH, `{'cb':'','nroGuia':'${GUIDE_TEXT}','nroRemito':'','nroOrdenRetiro':'','nroCliente':'','usuarioWebId':'','nroSeguimiento':'','codCliente':''}`],
      [ANDESMAR_HISTORY, "{'TipoGuia':'R','NroGuia':2371963,'NroSucursal':5308}"],
    ]);
    for (const [, init] of fetcher.mock.calls) {
      expect(init).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal),
        headers: { 'Content-Type': 'application/json', Referer: ANDESMAR_PAGE, 'User-Agent': 'SyntheticHost/1.0' } });
    }
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'andesmar-cargas', step: 'direct', outcome: 'ok' }));
  });

  it('reads the guide\'s current state and its history, newest first, on their wall clocks', () => {
    const result = parseAndesmar(guideRow(), readAndesmarHistory(fixture('history-delivered'), guideRow().id));
    expect(result).toMatchObject({
      status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map', last_status_text: 'Entregada',
      last_update: null, last_update_local: '2026-03-12T14:14:44', expected_delivery: null, service_name: 'EXPRESS RTO CONFORMADO',
      receiver_name: 'Sample Recipient', receiver_address: 'El Jagüel, BUENOS AIRES',
    });
    expect(viewerText(result)).not.toContain('Sample Recipient');
    expect(result).not.toHaveProperty('summary_only');
    expect(result.events!.map((event) => [event.local_time, event.provider_code, event.description, event.stage])).toEqual([
      ['2026-03-12T14:14:44', '1', 'El envío fue entregado', 'delivered'],
      ['2026-03-12T07:44:10', '8', 'En el día de hoy visitaremos tu domicilio', 'out_for_delivery'],
      ['2026-03-11T17:42:57', '7', 'En sucursal a cargo de la entrega', 'in_transit'],
      ['2026-03-11T17:42:42', '4', 'En sucursal encargada del despacho', 'accepted'],
    ]);
    expect(result.events!.every((event) => event.location === 'El Jagüel, BUENOS AIRES' && !('time' in event))).toBe(true);
    // Nothing of the invoice, the street or the phone is read.
    expect(JSON.stringify(result)).not.toMatch(/Calle Ejemplo|0000-0000|B-0000/);
  });

  it('reads a guide written with its letter first or last, with or without separators', () => {
    for (const raw of [GUIDE, GUIDE_TEXT, 'R53082371963', '5308 2371963 r']) {
      expect(normalizeAndesmarGuide(raw)).toEqual({ branch: '5308', number: '2371963', letter: 'R' });
    }
    // The search's spelling is what the history gets, whatever zeros the input carries.
    expect(readAndesmarGuide(fixture('search-delivered'), normalizeAndesmarGuide('R-5308-0002371963')).guide)
      .toEqual({ branch: '5308', number: '2371963', letter: 'R' });
  });

  it('keeps a failed search inconclusive, since a guide it does not hold gets ASP.NET\'s generic failure', async () => {
    await expect(carrier(routed(() => json(fixture('missing'), 500), () => json(fixture('history-delivered')))).track({ number: 'R-5308-1' }))
      .rejects.toMatchObject({ name: 'IndeterminateError', kind: 'indeterminate', reason: 'portal_not_found' });
    // Another failure is an outage.
    await expect(carrier(routed(() => json('<html>Server Error</html>', 500), () => json(''))).track({ number: GUIDE }))
      .rejects.toMatchObject({ kind: 'transport' });
    // An empty search is the page's "La Guía no existe", no proof either.
    expect(() => readAndesmarGuide(wrapped([]), normalizeAndesmarGuide(GUIDE))).toThrow(expect.objectContaining({ reason: 'portal_not_found' }));
  });

  it('shows a state that opens with the delay notice as the page does, en viaje', () => {
    const row = JSON.parse(JSON.parse(fixture('search-delivered')).d as string).Table[0] as Record<string, unknown>;
    const delayed = { ...row, EstadoActual: 'Nuestro servicio actual se encuentra con algunas demoras. <b>Disculpe las molestias</b>' };
    const guide = readAndesmarGuide(wrapped([delayed]), normalizeAndesmarGuide(GUIDE));
    expect(parseAndesmar(guide, [])).toMatchObject({ current_stage: 'in_transit', last_status_text: 'En viaje', summary_only: true });
  });

  it('shows the guide\'s state alone when its history service fails as the page shows it', async () => {
    const result = await carrier(routed(() => json(fixture('search-delivered')), () => json(fixture('missing'), 500))).track({ number: GUIDE });
    expect(result).toMatchObject({ current_stage: 'delivered', last_status_text: 'Entregada', last_update_local: '2026-03-11T17:42:57',
      summary_only: true, events: [] });
  });

  it('tells another guide, another guide\'s history, a refusal and a changed reply apart', async () => {
    expect(() => readAndesmarGuide(fixture('search-delivered'), normalizeAndesmarGuide('R-5308-2371964')))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => readAndesmarHistory(fixture('history-delivered'), 1)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => readAndesmarGuide('{"d":"not json"}', normalizeAndesmarGuide(GUIDE))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => readAndesmarGuide('<html></html>', normalizeAndesmarGuide(GUIDE))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => readAndesmarHistory(fixture('history-delivered').replace('2026-03-12T14:14:44', 'yesterday'), guideRow().id))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    await expect(carrier(routed(() => json('', 429), () => json(''))).track({ number: GUIDE })).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(carrier(routed(() => json('', 403), () => json(''))).track({ number: GUIDE })).rejects.toMatchObject({ name: 'ChallengeError' });
    await expect(carrier(routed(() => new Response('', { status: 302, headers: { Location: '/' } }), () => json(''))).track({ number: GUIDE }))
      .rejects.toMatchObject({ kind: 'transport' });
  });

  it('refuses a number that is no guide without a request', async () => {
    const fetcher = sample();
    for (const number of ['', '2371963', 'R-530', '100000000000001', 'RR-5308-2371963']) {
      await expect(carrier(fetcher).track({ number })).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('tries a read that hangs once more, and ends inside the budget', async () => {
    fakeBudgetClock();
    const recovered = delayedFetcher([{ afterMs: Infinity }, { afterMs: 50, reply: () => json(fixture('search-delivered')) },
      { afterMs: 10, reply: () => json(fixture('history-delivered')) }]);
    const answered = carrier(recovered.fetcher).track({ number: GUIDE }, { budgetMs: 400 });
    await vi.advanceTimersByTimeAsync(260);
    await expect(answered).resolves.toMatchObject({ current_stage: 'delivered', last_update_local: '2026-03-12T14:14:44' });
    // Half of the budget, then the retry within the rest.
    expect(recovered.ended).toEqual([200, 250, 260]);
    const started = performance.now();
    const hanging = delayedFetcher([{ afterMs: Infinity }, { afterMs: Infinity }]);
    const spent = expect(carrier(hanging.fetcher).track({ number: GUIDE }, { budgetMs: 120 })).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(120);
    await spent;
    expect(hanging.fetcher).toHaveBeenCalledTimes(2);
    expect(hanging.ended.map((at) => at - started)).toEqual([60, 120]);
  });

  it('routes a guide the caller names Andesmar\'s to the adapter, and dates its history on Argentina\'s clock', async () => {
    const fetcher = sample();
    const tracker = createTracker({ fetcher, providers: [], env: {} });
    const answer = await tracker.track({ number: GUIDE, carrier: 'andesmar-cargas' }, { budgetMs: 3000 });
    expect(answer).toMatchObject({ carrier: 'andesmar-cargas', source: 'andesmar-cargas', result: { current_stage: 'delivered' } });
    expect(answer.result.events[0]).toMatchObject({ local_time: '2026-03-12T14:14:44', time: '2026-03-12T14:14:44-03:00' });
    expect(detectCarrierMatch(GUIDE).carrier).not.toBe('andesmar-cargas');
  });

  it('reads a guide from a tracking page address that names it', () => {
    expect(parseTrackingInput(`https://andesmarcargas.com/seguimiento?numero=${GUIDE_TEXT}&tipo=guia`))
      .toMatchObject({ carrier: 'andesmar-cargas' });
    expect(normalizeAndesmarGuide(parseTrackingInput(`https://andesmarcargas.com/seguimiento?tipo=guia&numero=${GUIDE_TEXT}`).trackingNumber))
      .toEqual({ branch: '5308', number: '2371963', letter: 'R' });
  });
});

describe('Andesmar Cargas status vocabulary', () => {
  it('records every status the map knows with the stage it gives', () => {
    for (const entry of statuses.entries as { code?: string; wording: string; stage: string }[]) {
      expect(statusMap.stage(entry.code ?? null, entry.wording), entry.wording).toBe(entry.stage);
      expect(andesmarStage(entry.code ?? '', entry.wording), entry.wording).toEqual({ stage: entry.stage, source: 'carrier_map' });
    }
    expect(statusMapAnswer({ carrier: 'andesmar-cargas', providerCode: '8', description: 'En el día de hoy visitaremos tu domicilio' }))
      .toEqual({ kind: 'mapped', stage: 'out_for_delivery' });
  });
});
