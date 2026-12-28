import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { recognitionAskedCarriers } from '../../core/catalog/recognition.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { scanTemplate } from '../../core/status/templates.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { rlTracingUrl } from '../rl-carriers/adapter.js';
import { adapter, FORZA_API, ForzaTracker } from './adapter.js';
import { forzaWording, normalizeForzaNumber, parseForza, parseForzaReply } from './parser.js';
import { forzaStage, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const DELIVERED = 'FD0999980';
const IN_TRANSIT = 'FD0000002';
const UNKNOWN = 'FD0000000';

type Row = Record<string, unknown>;
type Answer = Row & { StatusCode: unknown; ObjectValue: Row & { order: Row & { milestones: Row[] } } };
const text = (name: string) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
// The reply's three layers: ASP.NET's `d`, the relay's `Data` and its `PayLoad`, each a string of JSON.
const decode = (body: string): Answer => {
  const relay = JSON.parse((JSON.parse(body) as { d: string }).d) as { Data: string };
  return JSON.parse((JSON.parse(relay.Data) as { PayLoad: string }).PayLoad) as Answer;
};
const encode = (answer: unknown, relay: Row = {}) => JSON.stringify({ d: JSON.stringify({ StatusCode: null,
  Data: JSON.stringify({ CodApp: 'SAMPLEAPP000', PayLoad: JSON.stringify(answer) }), Message: null, ...relay }) });
const fixture = (name: string) => decode(text(name));
const edited = (name: string, change: (answer: Answer) => void): Answer => {
  const answer = fixture(name);
  change(answer);
  return answer;
};
const reply = (body: string, status = 200, type = 'application/json; charset=utf-8') => new Response(body, { status, headers: { 'Content-Type': type } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const failedRelay = (status: string) => JSON.stringify({ d: JSON.stringify({ StatusCode: status, Data: null,
  Message: 'The remote server returned an error.' }) });
const BALANCER = '<html>\r\n<head><title>403 Forbidden</title></head>\r\n<body>\r\n<center><h1>403 Forbidden</h1></center>\r\n</body>\r\n</html>\r\n';

describe('Forza Delivery tracking adapter', () => {
  it('posts the guía to the page method once, as the tracking page builds it, through the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(text('delivered')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new ForzaTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' fd- 099 9980 ', { budgetMs: 1000.5 }))
      .resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(FORZA_API);
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal), headers: {
      'Content-Type': 'application/json; charset=utf-8', 'User-Agent': 'SyntheticHost/1.0' } });
    const body = JSON.parse(String(init!.body)) as { path: string; data: string };
    expect(body.path).toBe('Tracking/GetNewDeliveryTracking');
    // The page's parameters for a guía, with no reference, phone or captcha token.
    expect(JSON.parse(body.data)).toEqual({ Method: 'GetNewDeliveryTracking',
      Params: { GuideSerie: 'FD', GuideNumber: '0999980', TicketNumber: '', NirPhone: 0, Phone: 0 } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'forza-delivery', step: 'direct', outcome: 'ok' }));
    expect(recorder.lookup).toHaveBeenCalledTimes(1);
  });

  it('reads a delivered guía newest first, with wall clocks, stage ids, the shop and the recipient, without the place of collection or prices', () => {
    const result = parseForzaReply(text('delivered'), DELIVERED);
    expect(result).toEqual(expect.objectContaining({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Entregado: Entregado a Sample Recipient, tel. 0000-0000', last_update: null, last_update_local: '2026-03-12T14:07:31',
      expected_delivery: null, sender_name: 'Sample Customer', receiver_name: 'Sample Recipient', signed_by: 'Sample Recipient' }));
    expect(result).not.toHaveProperty('receiver_address');
    expect(result.events!.map((event) => [event.local_time, event.provider_code, event.description, event.stage])).toEqual([
      ['2026-03-12T14:07:31', '5', 'Entregado: Entregado a Sample Recipient, tel. 0000-0000', 'delivered'],
      ['2026-03-12T08:52:10', '4', 'En ruta', 'out_for_delivery'],
      ['2026-03-12T06:40:00', '11', 'Arribó a las instalaciones', 'in_transit'],
      ['2026-03-11T21:15:44', '19', 'En Tránsito', 'in_transit'],
      // The repeated inventory scan is kept once.
      ['2026-03-11T10:03:27', '10', 'En Inventario', 'in_transit'],
      ['2026-03-11T07:20:00', '11', 'Arribó a las instalaciones', 'in_transit'],
      ['2026-03-11T02:31:05', '19', 'En Tránsito', 'in_transit'],
      ['2026-03-10T19:45:12', '11', 'Arribó a las instalaciones', 'in_transit'],
      ['2026-03-10T17:22:48', '2', 'Recolectado', 'accepted'],
      ['2026-03-10T11:05:19', '1', 'Solicitado', 'registered'],
      ['2026-03-10T11:05:02', '15', 'Generado', 'registered'],
    ]);
    expect(result.events!.every((event) => !event.time && !event.location && event.stage_source === 'carrier_map')).toBe(true);
    expect(result).not.toHaveProperty('delivered_at');
    expect(JSON.stringify(result)).not.toMatch(/Sample Sender|00000000|Comprobante|Price|SAMPLEAPP/);
    // The destination's address, when the order gives one.
    const addressed = parseForza(edited('delivered', (answer) => {
      (answer.ObjectValue.order as Record<string, unknown>).destiny = { address: 'Sample Street 1, Sample Town', receiver: 'Sample Recipient' };
    }), DELIVERED);
    expect(addressed.receiver_address).toBe('Sample Street 1, Sample Town');
    for (const customer of [null, { id: 0, fullname: null }, { id: 0, fullname: ' ' }]) {
      expect(parseForza(edited('delivered', (answer) => { (answer.ObjectValue.order as Record<string, unknown>).customer = customer; }), DELIVERED))
        .not.toHaveProperty('sender_name');
    }
  });

  it('reads a guía between facilities as in transit', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(text('in-transit')));
    await expect(carrier(fetcher).track({ number: IN_TRANSIT })).resolves.toMatchObject({ status: 'in_transit', current_stage: 'in_transit',
      last_status_text: 'En Inventario', last_update_local: '2026-05-06T09:12:40',
      events: [{ provider_code: '10' }, {}, {}, { stage: 'accepted' }, { description: 'Generado', stage: 'registered' }] });
  });

  it('shows a description that says more, after an incident’s classification, with the phone number to call', () => {
    expect(forzaWording('Entregado', 'Entregado')).toBe('Entregado');
    expect(forzaWording('Entregado', ' entregado ')).toBe('Entregado');
    expect(forzaWording('Entregado', 'Entregado a Sample Person, tel. 0000-0000')).toBe('Entregado: Entregado a Sample Person, tel. 0000-0000');
    expect(forzaWording('Entregado', 'Recibido por Sample Person en portería')).toBe('Entregado: Recibido por Sample Person en portería');
    expect(forzaWording('Entregado', 'Recibe: Sample Person')).toBe('Entregado: Recibe: Sample Person');
    expect(forzaWording('Visita', 'Cliente ausente, llamar al 0000-0000')).toBe('Visita: Cliente ausente, llamar al 0000-0000');
    expect(forzaWording('Novedad', 'Sample note', 'Sample classification')).toBe('Novedad: Sample classification - Sample note');
    expect(forzaWording('', 'Sample note')).toBe('Sample note');
    const incident = parseForza(edited('in-transit', (answer) => {
      Object.assign(answer.ObjectValue.order.milestones[0]!, { stageId: 45, title: 'Novedad', clasification: 'Sample classification',
        description: 'Sample note' });
    }), IN_TRANSIT);
    expect(incident.events![0]).toEqual({ local_time: '2026-05-06T09:12:40', provider_code: '45',
      description: 'Novedad: Sample classification - Sample note' });
    // The newest scan without a stage leaves the stage to the scan before it.
    expect(incident).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Novedad: Sample classification - Sample note' });
    // Other scans keep the page's title and description only.
    const other = parseForza(edited('in-transit', (answer) => { answer.ObjectValue.order.milestones[0]!.clasification = 'Sample'; }), IN_TRANSIT);
    expect(other.events![0]!.description).toBe('En Inventario');
  });

  it('reads the first scan in Forza’s hands as the acceptance and the later ones as movement, and a payment as nothing', () => {
    const history = (...rows: [number, string, string?][]) => parseForza(edited('in-transit', (answer) => {
      answer.ObjectValue.order.milestones = rows.map(([stageId, title, description = title], index) =>
        ({ stageId, title, description, date: `2026-05-0${7 - Math.floor(index / 4)} 1${5 - (index % 4)}:00:00Z` }));
    }), IN_TRANSIT);
    const stages = (result: ReturnType<typeof history>) => result.events!.map((event) => [event.provider_code, event.description, event.stage]);
    // Handed in at a counter, whose scan repeats its title and names the sender, then collected from it.
    const counter = history([25, 'COD pagado'], [5, 'Entregado'], [4, 'En ruta'], [11, 'Arribó a las instalaciones'], [2, 'Recolectado'],
      [10, 'En Inventario'], [21, 'Recibido En Express Center', 'Recibido En Express Center, Recibido de SAMPLE SENDER'], [1, 'Solicitado']);
    expect(stages(counter)).toEqual([['25', 'COD pagado', undefined], ['5', 'Entregado', 'delivered'], ['4', 'En ruta', 'out_for_delivery'],
      ['11', 'Arribó a las instalaciones', 'in_transit'], ['2', 'Recolectado', 'in_transit'], ['10', 'En Inventario', 'in_transit'],
      ['21', 'Recibido En Express Center', 'accepted'], ['1', 'Solicitado', 'registered']]);
    expect(counter).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'COD pagado' });
    expect(JSON.stringify(counter)).not.toContain('SAMPLE SENDER');
    // The name can be missing after "Recibido de", which then says nothing.
    expect(history([21, 'Recibido En Express Center', 'Recibido En Express Center, Recibido de ']).last_status_text).toBe('Recibido En Express Center');
    // Left in the drop box, and moved to a counter after the round. A drop box after a move is no delivery.
    const box = history([51, 'Depositado en buzón'], [21, 'Recibido En Express Center'], [20, 'Traslado a Express Center'], [4, 'En ruta'],
      [51, 'Depositado en buzón', 'Depositado en buzón, Depositado en buzón'], [21, 'Recibido En Express Center'], [15, 'Generado']);
    expect(stages(box)).toEqual([['51', 'Depositado en buzón', undefined], ['21', 'Recibido En Express Center', 'in_transit'],
      ['20', 'Traslado a Express Center', 'in_transit'], ['4', 'En ruta', 'out_for_delivery'], ['51', 'Depositado en buzón', 'accepted'],
      ['21', 'Recibido En Express Center', 'accepted'], ['15', 'Generado', 'registered']]);
    expect(box).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    for (const code of ['21', '51', '25']) {
      expect(statusMapAnswer({ carrier: 'forza-delivery', providerCode: code, description: 'Depositado en buzón' }), code).toMatchObject({ kind: 'intentional_gap' });
    }
    // A validated incident's reason is in its title already.
    const reason = 'Datos de dirección de entrega incorrectos';
    expect(forzaWording(`Incidencia Validada - ${reason}`, reason)).toBe(`Incidencia Validada - ${reason}`);
  });

  it('reads who took the parcel from the delivery’s description', () => {
    const signer = (description: string) => parseForza(edited('delivered', (answer) => {
      answer.ObjectValue.order.milestones[0]!.description = description;
    }), DELIVERED).signed_by;
    expect(signer('Recibido por Sample Person en portería')).toBe('Sample Person en portería');
    expect(signer('Recibe: Sample Person tel 0000-0000')).toBe('Sample Person');
    expect(signer('Entregado a domicilio')).toBeUndefined();
    expect(signer('Entregado')).toBeUndefined();
  });

  it('reads a parcel handed over at a counter as delivered, and drops the identity number of who took it', () => {
    const counter = (description: string) => parseForza(edited('in-transit', (answer) => {
      answer.ObjectValue.order.milestones = [
        { stageId: 25, title: 'COD pagado', description: 'COD pagado', date: '2026-05-08 11:30:00Z' },
        { stageId: 22, title: 'Entregado En Express Center', description, date: '2026-05-08 10:00:00Z' },
        { stageId: 20, title: 'Traslado a Express Center', description: 'Traslado a Express Center', date: '2026-05-05 09:00:00Z' },
      ];
    }), IN_TRANSIT);
    // The DPI of Guatemala, the DNI of Honduras and the DUI of El Salvador, made up.
    for (const id of ['0000000000000', '0000 00000 0000', 'DPI: 0000000000000', '0000-0000-00000', 'DUI 00000000-0']) {
      const result = counter(`Entregado En Express Center, Entregado a SAMPLE PERSON ${id}`);
      expect(result, id).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map', signed_by: 'SAMPLE PERSON' });
      expect(result.events!.map((event) => [event.provider_code, event.description, event.stage]), id).toEqual([
        ['25', 'COD pagado', undefined], ['22', 'Entregado En Express Center: Entregado a SAMPLE PERSON', 'delivered'],
        ['20', 'Traslado a Express Center', 'in_transit']]);
      expect(JSON.stringify(result), id).not.toMatch(/0000[ -]?0000/);
    }
    // A phone number after the name stays.
    for (const phone of ['0000-0000', '00000000', '+502 0000 0000']) {
      expect(counter(`Entregado a SAMPLE PERSON, tel. ${phone}`).events![1]!.description, phone).toBe(`Entregado En Express Center: Entregado a SAMPLE PERSON, tel. ${phone}`);
    }
    // Whoever took it, the reader sees the delivery in their language.
    expect(scanTemplate('forza-delivery', { providerCode: '22', description: 'Entregado En Express Center: Entregado a SAMPLE PERSON', stage: 'delivered' }))
      .toEqual({ id: 'delivered', language: 'es' });
  });

  it('reads an oldest-first history newest first, and a scan with an unknown stage id by its wording', () => {
    const reversed = parseForza(edited('delivered', (answer) => { answer.ObjectValue.order.milestones.reverse(); }), DELIVERED);
    expect(reversed.events).toEqual(parseForzaReply(text('delivered'), DELIVERED).events);
    const unknown = parseForza(edited('in-transit', (answer) => {
      answer.ObjectValue.order.milestones.unshift({ stageId: 99, date: '2026-05-07 10:00:00Z', title: 'Devuelto', description: 'Devuelto' });
    }), IN_TRANSIT);
    expect(unknown).toMatchObject({ status: 'exception', current_stage: 'returned', current_stage_source: 'wording:language' });
    expect(unknown.events![0]).toMatchObject({ provider_code: '99', stage: 'returned' });
    const alone = parseForza(edited('in-transit', (answer) => {
      answer.ObjectValue.order.milestones = [{ stageId: 98, date: '2026-05-07 10:00:00Z', title: 'Sample event', description: '' }];
    }), IN_TRANSIT);
    expect(alone).toMatchObject({ status: 'unknown', last_status_text: 'Sample event' });
    expect(alone.current_stage).toBeUndefined();
  });

  it('reads the tracker’s 404 result as missing and an order kept without milestones as no history', async () => {
    expect(() => parseForzaReply(text('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    for (const milestones of [[], null]) {
      expect(() => parseForza(edited('delivered', (answer) => { answer.ObjectValue.order.milestones = milestones as never; }), DELIVERED))
        .toThrow(expect.objectContaining({ kind: 'indeterminate', name: 'NoHistoryError' }));
    }
    const empty = encode(edited('delivered', (answer) => { answer.ObjectValue.order.milestones = []; }));
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(empty));
    await expect(carrier(fetcher).track({ number: DELIVERED })).rejects.toMatchObject({ name: 'NoHistoryError' });
    // The tracker still has the guía.
    await expect(carrier(fetcher).recognize!(DELIVERED)).resolves.toEqual({ known: true, lastActivityAt: null });
  });

  it('keeps the relay’s failures, the tracker’s refusals and block pages apart from a missing guía', async () => {
    const lookup = (body: string, status = 200, type?: string) => carrier(vi.fn<typeof fetch>().mockResolvedValue(reply(body, status, type)))
      .track({ number: UNKNOWN });
    await expect(lookup(text('not-found'))).rejects.toMatchObject({ kind: 'not_found' });
    await expect(lookup(failedRelay('Conflict'))).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(lookup(failedRelay('InternalServerError'))).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(lookup(failedRelay('TooManyRequests'))).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(lookup(JSON.stringify({ d: JSON.stringify({ StatusCode: null, Data: JSON.stringify({ CodApp: 'SAMPLEAPP000', PayLoad: null }) }) })))
      .rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(lookup(encode(edited('not-found', (answer) => { answer.StatusCode = 500; answer.ObjectValue = null as never; }))))
      .rejects.toMatchObject({ kind: 'indeterminate' });
    // The page shows its message for a refusal, or for a reference that names several guías.
    for (const result of [201, 400, 409]) {
      await expect(lookup(encode(edited('not-found', (answer) => { answer.ObjectValue.IdResult = result; })))).rejects.toMatchObject({ kind: 'indeterminate' });
    }
    await expect(lookup('<html><head><title>Just a moment...</title></head><script>window._cf_chl_opt={}</script></html>', 200, 'text/html'))
      .rejects.toMatchObject({ kind: 'challenge' });
    // The load balancer turns some networks away with its bare page.
    await expect(lookup(BALANCER, 403, 'text/html')).rejects.toMatchObject({ kind: 'challenge', status: 403 });
    await expect(lookup('  ')).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(lookup('<html><body>Sample maintenance page</body></html>', 200, 'text/html')).rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup(`\uFEFF${text('not-found')}`)).rejects.toMatchObject({ kind: 'not_found' });
  });

  it('counts an order only when it is the guía asked, read as the number the tracker reads', () => {
    expect(() => parseForzaReply(text('in-transit'), DELIVERED))
      .toThrow(expect.objectContaining({ kind: 'indeterminate', message: 'Forza answered for another guía' }));
    // The tracker reads the digits as a number: FD999980 and FD00999980 are FD999980, as the order says.
    expect(parseForzaReply(text('delivered'), 'FD999980').events).toHaveLength(11);
    expect(parseForzaReply(text('delivered'), 'FD00999980').events).toHaveLength(11);
    for (const change of [
      (order: Row) => { order.GuideSerie = 'FX'; },
      (order: Row) => { order.id = 'FD2'; },
    ]) {
      expect(() => parseForza(edited('delivered', (answer) => change(answer.ObjectValue.order)), DELIVERED))
        .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
    expect(parseForza(edited('delivered', (answer) => { delete answer.ObjectValue.order.id; }), DELIVERED).events).toHaveLength(11);
  });

  it('rejects changed replies', () => {
    for (const change of [
      (answer: Answer) => { answer.ObjectValue = 'answer' as never; },
      (answer: Answer) => { delete answer.ObjectValue.IdResult; },
      (answer: Answer) => { answer.ObjectValue.IdResult = '202'; },
      (answer: Answer) => { answer.ObjectValue.order = null as never; },
      (answer: Answer) => { delete answer.ObjectValue.order.GuideNumber; },
      (answer: Answer) => { answer.ObjectValue.order.GuideNumber = '999980'; },
      (answer: Answer) => { answer.ObjectValue.order.GuideNumber = 1.5; },
      (answer: Answer) => { answer.ObjectValue.order.milestones = 'milestones' as never; },
      (answer: Answer) => { answer.ObjectValue.order.milestones = Array.from({ length: 501 }, () => answer.ObjectValue.order.milestones[0]!); },
      (answer: Answer) => { answer.ObjectValue.order.milestones[1] = 'scan' as never; },
      (answer: Answer) => { answer.ObjectValue.order.milestones[1]!.title = ['En ruta']; },
      (answer: Answer) => { Object.assign(answer.ObjectValue.order.milestones[1]!, { title: ' ', description: '' }); },
      (answer: Answer) => { answer.ObjectValue.order.milestones[1]!.stageId = '4'; },
      (answer: Answer) => { answer.ObjectValue.order.milestones[1]!.stageId = -4; },
      (answer: Answer) => { answer.ObjectValue.order.milestones[1]!.date = '12/03/2026 08:52'; },
      (answer: Answer) => { answer.ObjectValue.order.milestones[1]!.date = '2026-02-30 08:52:10Z'; },
      (answer: Answer) => { answer.ObjectValue.order.milestones[1]!.date = '2026-03-12 24:00:00Z'; },
      (answer: Answer) => { answer.ObjectValue.order.milestones[1]!.date = '2026-03-12 08:52:10-06:00'; },
      (answer: Answer) => { answer.ObjectValue.order.milestones[1]!.date = '0001-01-01 00:00:00Z'; },
      (answer: Answer) => { answer.ObjectValue.order.milestones[1]!.date = null; },
    ]) {
      expect(() => parseForza(edited('delivered', change), DELIVERED)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    for (const body of ['{"d":', '[]', '{"d":7}', '{"d":"[]"}', '{"d":"{\\"Data\\":\\"Sample\\"}"}', JSON.stringify({ d: JSON.stringify({ Data: '{"PayLoad":7}' }) })]) {
      expect(() => parseForzaReply(body, DELIVERED), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes FD guías of six to nine digits, or eight bare digits, and nothing else, without a request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['FD00001', 'FD0000000001', '0000001', 'FX0000001', 'FDA000001', 'SAMPLETRACKING', `FD${'0'.repeat(70)}`]) {
      await expect(carrier(fetcher).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
      await expect(carrier(fetcher).recognize!(number)).resolves.toEqual({ known: false });
    }
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeForzaNumber('fd 000.0002')).toBe(IN_TRANSIT);
    expect(normalizeForzaNumber('FD000000002')).toBe('FD000000002');
    expect(normalizeForzaNumber('4500 0002')).toBe('FD45000002');
    expect(() => parseForzaReply(text('delivered'), 'FD-1')).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
  });

  it("asks for a piece's guía without the 1 after its eight digits, and binds the reply to that guía", async () => {
    const answer = edited('delivered', (value) => { Object.assign(value.ObjectValue.order, { id: 'FD99999981', GuideNumber: 99999981 }); });
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(encode(answer)));
    await expect(carrier(fetcher).track({ number: 'FD99999981-1' })).resolves.toMatchObject({ status: 'delivered' });
    const body = JSON.parse(String(fetcher.mock.calls[0]![1]!.body)) as { data: string };
    expect(JSON.parse(body.data)).toMatchObject({ Params: { GuideSerie: 'FD', GuideNumber: '99999981' } });
    await expect(carrier(fetcher).recognize!('FD999999811')).resolves.toMatchObject({ known: true });
    // Another last digit is no piece's, so the number is asked whole and the reply is another guía's.
    await expect(carrier(fetcher).track({ number: 'FD999999812' })).rejects.toMatchObject({ kind: 'indeterminate' });
  });

  it('recognizes a known guía and an unknown one from plain HTTP', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(text('delivered'))).mockResolvedValueOnce(reply(text('not-found')));
    // A local clock dates the last activity without an instant.
    await expect(carrier(fetcher).recognize!(DELIVERED)).resolves.toEqual({ known: true, lastActivityAt: null, lastActivityLocal: '2026-03-12T14:07:31', finished: true });
    await expect(carrier(fetcher).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it.each([[403, 'challenge'], [429, 'rate_limited'], [302, 'transport'], [404, 'transport'], [410, 'transport'],
    [500, 'indeterminate'], [503, 'maintenance']] as const)(
    'keeps HTTP %s as %s during retrieval and recognition, without a retry', async (status, kind) => {
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(text('not-found'), status));
      await expect(carrier(fetcher).track({ number: DELIVERED })).rejects.toMatchObject({ kind });
      await expect(carrier(fetcher).recognize!(DELIVERED)).rejects.toMatchObject({ kind });
      expect(fetcher).toHaveBeenCalledTimes(2);
    });

  it('keeps ASP.NET’s own failure as inconclusive', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply('{"Message":"There was an error processing the request.","StackTrace":"","ExceptionType":""}', 500));
    await expect(carrier(fetcher).track({ number: DELIVERED })).rejects.toMatchObject({ kind: 'indeterminate', status: 500 });
  });

  it('tries once more after a failed connection, inside the caller’s budget', async () => {
    const flaky = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('fetch failed')).mockResolvedValueOnce(reply(text('delivered')));
    await expect(carrier(flaky).track({ number: DELIVERED })).resolves.toMatchObject({ status: 'delivered' });
    expect(flaky).toHaveBeenCalledTimes(2);
    const immediate = vi.fn<typeof fetch>().mockResolvedValue(reply(text('delivered')));
    await expect(carrier(immediate).track({ number: DELIVERED }, { signal: AbortSignal.abort(new Error('cancelled')) })).rejects.toThrow('cancelled');
    await expect(carrier(immediate).track({ number: DELIVERED }, { budgetMs: 0 })).rejects.toMatchObject({ kind: 'budget' });
    expect(immediate).not.toHaveBeenCalled();
    const slow = vi.fn<typeof fetch>((_input, init) => new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
    }));
    await expect(carrier(slow).track({ number: DELIVERED }, { budgetMs: 20.5 }))
      .rejects.toMatchObject({ kind: expect.stringMatching(/^(?:transport|budget)$/) });
    expect(slow.mock.calls.length).toBeLessThanOrEqual(2);
    expect(slow.mock.calls.every(([, init]) => init?.signal?.aborted)).toBe(true);
    const large = vi.fn<typeof fetch>().mockResolvedValue(new Response(new Uint8Array(600_000)));
    await expect(carrier(large).track({ number: DELIVERED })).rejects.toThrow('unexpectedly large');
  });

  it('routes a guía filed under Forza, or detected as one, to the adapter', async () => {
    // Recognition asks a day after the delivery on Forza's local clock.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-03-13T12:00:00Z'));
    try {
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(text('delivered')));
      const tracker = createTracker({ fetcher, providers: [], env: {} });
      await expect(tracker.track({ number: DELIVERED, carrier: 'forza-delivery' }, { budgetMs: 3000 }))
        .resolves.toMatchObject({ carrier: 'forza-delivery', source: 'forza-delivery', result: { current_stage: 'delivered' } });
      await expect(tracker.track({ number: DELIVERED }, { budgetMs: 3000 }))
        .resolves.toMatchObject({ carrier: 'forza-delivery', source: 'forza-delivery' });
      // A guía with seven digits has the layout of an R+L PRO without its dash, so recognition asks R+L's tracer too.
      expect(fetcher.mock.calls.every(([url]) => String(url) === FORZA_API || String(url) === rlTracingUrl(DELIVERED))).toBe(true);
      expect(fetcher.mock.calls.filter(([url]) => String(url) === FORZA_API).length).toBeGreaterThan(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('Forza Delivery numbers', () => {
  it('suggests Forza for an FD guía with low confidence, and preflight asks it', () => {
    for (const number of [DELIVERED, 'FD999980', 'FD00999980']) {
      expect(detectCarrierMatch(number), number).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: expect.arrayContaining(['forza-delivery']) });
      expect(recognitionAskedCarriers(number), number).toContain('forza-delivery');
    }
    expect(detectCarrierMatch('FD000000002').candidates ?? []).not.toContain('forza-delivery');
  });

  it('is asked about a current guía typed without its FD, only for a lookup from Central America', () => {
    for (const number of ['45000002', '50000002']) {
      expect(detectCarrierMatch(number), number).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: expect.arrayContaining(['forza-delivery']) });
      for (const countryHint of ['GT', 'SV', 'HN']) expect(recognitionAskedCarriers(number, { countryHint }), `${number} ${countryHint}`).toContain('forza-delivery');
      for (const countryHint of [undefined, 'US']) expect(recognitionAskedCarriers(number, { countryHint }), `${number} ${countryHint}`).not.toContain('forza-delivery');
    }
    expect(detectCarrierMatch('35000002').candidates ?? []).not.toContain('forza-delivery');
  });
});

describe('Forza Delivery status vocabulary', () => {
  it('maps every stage id it recorded to the stage recorded for it', () => {
    for (const entry of statuses.entries) {
      // Staged by the scans before it, or by nothing.
      if (entry.stage === null) {
        expect(statusMapAnswer({ carrier: 'forza-delivery', providerCode: entry.code, description: entry.wording }), entry.code).toMatchObject({ kind: 'intentional_gap' });
        expect(forzaStage(entry.code, entry.wording), entry.code).toBeNull();
        continue;
      }
      expect(statusMap.stage(entry.code, entry.wording.toLowerCase()), entry.code).toBe(entry.stage);
      expect(forzaStage(entry.code, entry.wording), entry.code).toEqual({ stage: entry.stage, source: 'carrier_map' });
      expect(statusMapAnswer({ carrier: 'forza-delivery', providerCode: entry.code, description: entry.wording }), entry.code)
        .toEqual({ kind: 'mapped', stage: entry.stage });
    }
    expect(statusMapAnswer({ carrier: 'forza-delivery', providerCode: '99', description: 'Sample event' })).toEqual({ kind: 'unknown' });
    expect(statusMap.stage(null, 'entregado')).toBeUndefined();
    // An id the map does not know falls to the shared wording rules.
    expect(forzaStage('99', 'Entregado')).toEqual({ stage: 'delivered', source: 'wording:language' });
    expect(forzaStage('45', 'Sample event')).toBeNull();
  });

  it('reads a validated incident by its reason, with or without the reason repeated as its description', () => {
    const reason = 'Incidencia Validada - Datos de dirección de entrega incorrectos';
    for (const description of [reason, `${reason}: Datos de dirección de entrega incorrectos`]) {
      expect(statusMapAnswer({ carrier: 'forza-delivery', providerCode: '50', description }), description).toEqual({ kind: 'mapped', stage: 'exception' });
      expect(forzaStage('50', description), description).toEqual({ stage: 'exception', source: 'carrier_map' });
    }
    // The recipient's wish for another day, as the round's failed attempt and as the incident validated beside it.
    const wish = 'Destinatario solicita otra fecha de entrega';
    for (const [code, description] of [['45', `Incidencia en ruta: Intento de entrega fallida - ${wish}`], ['50', `Incidencia Validada: ${wish}`]] as const) {
      expect(forzaStage(code, description), description).toEqual({ stage: 'failed_attempt', source: 'carrier_map' });
    }
    // Another reason of the code, and the reason under another code, stay unread by the map.
    expect(statusMapAnswer({ carrier: 'forza-delivery', providerCode: '50', description: 'Incidencia Validada - Sample reason' })).toEqual({ kind: 'unknown' });
    expect(statusMapAnswer({ carrier: 'forza-delivery', providerCode: '99', description: reason })).toEqual({ kind: 'unknown' });
  });
});
