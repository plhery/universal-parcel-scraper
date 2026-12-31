import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { hasDirectHandoffAdapter } from '../../core/catalog/handoff.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { recognitionAskedCarriers } from '../../core/catalog/recognition.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { TrawlClient } from '../../core/transport/trawl.js';
import { viewerText } from '../../testing/viewerText.js';
import { createTracker } from '../../facade/index.js';
import { adapter, JAndTBrTracker } from './adapter.js';
import { JT_BR_API, JT_BR_PAGE, normalizeJAndTBrNumber, parseJAndTBr } from './parser.js';

const fixture = () => JSON.parse(readFileSync(new URL('./fixtures/delivered.json', import.meta.url), 'utf8'));
const NUMBER = '888746193820571', SERVICE = 'https://trawl.invalid';
const capture = (body: unknown = fixture(), extra: Record<string, unknown> = {}) => ({
  url: JT_BR_API, status: 200, trackingNumberSubmitted: NUMBER, body: JSON.stringify(body), headers: {}, ...extra,
});
function harness(rows = [capture()], extra: Record<string, unknown> = {}) {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({
    url: `${JT_BR_PAGE}?waybillNo=${NUMBER}`, html: '', tier: 3, statusCode: 200, cookies: [], capturedResponses: rows, ...extra,
  }), { headers: { 'Content-Type': 'application/json' } }));
  const recorder = { ...NOOP_RECORDER, step: vi.fn() };
  return { fetcher, recorder, tracker: new JAndTBrTracker({ fetcher, recorder, env: {}, browserExecutablePath: null, trawl: new TrawlClient(SERVICE) }) };
}
describe('J&T Brazil guest history', () => {
  it('retains all source milestones and wall clocks while excluding private fields', () => {
    const result = parseJAndTBr(fixture(), NUMBER);
    expect(result).toMatchObject({ current_stage: 'delivered', last_update: '2026-01-20T16:33:39-03:00', last_update_local: '2026-01-20T16:33:39' });
    expect(result.events).toHaveLength(10);
    expect(result.events!.map(e => e.stage)).toEqual(['delivered', 'out_for_delivery', 'out_for_delivery',
      'in_transit', 'in_transit', 'in_transit', 'in_transit', 'in_transit', 'in_transit', 'accepted']);
    // On Brasília's clock, wherever the scan was.
    expect(result.events!.every(e => e.local_time && e.time?.endsWith('-03:00') && e.time_zone === 'America/Sao_Paulo'
      && e.time_zone_basis === 'carrier')).toBe(true);
    expect(result.summary_only).toBeUndefined(); expect(result.history_truncated).toBeUndefined();
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE|private\.invalid|remark|signature|staff/i);
  });
  it("words each scan with the tracking page's line and its city, the masked courier and the contact note included", () => {
    const data = fixture();
    const lines = [
      '[EXEMPLOPOLIS] Chegada da encomenda expressa [CD EXEMPLO]',
      '[EXEMPLOPOLIS] Saída da encomenda expressa [CD EXEMPLO] enviada para [CD OUTRO]',
      '[EXEMPLOPOLIS] [AG. EXEMPLO] Seu entregador A****1 retirou a encomenda. Se tiver dúvidas, ligue para a agência: (11) 9000-0000',
      '[EXEMPLOPOLIS] [AG EXEMPLO] [B***o] Seu entregador retirou a encomenda',
      '[EXEMPLOPOLIS] O entregador [AG EXEMPLO] B****o está enviando a encomenda',
      'Chegada da encomenda expressa [CD EXEMPLO]',
      '[EXEMPLOPOLIS] Pedido entregue para Fulano Exemplo',
      '[EXEMPLOPOLIS] Contato 1190000',
      'x'.repeat(301),
    ];
    data.data[0].details = lines.map((customerTracking) => ({ ...data.data[0].details[0], code: 90, status: 'Em transferencia', customerTracking }));
    data.data[0].details.push({ ...data.data[0].details[0], customerTracking: undefined });
    expect(parseJAndTBr(data, NUMBER).events!.map(({ description, location }) => ({ description, location }))).toEqual([
      { description: 'Chegada da encomenda expressa [CD EXEMPLO]', location: 'EXEMPLOPOLIS' },
      { description: 'Saída da encomenda expressa [CD EXEMPLO] enviada para [CD OUTRO]', location: 'EXEMPLOPOLIS' },
      { description: '[AG. EXEMPLO] Seu entregador A****1 retirou a encomenda. Se tiver dúvidas, ligue para a agência: (11) 9000-0000', location: 'EXEMPLOPOLIS' },
      { description: '[AG EXEMPLO] [B***o] Seu entregador retirou a encomenda', location: 'EXEMPLOPOLIS' },
      { description: 'O entregador [AG EXEMPLO] B****o está enviando a encomenda', location: 'EXEMPLOPOLIS' },
      { description: 'Chegada da encomenda expressa [CD EXEMPLO]', location: undefined },
      { description: 'Pedido entregue para Fulano Exemplo', location: 'EXEMPLOPOLIS' },
      { description: 'Contato 1190000', location: 'EXEMPLOPOLIS' },
      { description: 'Em transferencia', location: undefined },
      { description: 'Em transferencia', location: undefined },
    ]);
    // Without its code, a line stored whole still reads as the scan it words.
    for (const [index, stage] of [[2, 'accepted'], [3, 'accepted'], [4, 'out_for_delivery']] as const) {
      expect(statusMapAnswer({ carrier: 'j-and-t-br', providerCode: null, description: lines[index]! })).toEqual({ kind: 'mapped', stage });
    }
  });
  it("places a round and a movement on the way back in the city their line names, and the head office's booking nowhere", () => {
    const data = fixture();
    const lines = [
      ['O entregador [Exampleville] [EXA -SP], B****o está enviando a encomenda. Se você tiver algum problema, ligue para: 1140000001', 'Exampleville'],
      ['O entregador [B****o] [EXA -SP] está enviando a encomenda', undefined],
      ['Retorno-[Exampleville] Chegada da encomenda expressa [SP EXA]', 'Exampleville'],
      ['Retorno-[Exampleville] Saída da encomenda expressa [SP EXA] enviada para [SP OUT]', 'Exampleville'],
      ['Retorno-[Outra Cidade] [EXA -SP] O pacote devolvido foi verificado e o esscaneador é [B***o]', undefined],
      ['[São Paulo] Saída da encomenda expressa [HQ] enviada para [SP EXA]', undefined],
    ];
    data.data[0].details = lines.map(([customerTracking]) => ({ ...data.data[0].details[0], code: 90, customerTracking }));
    const events = parseJAndTBr(data, NUMBER).events!;
    expect(events.map((event) => event.location)).toEqual(lines.map(([, city]) => city));
    expect(events.at(-1)!.description).toBe('Saída da encomenda expressa [HQ] enviada para [SP EXA]');
  });
  it('names who took the parcel, from the line of its delivery', () => {
    const data = fixture();
    data.data[0].details[0].customerTracking = '[EXEMPLOPOLIS] Pedido entregue para Fulano Exemplo. Em caso de dúvidas, ligue para a agência: (11) 9000-0000';
    expect(parseJAndTBr(data, NUMBER)).toMatchObject({ current_stage: 'delivered', signed_by: 'Fulano Exemplo',
      last_status_text: 'Pedido entregue para Fulano Exemplo. Em caso de dúvidas, ligue para a agência: (11) 9000-0000' });
    data.data[0].details[0].customerTracking = '[EXEMPLOPOLIS] Pedido entregue para Fulano Exemplo';
    expect(parseJAndTBr(data, NUMBER).signed_by).toBe('Fulano Exemplo');
    // A scan after the delivery says that the parcel isn't with them.
    data.data[0].details.unshift({ ...data.data[0].details[1], code: 90, status: 'Em transferencia', scanTime: '2026-01-21 09:00:00' });
    expect(parseJAndTBr(data, NUMBER)).toMatchObject({ current_stage: 'in_transit', events: { 1: { stage: 'delivered' } } });
    expect(parseJAndTBr(data, NUMBER).signed_by).toBeUndefined();
    data.data[0].details.shift();
    data.data[0].details[0].code = 90;
    expect(parseJAndTBr(data, NUMBER).signed_by).toBeUndefined();
  });
  it('reads the problem scan 110 by the problem its line states, a failed delivery as a failed attempt', () => {
    const data = fixture();
    const problem = (scanTime: string, customerTracking: string) => ({ ...data.data[0].details[0], code: 110,
      scanTypeName: '问题件扫描', status: 'Em transferencia', customerTracking, scanTime });
    data.data[0].details.unshift(problem('2026-01-21 09:25:53', 'Pedidos.problemáticos.na.transferência.运输问题件'));
    expect(parseJAndTBr(data, NUMBER)).toMatchObject({ current_stage: 'exception', provider_code: '110',
      last_status_text: 'Pedidos problemáticos na transferência' });
    // Its city is in full-width brackets, and the courier's phone follows the first sentence, which alone gives the stage.
    const contact = 'Em caso de dúvidas, entre em contato com o entregador da J&T: (11) 4000-0000';
    data.data[0].details[0] = problem('2026-01-21 09:25:53', `【Exampleville】Falha na entrega. ${contact}`);
    const failed = parseJAndTBr(data, NUMBER);
    expect(failed).toMatchObject({ current_stage: 'failed_attempt', last_status_text: `Falha na entrega. ${contact}`, courier_phone: '(11) 4000-0000' });
    expect(viewerText(failed)).not.toContain('4000-0000');
    expect(failed.events?.[0]).toMatchObject({ description: `Falha na entrega. ${contact}`, location: 'Exampleville', stage: 'failed_attempt' });
    expect(statusMapAnswer({ carrier: 'j-and-t-br', providerCode: '110', description: `Falha na entrega. ${contact}` }))
      .toEqual({ kind: 'mapped', stage: 'failed_attempt' });
    // An 0800 line is J&T's own, whoever the courier is.
    for (const line of ['0800 000 0000', '08000000000']) {
      const own = structuredClone(data);
      own.data[0].details[0].customerTracking = `【Exampleville】Falha na entrega. ${contact.replace('(11) 4000-0000', line)}`;
      expect(parseJAndTBr(own, NUMBER)).toMatchObject({ current_stage: 'failed_attempt' });
      expect(parseJAndTBr(own, NUMBER)).not.toHaveProperty('courier_phone');
    }
    // The courier of that visit is nobody to call once the parcel is back in the network, in trouble or on its way back.
    for (const next of [{ code: 90, customerTracking: '[Exampleville] Chegada da encomenda expressa [SP EXA]' }, { code: 110, customerTracking: 'Pedidos.problemáticos.na.transferência.运输问题件' },
      { code: 172, customerTracking: 'Retorno-[Exampleville] [AG EXA] O pacote devolvido foi verificado e o esscaneador é [B***o]' }, { code: 94, customerTracking: undefined }]) {
      const later = structuredClone(data);
      later.data[0].details.unshift({ ...data.data[0].details[0], status: 'Em transferencia', scanTime: '2026-01-21 15:00:00', ...next });
      expect(parseJAndTBr(later, NUMBER).events![1]).toMatchObject({ stage: 'failed_attempt' });
      expect(parseJAndTBr(later, NUMBER)).not.toHaveProperty('courier_phone');
    }
    for (const [line, words] of [[`【Exampleville】Falha na coleta. ${contact}`, `Falha na coleta. ${contact}`],
      ['Retorno-Pedidos.problemáticos.de.devolução.退回问题件', 'Retorno-Pedidos problemáticos de devolução'],
      ['Retorno-Pedidos.problemáticos.na.transferência.运输问题件', 'Retorno-Pedidos problemáticos na transferência']]) {
      data.data[0].details[0] = problem('2026-01-21 09:25:53', line!);
      expect(parseJAndTBr(data, NUMBER)).toMatchObject({ current_stage: 'exception', last_status_text: words });
    }
    // A label it does not list keeps the code's stage, and a later transfer moves the parcel on while the problem stays in its history.
    data.data[0].details[0] = problem('2026-01-21 09:25:53', 'Pedidos.extraviados.运输问题件');
    expect(parseJAndTBr(data, NUMBER)).toMatchObject({ current_stage: 'exception', last_status_text: 'Pedidos extraviados' });
    data.data[0].details[0] = problem('2026-01-21 09:25:53', 'Pedidos.problemáticos.na.transferência.运输问题件');
    data.data[0].details.unshift({ ...data.data[0].details[1], code: 90, scanTypeName: '中心到件', status: 'Em transferencia',
      customerTracking: '[Exampleville] Chegada da encomenda expressa [SP EXA]', scanTime: '2026-01-21 15:02:11' });
    const moved = parseJAndTBr(data, NUMBER);
    expect(moved).toMatchObject({ current_stage: 'in_transit', provider_code: '90' });
    expect(moved.events?.[1]).toMatchObject({ provider_code: '110', stage: 'exception', description: 'Pedidos problemáticos na transferência' });
  });
  it('reads who else signed for a delivery, but neither the recipient in person nor "others"', () => {
    const signed = (who: string) => {
      const data = fixture();
      data.data[0].details.unshift({ ...data.data[0].details[0], code: 100, status: 'Pedido Entregue', scanTime: '2026-01-25 10:00:00',
        customerTracking: `O pacote foi assinado! O signatário é [${who}], se você tiver alguma dúvida, entre em contato com: 11400000000, se você tiver algum problema ou reclamação, ligue para o número da filial: 1140000001` });
      return parseJAndTBr(data, NUMBER);
    };
    expect(signed('porteiro')).toMatchObject({ current_stage: 'delivered', signed_by: 'porteiro' });
    expect(viewerText(signed('porteiro'))).not.toContain('porteiro');
    // The number to call with a question isn't said to be the courier's.
    expect(signed('porteiro')).not.toHaveProperty('courier_phone');
    for (const who of ['Assinar pelo próprio', 'próprio', 'outros']) expect(signed(who), who).not.toHaveProperty('signed_by');
  });
  it('reads the scans J&T marks as the way back to the sender as an exception, and the delivery there as returned', () => {
    const data = fixture();
    const scan = (code: number, scanTime: string, customerTracking: string) => ({ ...data.data[0].details[0], code, status: 'Em transferencia', customerTracking, scanTime });
    const outbound = data.data[0].details.slice(1);
    const back = [scan(92, '2026-01-23 08:10:00', 'Retorno-[EXEMPLOPOLIS] Chegada da encomenda expressa [AG EXEMPLO]'),
      scan(110, '2026-01-22 09:00:00', 'Retorno-Pedidos.problemáticos.na.transferência.运输问题件'),
      scan(50, '2026-01-21 19:00:00', 'Retorno-[OUTRA CIDADE] Saída da encomenda expressa [CD OUTRO] enviada para [CD EXEMPLO]'),
      scan(172, '2026-01-21 12:00:00', 'Retorno-[OUTRA CIDADE] [AG OUTRA] O pacote devolvido foi verificado e o esscaneador é [B***o]')];
    data.data[0].details = [...back, ...outbound];
    const result = parseJAndTBr(data, NUMBER);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'exception', last_status_text: 'Retorno-[EXEMPLOPOLIS] Chegada da encomenda expressa [AG EXEMPLO]' });
    expect(result.events!.slice(0, 5).map((event) => event.stage)).toEqual(['exception', 'exception', 'exception', 'exception', 'out_for_delivery']);
    // The delivery at the end of it is the parcel back with its sender, whose name is no recipient's signature.
    for (const line of ['Retorno-[EXEMPLOPOLIS] Pedido entregue para Loja Exemplo', '[EXEMPLOPOLIS] Pedido entregue para Loja Exemplo']) {
      data.data[0].details = [scan(100, '2026-01-24 10:00:00', line), ...back, ...outbound];
      const returned = parseJAndTBr(data, NUMBER);
      expect(returned).toMatchObject({ status: 'exception', current_stage: 'returned' });
      expect(returned.signed_by).toBeUndefined();
    }
    for (const code of ['50', null]) {
      expect(statusMapAnswer({ carrier: 'j-and-t-br', providerCode: code, description: 'Retorno-[A] Saída da encomenda expressa [A] enviada para [B]' }))
        .toEqual({ kind: 'mapped', stage: 'exception' });
    }
  });
  it('reads the scans without a page line after the return scan as the way back', () => {
    const data = fixture();
    const scan = (code: number, scanTime: string, status = 'Em transferencia') => ({ ...data.data[0].details[0], code, status, customerTracking: '', scanTime });
    const outbound = data.data[0].details.slice(1);
    const back = [scan(50, '2026-01-22 09:00:00'), scan(172, '2026-01-21 12:00:00')];
    data.data[0].details = [...back, ...outbound];
    expect(parseJAndTBr(data, NUMBER)).toMatchObject({ status: 'exception', current_stage: 'exception', provider_code: '50' });
    data.data[0].details = [scan(100, '2026-01-24 10:00:00', 'Entregue'), ...back, ...outbound];
    expect(parseJAndTBr(data, NUMBER)).toMatchObject({ status: 'exception', current_stage: 'returned' });
  });
  it("reads the sender's failed collections before J&T collected the parcel as the shipment's record", () => {
    const data = fixture();
    const oldest = data.data[0].details.at(-1);
    expect(data.data[0].details.some((detail: { code: number }) => detail.code === 10)).toBe(true);
    data.data[0].details.push({ ...oldest, code: 110, scanTypeName: '问题件扫描', status: 'Em transferencia',
      customerTracking: '【Exampleville】Falha na coleta.', scanTime: '2026-01-10 09:00:00' });
    const result = parseJAndTBr(data, NUMBER);
    expect(result.events?.at(-1)).toMatchObject({ provider_code: '110', description: 'Falha na coleta.', stage: 'registered' });
    // Without a collection after it, the failed collection stays a problem.
    data.data[0].details = data.data[0].details.filter((detail: { code: number }) => detail.code !== 10);
    expect(parseJAndTBr(data, NUMBER).events?.at(-1)).toMatchObject({ provider_code: '110', stage: 'exception' });
  });
  it("reads J&T's pre-clearance scans, 608, by the line the page shows for each", () => {
    const data = fixture();
    const scan = (scanTime: string, customerTracking?: string) => ({ ...data.data[0].details[0], code: 608, scanTypeName: '清关前',
      status: 'Em transferencia', customerTracking, scanTime });
    data.data[0].details = [scan('2026-01-21 11:36:00', 'Revisão de tributo concluída - Remessa liberado'),
      scan('2026-01-21 07:49:00', 'Iniciado o processo de desembaraço aduaneiro'), scan('2026-01-21 02:45:16', 'Pacote pre alertado para o destino')];
    const result = parseJAndTBr(data, NUMBER);
    expect(result).toMatchObject({ current_stage: 'customs', provider_code: '608', last_status_text: 'Revisão de tributo concluída - Remessa liberado' });
    expect(result.events?.map((event) => [event.description, event.stage])).toEqual([
      ['Revisão de tributo concluída - Remessa liberado', 'customs'], ['Iniciado o processo de desembaraço aduaneiro', 'customs'],
      ['Pacote pre alertado para o destino', 'in_transit'],
    ]);
    data.data[0].details = [scan('2026-01-21 11:36:00')];
    expect(parseJAndTBr(data, NUMBER)).toMatchObject({ current_stage: 'customs', last_status_text: 'Em transferencia' });
    expect(statusMapAnswer({ carrier: 'j-and-t-br', providerCode: '608', description: 'Pacote pre alertado para o destino' }))
      .toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(statusMapAnswer({ carrier: 'j-and-t-br', providerCode: '608', description: 'Em transferencia' })).toEqual({ kind: 'mapped', stage: 'customs' });
  });
  it("reads customs' inspection in Brazil by its lines: the hold, its reason, and the parcel marked for its way back", () => {
    const data = fixture();
    const scan = (code: number, scanTime: string, customerTracking: string) => ({ ...data.data[0].details[0], code, status: 'Em transferencia', customerTracking, scanTime });
    const inspection = [scan(674, '2026-01-21 11:35:00', 'Motivo da inspeção:(001) Descrição insuficiente/incompleta'),
      scan(620, '2026-01-21 11:20:00', 'Remessa retida pela Receita Federal. Instruções serão enviadas por email para o remetente e/ou destinatario'),
      scan(610, '2026-01-21 11:19:00', 'Remessa esta sendo inspecionada pela aduana')];
    data.data[0].details = inspection;
    expect(parseJAndTBr(data, NUMBER)).toMatchObject({ current_stage: 'customs', events: [{ stage: 'customs' }, { stage: 'customs' }, { stage: 'customs' }] });
    data.data[0].details = [scan(650, '2026-01-21 11:36:00', 'Marcado para devolucao a origem'), ...inspection];
    expect(parseJAndTBr(data, NUMBER)).toMatchObject({ current_stage: 'exception', provider_code: '650' });
    // The parcel can still be in Brazil after it: no return has started.
    data.data[0].details.unshift(scan(680, '2026-01-24 09:00:00', 'Pacote presente no Brasil'));
    expect(parseJAndTBr(data, NUMBER)).toMatchObject({ current_stage: 'in_transit', provider_code: '680' });
    expect(statusMapAnswer({ carrier: 'j-and-t-br', providerCode: '610', description: 'Em transferencia' })).toEqual({ kind: 'unknown' });
  });
  it('preserves stated offsets and rejects invalid clocks, including rows beyond the result cap', () => {
    const data = fixture(); data.data[0].details[0].scanTime = '2026-01-20 16:33:39-03:00';
    expect(parseJAndTBr(data, NUMBER).events![0]).toMatchObject({ time: '2026-01-20T16:33:39-03:00' });
    data.data[0].details = Array.from({ length: 101 }, () => ({ ...data.data[0].details[0] }));
    expect(parseJAndTBr(data, NUMBER)).toMatchObject({ history_truncated: true });
    data.data[0].details[100].scanTime = '2026-02-30 16:33:39';
    expect(() => parseJAndTBr(data, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });
  it.each([
    (d: ReturnType<typeof fixture>) => { d.data[0].keyword += '1'; },
    (d: ReturnType<typeof fixture>) => { d.data.push(d.data[0]); },
    (d: ReturnType<typeof fixture>) => { d.succ = false; },
    (d: ReturnType<typeof fixture>) => { d.data[0].details[0].status = '<private>'; },
  ])('rejects changed identity and schema', change => {
    const data = fixture(); change(data);
    expect(() => parseJAndTBr(data, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });
  it("keeps J&T's code in an untyped refusal's message, and names a reply for another waybill", () => {
    expect(() => parseJAndTBr({ code: 0, succ: false, data: null, failureKind: null }, NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema', message: expect.stringContaining('without success (code 0, succ false)') }));
    expect(() => parseJAndTBr({ code: '<b>', succ: null, data: null }, NUMBER)).toThrow(expect.objectContaining({ message: expect.stringContaining('(code string, succ null)') }));
    expect(() => parseJAndTBr({ code: 1, succ: true, data: null, identityMismatch: true }, NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema', message: expect.stringContaining('another waybill') }));
  });
  it('keeps empty successes inconclusive and typed refusals separate', () => {
    // An invented waybill gets an empty list. No data at all, or a waybill without scans, is one J&T lists before its collection.
    for (const [data, reason] of [[[], undefined], [null, 'listed'], [[{ keyword: NUMBER, details: [] }], 'listed']] as const) {
      expect(() => parseJAndTBr({ code: 1, succ: true, data }, NUMBER))
        .toThrow(expect.objectContaining({ kind: 'indeterminate', name: 'NoHistoryError', reason }));
    }
    for (const [failureKind, kind] of [['challenge', 'challenge'], ['rate_limited', 'rate_limited']]) {
      expect(() => parseJAndTBr({ failureKind }, NUMBER)).toThrow(expect.objectContaining({ kind }));
    }
    const d = fixture(); d.data[0].details[0].code = 999;
    expect(parseJAndTBr(d, NUMBER).events![0]!.stage).toBeUndefined();
    // Worded like the transfers 50 and 90: the intake at a J&T point, before the courier's collection.
    d.data[0].details[0].code = 210;
    expect(parseJAndTBr(d, NUMBER).events![0]!.stage).toBe('accepted');
    // J&T's return scan, worded the same.
    d.data[0].details[0].code = 172;
    expect(parseJAndTBr(d, NUMBER).events![0]!.stage).toBe('exception');
  });
  it('uses supplied transport, whole submission binding and remaining browser budget', async () => {
    const h = harness(); await expect(h.tracker.fetch(NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    expect(h.fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = h.fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${SERVICE}/scrape`); expect(init!.signal).toBeInstanceOf(AbortSignal);
    expect(JSON.parse(String(init!.body))).toMatchObject({ url: `${JT_BR_PAGE}?waybillNo=${NUMBER}`,
      skipHttp: true, maxTier: 3, captureResponses: [JT_BR_API] });
    const body = JSON.parse(String(init!.body)); expect(body.maxTimeout).toBeLessThanOrEqual(90000);
    expect(h.recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'j-and-t-br', step: 'trawl' }));
  });
  it.each([undefined, NUMBER + '7'])('requires the whole outgoing number on every captured reply', async trackingNumberSubmitted => {
    await expect(harness([capture(fixture(), { trackingNumberSubmitted })]).tracker.fetch(NUMBER))
      .rejects.toMatchObject({ kind: 'schema' });
  });
  it('keeps a later refusal and its rate-limit window instead of returning an earlier success', async () => {
    await expect(harness([capture(), capture(null, { status: 429, headers: { 'Retry-After': '120' } })]).tracker.fetch(NUMBER))
      .rejects.toMatchObject({ kind: 'rate_limited', retryAfterMs: 120000, status: 429 });
    await expect(harness([capture(), capture(null, { status: 403 })]).tracker.fetch(NUMBER))
      .rejects.toMatchObject({ kind: 'challenge', status: 403 });
    const wrong = fixture(); wrong.data[0].keyword += '1';
    await expect(harness([capture(wrong), capture()]).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'schema' });
  });
  it.each([
    [{ status: 404 }, 'transport'], [{ status: 410 }, 'transport'],
    [{ error: 'invalid-json' }, 'schema'], [{ truncated: true }, 'transport'],
    [{ error: 'body-read' }, 'transport'], [{ base64Encoded: true }, 'transport'],
  ])('keeps capture failures distinct', async (extra, kind) => {
    await expect(harness([capture(fixture(), extra)]).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind });
  });
  it.each([0, 404, 410])('reports an unavailable tracking page as transport failure (HTTP %i)', async statusCode => {
    const h = harness([], { statusCode });
    await expect(h.tracker.fetch(NUMBER)).rejects.toMatchObject({
      kind: 'transport',
      ...(statusCode ? { status: statusCode } : {}),
    });
    expect(h.fetcher).toHaveBeenCalledTimes(1);
  });
  it('asks up to twice more after the helper gives up on a puzzle image, while the budget holds another solved run', async () => {
    const reply = (rows: unknown[], reason: string) => new Response(JSON.stringify({ url: `${JT_BR_PAGE}?waybillNo=${NUMBER}`,
      html: '', tier: 3, statusCode: 200, cookies: [], capturedResponses: rows, timings: [{ reason }] }), { headers: { 'Content-Type': 'application/json' } });
    const tracker = (fetcher: ReturnType<typeof vi.fn<typeof fetch>>) =>
      new JAndTBrTracker({ fetcher, recorder: NOOP_RECORDER, env: {}, browserExecutablePath: null, trawl: new TrawlClient(SERVICE) });
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply([], 'jt-br-ambiguous_image'))
      .mockResolvedValueOnce(reply([capture()], 'jt-br-reply'));
    await expect(tracker(fetcher).fetch(NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(fetcher.mock.calls[1]![1]!.body)).maxTimeout).toBeGreaterThanOrEqual(40000);
    const third = vi.fn<typeof fetch>().mockResolvedValueOnce(reply([], 'jt-br-ambiguous_image'))
      .mockResolvedValueOnce(reply([], 'jt-br-ambiguous_image')).mockResolvedValueOnce(reply([capture()], 'jt-br-reply'));
    await expect(tracker(third).fetch(NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    expect(third).toHaveBeenCalledTimes(3);
    // A third refusal of the image ends the lookup.
    const thrice = vi.fn<typeof fetch>().mockImplementation(async () => reply([], 'jt-br-ambiguous_image'));
    await expect(tracker(thrice).fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge', reason: 'ambiguous_image' });
    expect(thrice).toHaveBeenCalledTimes(3);
    // Without room for a solved run, or after a drag the puzzle refused, it asks once.
    for (const [reason, budgetMs] of [['jt-br-ambiguous_image', 50000], ['jt-br-verification_unfinished', undefined]] as const) {
      const once = vi.fn<typeof fetch>().mockImplementation(async () => reply([], reason));
      await expect(tracker(once).fetch(NUMBER, { budgetMs })).rejects.toMatchObject({ kind: 'challenge',
        reason: reason === 'jt-br-ambiguous_image' ? 'ambiguous_image' : 'verification_unfinished' });
      expect(once).toHaveBeenCalledTimes(1);
    }
    // A form sent without its reply coming back says so; a helper that failed to run does not.
    const missing = vi.fn<typeof fetch>().mockImplementation(async () => reply([], 'jt-br-capture_missing'));
    await expect(tracker(missing).fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport', reason: 'capture_missing' });
    const broken = vi.fn<typeof fetch>().mockImplementation(async () => reply([], 'jt-br-runtime'));
    const failure: unknown = await tracker(broken).fetch(NUMBER).catch((error: unknown) => error);
    expect(failure).toMatchObject({ kind: 'transport' });
    expect(failure).not.toHaveProperty('reason', 'capture_missing');
  });
  it('reports the final helper abstention after a bounded retry without exposing arbitrary service reasons', async () => {
    const reply = (reason: string) => new Response(JSON.stringify({ url: `${JT_BR_PAGE}?waybillNo=${NUMBER}`,
      html: '', tier: 3, statusCode: 200, cookies: [], capturedResponses: [], timings: [{ reason }] }));
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply('jt-br-ambiguous_image'))
      .mockResolvedValueOnce(reply('jt-br-stale_generation'));
    const tracker = new JAndTBrTracker({ fetcher, recorder: NOOP_RECORDER, env: {}, browserExecutablePath: null, trawl: new TrawlClient(SERVICE) });
    await expect(tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge', reason: 'stale_generation' });
    expect(fetcher).toHaveBeenCalledTimes(2);
    const injected = 'jt-br-untrusted?number=' + NUMBER + '&token=SYNTHETIC';
    const failure: unknown = await harness([], { timings: [{ reason: injected }] }).tracker.fetch(NUMBER).catch((e: unknown) => e);
    expect(failure).toMatchObject({ kind: 'challenge', reason: 'verification_unfinished' });
    expect(JSON.stringify(failure)).not.toContain(NUMBER);
    expect(JSON.stringify(failure)).not.toContain('SYNTHETIC');
  });
  it('keeps captured success and upstream failures ahead of an abstention diagnostic', async () => {
    const timings = [{ reason: 'jt-br-unsupported_drag_geometry' }];
    await expect(harness([capture()], { timings }).tracker.fetch(NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    await expect(harness([], { timings, statusCode: 503 }).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'maintenance', status: 503 });
    await expect(harness([], { timings }).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge', reason: 'unsupported_drag_geometry' });
  });
  it('does not start I/O without a browser, sufficient budget or an active signal', async () => {
    await expect(new JAndTBrTracker({ env: {}, browserExecutablePath: null, recorder: NOOP_RECORDER, trawl: null }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    const h = harness();
    await expect(h.tracker.fetch(NUMBER, { budgetMs: 1000 })).rejects.toMatchObject({ kind: 'budget' });
    await expect(h.tracker.fetch(NUMBER, { budgetMs: 24000 })).rejects.toMatchObject({ kind: 'budget' });
    await expect(h.tracker.fetch('12345')).rejects.toMatchObject({ kind: 'invalid_input' });
    const controller = new AbortController(); controller.abort();
    await expect(h.tracker.fetch(NUMBER, { signal: controller.signal })).rejects.toThrow();
    expect(h.fetcher).not.toHaveBeenCalled();
  });
  it('dispatches explicit native tracking and named handoffs without adding HTTP recognition', async () => {
    const h = harness();
    const a = adapter({ env: {}, browserExecutablePath: null, recorder: h.recorder, trawl: new TrawlClient(SERVICE), fetcher: h.fetcher });
    expect(a.recognize).toBeUndefined(); expect(a.recognizeWithBrowser).toBeUndefined();
    expect(hasDirectHandoffAdapter('j-and-t-br', NUMBER)).toBe(true);
    expect(hasDirectHandoffAdapter('j-and-t-br', '999746193820571')).toBe(false);
    expect(recognitionAskedCarriers(NUMBER, { hint: 'j-and-t-br', countryHint: 'BR' })).not.toContain('j-and-t-br');
    const result = await createTracker({ providers: [], trawlUrl: SERVICE, fetcher: h.fetcher }).track({ number: NUMBER, carrier: 'j-and-t-br' });
    expect(result).toMatchObject({ source: 'j-and-t-br', result: { current_stage: 'delivered' } });
    expect(result.result.events).toHaveLength(8);
  });
});

describe('J&T Brazil numbers', () => {
  it('files its 888 and 99988 waybills whole and leaves near misses to the other fifteen-digit carriers', () => {
    for (const number of ['888000000000198', '999889999999999']) {
      expect(detectCarrierMatch(number), number).toMatchObject({ carrier: 'j-and-t-br', confidence: 'high' });
      expect(normalizeJAndTBrNumber(number)).toBe(number);
      expect(hasDirectHandoffAdapter('j-and-t-br', number)).toBe(true);
    }
    for (const number of ['99988999999999', '9998899999999999', '999879999999999', '899889999999999']) {
      expect(detectCarrierMatch(number).carrier, number).not.toBe('j-and-t-br');
      expect(() => normalizeJAndTBrNumber(number), number).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });
});
