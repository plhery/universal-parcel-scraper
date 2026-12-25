import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { CARRIERS } from '../../core/catalog/index.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { UpstreamNetworkError } from '../../core/errors/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter, MELHOR_ENVIO_QUERY, MELHOR_RASTREIO_API, MelhorEnvioTracker } from './adapter.js';
import { melhorEnvioRequestNumber } from './number.js';
import { parseMelhorEnvio } from './parser.js';
import { MELHOR_ENVIO_FLAGS, melhorEnvioStage, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

// An invented code of Melhor Envio's layout, and another one Melhor Rastreio holds nothing for.
const CODE = 'ME26QK7XZM1BR';
const UNKNOWN = 'ME26ZZ0ZZZ0BR';

const text = (name: string) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
type Parcel = Record<string, unknown> & { trackers: Record<string, unknown>[]; trackingEvents: Record<string, unknown>[] };
const changed = (edit: (parcel: Parcel) => void, name = 'delivered') => {
  const body = JSON.parse(text(name)) as { data: { result: Parcel } };
  edit(body.data.result);
  return JSON.stringify(body);
};
const json = (body: unknown, init: ResponseInit = {}) => new Response(typeof body === 'string' ? body : JSON.stringify(body),
  { ...init, headers: { 'Content-Type': 'application/json', ...init.headers } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const answering = (answer: () => Response) => vi.fn<typeof fetch>().mockImplementation(async () => answer());
const CHALLENGE = '<!DOCTYPE html><html><head><title>Just a moment...</title></head><body><script>window._cf_chl_opt={}</script></body></html>';
const event = (time: string, description: string, code: string, location: string, stage: string) => ({ time, description,
  provider_code: code, location, stage, stage_source: 'carrier_map' });

describe('Melhor Envio HTTP adapter', () => {
  it('sends the tracker\'s query for the one code to Melhor Rastreio, through the supplied transport', async () => {
    const fetcher = answering(() => json(text('delivered')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new MelhorEnvioTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' me26-qk7x zm1br ', { budgetMs: 1000.5 }))
      .resolves.toMatchObject({ current_stage: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [[url, init]] = fetcher.mock.calls as [[string, RequestInit]];
    expect(String(url)).toBe(MELHOR_RASTREIO_API);
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal), headers: {
      Accept: 'application/json', 'Content-Type': 'application/json', Origin: 'https://melhorrastreio.com.br',
      Referer: 'https://melhorrastreio.com.br/', 'User-Agent': 'SyntheticHost/1.0' } });
    expect(JSON.parse(String(init.body))).toEqual({ operationName: 'searchParcel', query: MELHOR_ENVIO_QUERY,
      variables: { tracker: { trackingCode: CODE, type: 'melhorenvio' } } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'melhor-envio', step: 'direct', outcome: 'ok' }));
    expect(recorder.lookup).toHaveBeenCalledTimes(1);
  });

  it('reads a delivered history newest first, keeping the copy of the event that added the parcel once', () => {
    expect(parseMelhorEnvio(text('delivered'), CODE)).toEqual({
      status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Seu pacote foi entregue', last_update: '2026-12-07T15:28:02Z', expected_delivery: null,
      delivered_at: '2026-12-07T15:28:02Z', delivery_carrier: 'jadlog',
      events: [
        event('2026-12-07T15:28:02Z', 'Seu pacote foi entregue', 'DELIVERED', 'CO RIBEIRAO PRETO 01', 'delivered'),
        event('2026-12-07T11:46:19Z', 'Seu pacote saiu para entrega', 'ONROUTE', 'CO RIBEIRAO PRETO 01', 'out_for_delivery'),
        event('2026-12-05T18:03:27Z', 'A entrega não pode ser efetuada: O carteiro não foi atendido no local da entrega', 'ROUTEWARNING',
          'CO RIBEIRAO PRETO 01', 'failed_attempt'),
        event('2026-12-05T10:12:44Z', 'Seu pacote saiu para entrega', 'ONROUTE', 'CO RIBEIRAO PRETO 01', 'out_for_delivery'),
        event('2026-12-04T19:55:00Z', 'Seu pacote chegou na transportadora', 'POSTED', 'CO RIBEIRAO PRETO 01', 'in_transit'),
        event('2026-12-04T03:37:50Z', 'Seu pacote está em movimentação', 'POSTED', 'CO CAMPINAS 02', 'in_transit'),
        event('2026-12-03T22:14:09Z', 'Seu pacote chegou na transportadora', 'POSTED', 'CO CAMPINAS 02', 'in_transit'),
        event('2026-12-03T09:02:31Z', 'CTe do pacote emitido', 'POSTED', 'LJ SOROCABA 01', 'accepted'),
        event('2026-12-02T18:41:12Z', 'Seu pacote foi coletado pela transportadora', 'POSTING', 'CO SOROCABA 01', 'accepted'),
        event('2026-12-02T15:20:05Z', 'Seu pacote foi recebido no Ponto', 'POSTING', 'LJ SOROCABA 01', 'accepted'),
        event('2026-12-01T13:10:42Z', 'Adicionado no sistema', 'ADDED', 'LJ SOROCABA 01', 'registered'),
      ],
    });
  });

  it('names the one courier whose tracker follows the parcel', () => {
    const courier = (...types: unknown[]) => parseMelhorEnvio(changed((parcel) => {
      parcel.trackers = types.map((type) => ({ type, trackingCode: CODE }));
    }), CODE).delivery_carrier;
    expect(courier('loggi')).toBe('loggi');
    expect(courier('jet', 'melhorenvio')).toBe('j-and-t-br');
    expect(courier('correios', 'correios')).toBe('correios-br');
    // Two couriers, a tracker the script does not name, alone or beside a known one, and Melhor Envio's own name none.
    for (const types of [['loggi', 'jadlog'], ['loggi', 'unknown'], ['unknown'], ['toString'], ['melhorenvio'], [null]]) expect(courier(...types), String(types)).toBeUndefined();
  });

  it('keeps the estimated day while the parcel travels, and reads a parcel only labelled as registered', () => {
    expect(parseMelhorEnvio(text('in-transit'), CODE)).toMatchObject({ status: 'in_transit', current_stage: 'in_transit',
      last_status_text: 'Seu pacote está em movimentação', last_update: '2026-12-04T03:37:50Z', expected_delivery: '2026-12-10' });
    const added = parseMelhorEnvio(text('added'), CODE);
    expect(added).toMatchObject({ current_stage: 'registered', last_status_text: 'Adicionado no sistema', expected_delivery: null });
    expect(added.events).toEqual([event('2026-12-01T13:10:42Z', 'Adicionado no sistema', 'ADDED', 'LJ SOROCABA 01', 'registered')]);
    expect(parseMelhorEnvio(changed((parcel) => { parcel.estimatedDelivery = '2026-12-10T03:00:00.000Z'; }, 'in-transit'), CODE))
      .toMatchObject({ expected_delivery: null });
    expect(parseMelhorEnvio(changed((parcel) => { parcel.store = { name: 'Loja Sintética' }; }), CODE))
      .toMatchObject({ sender_name: 'Loja Sintética' });
  });

  it('keeps a parcel in transit when the courier collects it from the distribution centre it was brought to', () => {
    const waiting = (...later: [string, string][]) => parseMelhorEnvio(changed((parcel) => {
      parcel.lastStatus = 'POSTING';
      parcel.trackingEvents = [...later, ['17:00', 'Pacote aguardando retirada pela transportadora'], ['16:30', 'Seu pacote entrou no Centro de Distribuição'],
        ['14:00', 'Seu pacote está indo para o Centro de distribuição'], ['11:00', 'Seu pacote foi recebido no Ponto']]
        .map(([clock, title]) => ({ ...parcel.trackingEvents[0], createdAt: `2026-12-02T${clock}:00.000Z`, flag: 'POSTING', title, description: '', location: null }));
    }, 'in-transit'), CODE);
    expect(waiting()).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Pacote aguardando retirada pela transportadora' });
    const collected = waiting(['20:00', 'Seu pacote foi coletado pela transportadora']);
    expect(collected).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Seu pacote foi coletado pela transportadora' });
    expect(collected.events!.map(({ stage }) => stage)).toEqual(['in_transit', undefined, 'in_transit', 'in_transit', 'accepted']);
  });

  it('keeps the stage before a notice or a correction, and the parcel\'s last flag when no event is staged', () => {
    const noticed = parseMelhorEnvio(changed((parcel) => {
      parcel.trackingEvents.unshift({ ...parcel.trackingEvents[0], createdAt: '2026-12-08T09:00:00.000Z', flag: 'INFO',
        title: 'A informação anterior pode ser desconsiderada', description: '', location: null });
    }), CODE);
    expect(noticed).toMatchObject({ current_stage: 'delivered', last_status_text: 'A informação anterior pode ser desconsiderada',
      last_update: '2026-12-08T09:00:00Z', delivered_at: '2026-12-07T15:28:02Z' });
    expect(noticed.events![0]).toEqual({ time: '2026-12-08T09:00:00Z', description: 'A informação anterior pode ser desconsiderada',
      provider_code: 'INFO' });
    const unstaged = parseMelhorEnvio(changed((parcel) => {
      parcel.lastStatus = 'RETURNED';
      parcel.trackingEvents = [{ ...parcel.trackingEvents[0], flag: 'BADMOVEMENT', title: 'Este evento não está traduzido' }];
    }), CODE);
    expect(unstaged).toMatchObject({ status: 'exception', current_stage: 'returned', expected_delivery: null });
    expect(unstaged).not.toHaveProperty('delivered_at');
    const unknown = parseMelhorEnvio(changed((parcel) => {
      parcel.lastStatus = 'MOVEMENT';
      parcel.trackingEvents = [{ ...parcel.trackingEvents[0], flag: 'XYZZY', title: 'Xyzzy' }];
    }), CODE);
    expect(unknown).toMatchObject({ status: 'unknown', last_status_text: 'Xyzzy' });
    expect(unknown).not.toHaveProperty('current_stage');
  });

  it('reads a parcel going back as returned once its sender has it', () => {
    const result = parseMelhorEnvio(changed((parcel) => {
      const event = (day: string, flag: string, title: string) => ({ ...parcel.trackingEvents[0], createdAt: `2026-12-${day}T09:00:00.000Z`, flag, title, description: '' });
      parcel.trackingEvents.unshift(event('10', 'RETURNED', 'Pacote entregue ao remetente'), event('09', 'REVERSE', 'Seu pacote foi devolvido aos Correios'),
        event('08', 'REVERSE', 'Pacote recusado'));
    }), CODE);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'returned' });
    expect(result.events!.slice(0, 3).map(({ stage, return_state }) => [stage, return_state])).toEqual([
      ['returned', undefined], ['exception', 'under_way'], ['exception', undefined]]);
  });

  it('keeps a hundred events of a longer history', () => {
    const result = parseMelhorEnvio(changed((parcel) => {
      const first = parcel.trackingEvents[0]!;
      parcel.trackingEvents = Array.from({ length: 150 }, (_, index) => ({ ...first, flag: 'MOVEMENT', title: 'Seu pacote está em movimentação',
        createdAt: new Date(Date.UTC(2026, 11, 1) + index * 60_000).toISOString() }));
    }), CODE);
    expect(result.events).toHaveLength(100);
    expect(result).toMatchObject({ history_truncated: true, last_update: '2026-12-01T02:29:00Z' });
  });

  it('reads only the parcel listing a tracker under the whole code', () => {
    expect(() => parseMelhorEnvio(text('delivered'), 'ME26QK7XZM2BR')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseMelhorEnvio(changed((parcel) => { parcel.trackers = []; }), CODE)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(parseMelhorEnvio(changed((parcel) => { parcel.trackers.unshift({ type: 'correios', trackingCode: 'ZZ000000000BR' }); }), CODE))
      .toMatchObject({ current_stage: 'delivered' });
    expect(() => parseMelhorEnvio(changed((parcel) => { parcel.trackingEvents = []; }), CODE))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
  });

  it('reads a null parcel as not found, and a refused query or a changed reply as a schema change', async () => {
    expect(() => parseMelhorEnvio(text('unknown'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    await expect(carrier(answering(() => json(text('unknown')))).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
    expect(() => parseMelhorEnvio(text('refused-query'), CODE)).toThrow(expect.objectContaining({ kind: 'schema' }));
    await expect(carrier(answering(() => json(text('refused-query'), { status: 400 }))).track({ number: CODE }))
      .rejects.toMatchObject({ kind: 'schema', status: 400 });
    for (const body of ['{}', '[]', 'null', '{"data":{}}', '{"data":{"result":[]}}', '{"data":{"result":{}}}']) {
      expect(() => parseMelhorEnvio(body, CODE), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    const edits: [string, (parcel: Parcel) => void][] = [
      ['time', (parcel) => { parcel.trackingEvents[0]!.createdAt = '2026-12-07 15:28:02'; }],
      ['offset', (parcel) => { parcel.trackingEvents[0]!.createdAt = '2026-12-07T15:28:02-03:00'; }],
      ['number time', (parcel) => { parcel.trackingEvents[0]!.createdAt = 1765121282000; }],
      ['flag', (parcel) => { parcel.trackingEvents[0]!.flag = 'delivered!'; }],
      ['title', (parcel) => { parcel.trackingEvents[0]!.title = ''; }],
      ['location', (parcel) => { parcel.trackingEvents[0]!.location = 'CO RIBEIRAO PRETO 01'; }],
      ['events', (parcel) => { parcel.trackingEvents = 'none' as never; }],
      ['oversized', (parcel) => { parcel.trackingEvents = Array.from({ length: 501 }, () => parcel.trackingEvents[0]!); }],
    ];
    for (const [name, edit] of edits) expect(() => parseMelhorEnvio(changed(edit), CODE), name).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseMelhorEnvio(CHALLENGE, CODE)).toThrow(expect.objectContaining({ kind: 'challenge' }));
  });

  it('keeps blocks, rate limits and moved routes apart from a missing code', async () => {
    const lookup = (answer: () => Response) => carrier(answering(answer)).track({ number: CODE });
    await expect(lookup(() => json(CHALLENGE))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup(() => json('Forbidden', { status: 403 }))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup(() => json('{}', { status: 429, headers: { 'Retry-After': '60' } }))).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(lookup(() => json('Not Found', { status: 404 }))).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup(() => json('', { status: 301, headers: { Location: 'https://melhorrastreio.com.br/' } }))).rejects.toMatchObject({ kind: 'schema' });
  });

  it('asks again once when Melhor Rastreio cannot be reached', async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('fetch failed')).mockResolvedValueOnce(json(text('delivered')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn() };
    await expect(new MelhorEnvioTracker({ fetcher, recorder }).fetch(CODE, { budgetMs: 2000 })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ step: 'retry', outcome: 'ok' }));
    const failing = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('fetch failed'));
    await expect(carrier(failing).track({ number: CODE }, { budgetMs: 2000 })).rejects.toBeInstanceOf(UpstreamNetworkError);
    expect(failing).toHaveBeenCalledTimes(2);
  });

  it('rejects input that is no Melhor Envio code, and pre-aborted lookups, without a request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['', 'ME26QK7X', 'XX26QK7XZM1BR', 'ME26QK7XZM1B1', 'ME26QK7XZMéBR', `ME${'1'.repeat(25)}BR`, '1'.repeat(70)]) {
      await expect(carrier(fetcher).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    await expect(carrier(fetcher).track({ number: CODE }, { signal: AbortSignal.abort(new Error('cancelled')) })).rejects.toThrow('cancelled');
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('recognizes a known code and an unknown one as unknown', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(text('delivered'))).mockResolvedValueOnce(json(text('unknown')));
    await expect(carrier(fetcher).recognize!(CODE)).resolves.toMatchObject({ known: true });
    await expect(carrier(fetcher).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('answers a code it names Melhor Envio for', async () => {
    const fetcher = answering(() => json(text('delivered')));
    await expect(createTracker({ fetcher, providers: [], env: {} }).track({ number: CODE }, { budgetMs: 3000 }))
      .resolves.toMatchObject({ carrier: 'melhor-envio', source: 'melhor-envio', result: { current_stage: 'delivered' } });
  });
});

describe('Melhor Envio codes', () => {
  it('takes the code in capitals without spaces or hyphens', () => {
    for (const number of [CODE, 'me26qk7xzm1br', 'ME26 QK7X ZM1BR', 'ME26-QK7XZM1-BR']) expect(melhorEnvioRequestNumber(number)).toBe(CODE);
  });

  it('names Melhor Envio for ME, two digits, seven capitals or digits not all digits, and BR', () => {
    for (const number of [CODE, 'ME23002OWZ7BR', 'me26qk7xzm1br']) {
      expect(detectCarrierMatch(number), number).toMatchObject({ carrier: 'melhor-envio', confidence: 'high' });
    }
    // An S10 code of the Correios, and codes off the layout.
    for (const number of ['ME261234567BR', 'ME26QK7XZM1US', 'MEX6QK7XZM1BR', 'ME26QK7XZM12BR', 'ME26QK7XZMBR', 'XME26QK7XZM1BR']) {
      expect(detectCarrierMatch(number).carrier, number).not.toBe('melhor-envio');
      expect(detectCarrierMatch(number).candidates ?? [], number).not.toContain('melhor-envio');
    }
  });

  it('opens the tracker on the code, and reads it back from the link', () => {
    const url = CARRIERS['melhor-envio'].trackingUrl!(CODE);
    expect(url).toBe(`https://melhorrastreio.com.br/app/melhorenvio/${CODE}`);
    expect(parseTrackingInput(url)).toMatchObject({ trackingNumber: CODE, carrier: 'melhor-envio' });
    expect(parseTrackingInput('https://melhorrastreio.com.br/app/correios/ZZ000000000BR').carrier).not.toBe('melhor-envio');
  });
});

describe('Melhor Envio status vocabulary', () => {
  it('stages every recorded wording as the map does', () => {
    for (const entry of statuses.entries as { code: string; wording: string; stage: string | null }[]) {
      const answer = statusMapAnswer({ carrier: 'melhor-envio', providerCode: entry.code, description: entry.wording });
      if (entry.stage === null) {
        expect(melhorEnvioStage(entry.code, entry.wording), entry.wording).toBeNull();
        expect(answer.kind, entry.wording).toBe('intentional_gap');
        continue;
      }
      expect(melhorEnvioStage(entry.code, entry.wording), entry.wording).toBe(entry.stage);
      expect(answer, entry.wording).toEqual({ kind: 'mapped', stage: entry.stage });
    }
    expect(statuses.entries.every((entry) => Object.hasOwn(MELHOR_ENVIO_FLAGS, entry.code))).toBe(true);
  });

  it('stages an unlisted wording by its flag, and leaves an unknown flag unknown', () => {
    expect(melhorEnvioStage('MOVEMENT', 'Xyzzy')).toBe('in_transit');
    expect(statusMapAnswer({ carrier: 'melhor-envio', providerCode: 'MOVEMENT', description: 'Xyzzy' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(statusMapAnswer({ carrier: 'melhor-envio', providerCode: 'INFO', description: 'Xyzzy' }).kind).toBe('intentional_gap');
    expect(melhorEnvioStage('XYZZY', 'Xyzzy')).toBeNull();
    expect(statusMapAnswer({ carrier: 'melhor-envio', providerCode: 'XYZZY', description: 'Xyzzy' })).toEqual({ kind: 'unknown' });
    // A wording the tracker files under another flag keeps the stage the map gives it.
    expect(melhorEnvioStage('POSTED', 'Seu pacote está em movimentação')).toBe('in_transit');
    expect(statusMap.stage(null, 'Xyzzy')).toBeUndefined();
  });
});
