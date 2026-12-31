import { describe, expect, it, vi } from 'vitest';
import { detectCarrierMatch, parseTrackingInput, validTrackingNumber } from '../../core/detection/index.js';
import { recognitionCandidates } from '../../core/catalog/recognition.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { normalizeCarrierResult } from '../../core/result/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { PAGE_REST_MS } from '../../core/runner/pageRest.js';
import { TrawlClient } from '../../core/transport/trawl.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, LoggiTracker, loggiTrackingUrl, normalizeLoggiNumber, parseLoggi } from './adapter.js';

const NUMBER = 'TEST1234';
const OLD_ASSETS = ['101', 'static/chunks/app/(public)/rastreador/%5Btracking-code%5D/page-example.js'];
// Synthetic chunk ids and hashes, without a route-named asset.
const RENAMED_ASSETS = Array.from({ length: 19 }, (_, index) => [String(index), `static/chunks/${index.toString(16).padStart(8, '0')}.js`]).flat();
const layouts = [{ name: 'route assets', assets: OLD_ASSETS }, { name: 'renamed assets', assets: RENAMED_ASSETS }];
const shipment = () => ({ trackingCode: { loggi: NUMBER, correios: '$undefined' }, status: 'Entregue', isPackageDelivered: true,
  details: { receiverName: 'Jane Exemplo', receiverDocument: 'PRIVATE', deliveryNotes: 'Deixado com o porteiro' },
  history: [
    { date: '12 mar, 2026', title: 'Entregue', description: 'Recebido na portaria' },
    { date: '12 mar, 2026', title: 'Em rota', description: null },
    { date: '12 mar, 2026', title: 'Chegou em uma base', description: ' Cidade Exemplo - SP' },
    { date: '11 mar, 2026', title: 'Coletado', description: ' Outra Cidade - SP' },
    { date: '10 mar, 2026', title: 'Adicionado no sistema', description: null },
  ] });

/** Synthetic component stream split inside a JSON value, as Next's script chunks can be. */
function html(data: unknown = shipment(), options: { number?: string; root?: unknown; assets?: unknown; exportName?: string;
  omitImport?: boolean; components?: unknown[]; failed?: boolean; missing?: boolean; generic404?: boolean } = {}) {
  const stream = `0:${JSON.stringify(options.root === undefined ? { c: ['', 'rastreador', options.number ?? NUMBER] } : options.root)}\n`
    + (options.omitImport ? '' : `a:I${JSON.stringify([101, options.assets === undefined ? OLD_ASSETS : options.assets, options.exportName ?? 'MainContent'])}\n`)
    + `f:${JSON.stringify(options.components ?? [['$', '$La', null, data]])}\n`
    + (options.failed ? 'b:E{"digest":"upstream-failed"}\n' : '');
  const chunks = [stream.slice(0, 75), stream.slice(75)].map(chunk => `<script>self.__next_f.push(${JSON.stringify([1, chunk])})</script>`).join('');
  return `<html><title>Loggi Rastreio</title><h1>${options.missing ? 'Página não encontrada' : 'Entregue'}</h1>`
    + (options.generic404 ? '<template><h2>Página não encontrada</h2></template>' : '') + chunks + '</html>';
}

describe('Loggi tracking data', () => {
  it('reads the unique MainContent view with renamed hashed assets', () => {
    const data = { ...shipment(), history: Array.from({ length: 10 }, (_, index) => ({
      date: `${12-index} mar, 2026`, title: index === 0 ? 'Entregue' : 'Em rota',
    })) };
    const result = parseLoggi(html(data, { assets: RENAMED_ASSETS }), NUMBER);
    expect(RENAMED_ASSETS).toHaveLength(38);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_update: null, last_update_local: '2026-03-12' });
    expect(result.events).toHaveLength(10);
    expect(result.events?.map(event => event.local_time)).toEqual(Array.from({ length: 10 }, (_, index) => `2026-03-${String(12-index).padStart(2, '0')}`));
    expect(result.events?.every(event => !event.time)).toBe(true);
    expect(JSON.stringify(result)).not.toContain('PRIVATE');
  });

  it('keeps calendar days, same-day scan order, facility towns, who took the parcel and the delivery’s notes, without a document', () => {
    const result = parseLoggi(html(), NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_update: null, last_update_local: '2026-03-12',
      last_status_text: 'Entregue', signed_by: 'Jane Exemplo' });
    expect(result.events?.map(event => [event.local_time, event.description, event.stage])).toEqual([
      ['2026-03-12', 'Entregue (Recebido na portaria, Deixado com o porteiro)', 'delivered'], ['2026-03-12', 'Em rota', 'out_for_delivery'],
      ['2026-03-12', 'Chegou em uma base', 'in_transit'], ['2026-03-11', 'Coletado', 'accepted'],
      ['2026-03-10', 'Adicionado no sistema', 'registered'],
    ]);
    expect(result.events?.[2]?.location).toBe('Cidade Exemplo - SP');
    expect(result.events?.every(event => !event.time)).toBe(true);
    expect(result.delivered_at).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain('PRIVATE');
    expect(parseLoggi(html(shipment(), { generic404: true }), NUMBER).status).toBe('delivered');
  });

  it('reads delivery details only on a delivery, and a scan’s stage from its title alone', () => {
    const [, , ...before] = shipment().history;
    const failed = parseLoggi(html({ ...shipment(), status: 'Imprevisto na entrega',
      history: [{ date: '12 mar, 2026', title: 'Imprevisto na entrega', description: 'Entregue ao vizinho não foi possível' },
        { date: '12 mar, 2026', title: 'Conferido', description: 'Cidade Exemplo - SP' }, ...before] }), NUMBER);
    expect(failed).toMatchObject({ current_stage: 'failed_attempt' });
    expect(failed).not.toHaveProperty('signed_by');
    expect(failed.events?.slice(0, 2)).toMatchObject([
      { description: 'Imprevisto na entrega (Entregue ao vizinho não foi possível)', stage: 'failed_attempt' },
      { description: 'Conferido', location: 'Cidade Exemplo - SP', stage: 'accepted' },
    ]);
    expect(statusMapAnswer({ carrier: 'loggi', description: 'Imprevisto na entrega (Entregue ao vizinho não foi possível)' })).toEqual({ kind: 'mapped', stage: 'failed_attempt' });
    // The reason alone, in the round's own row: a round that failed for the address, which someone has to correct.
    const wrong = parseLoggi(html({ ...shipment(), status: 'Endereço errado',
      history: [{ date: '12 mar, 2026', title: 'Endereço errado', description: null }, { date: '12 mar, 2026', title: 'Em rota', description: null }, ...before] }), NUMBER);
    expect(wrong.events?.slice(0, 2)).toMatchObject([{ description: 'Endereço errado', stage: 'failed_attempt' }, { stage: 'out_for_delivery' }]);
    expect(normalizeCarrierResult(wrong).events?.[0]).toMatchObject({ stage: 'failed_attempt', address_problem: true });
    for (const details of [undefined, null, '$undefined', { receiverName: null, deliveryNotes: '$undefined' }, { receiverName: '-', deliveryNotes: {} }]) {
      const plain = parseLoggi(html({ ...shipment(), details, history: [{ date: '12 mar, 2026', title: 'Entregue', description: null }] }), NUMBER);
      expect(plain.events?.[0]?.description).toBe('Entregue');
      expect(plain).not.toHaveProperty('signed_by');
    }
  });

  it('reads where a delivered parcel was left, which only its owner sees, and no other words there', () => {
    const left = (details: object) => parseLoggi(html({ ...shipment(), details: { ...shipment().details, ...details } }), NUMBER);
    const result = left({ deliveryInfo: 'Na portaria', senderName: 'L****A' });
    expect(result.delivery_note).toBe('Na portaria, Deixado com o porteiro');
    expect(result).not.toHaveProperty('sender_name');
    expect(viewerText(result)).not.toMatch(/Jane Exemplo|portaria|porteiro/);
    expect(left({ deliveryInfo: 'Na portaria', deliveryNotes: '$undefined' }).delivery_note).toBe('Na portaria');
    for (const deliveryInfo of ['$undefined', '', null, 'Porteiro']) expect(left({ deliveryInfo, deliveryNotes: null })).not.toHaveProperty('delivery_note');
  });

  it('names Correios and its number when the page gives one', () => {
    const handed = (correios: unknown) => parseLoggi(html({ ...shipment(), trackingCode: { loggi: NUMBER, correios } }), NUMBER);
    expect(handed('AA000000005BR')).toMatchObject({ delivery_carrier: 'correios-br', delivery_tracking_number: 'AA000000005BR' });
    for (const correios of ['$undefined', '', null, NUMBER, 'AA000000006BR']) expect(handed(correios)).not.toHaveProperty('delivery_tracking_number');
  });

  it.each(layouts)('requires a matching route and whole tracking code with $name', ({ assets }) => {
    for (const document of [html(shipment(), { assets, number: 'OTHER123' }), html({ ...shipment(), trackingCode: { loggi: NUMBER + 'X' } }, { assets }),
      html({ ...shipment(), trackingCode: { code: NUMBER } }, { assets }),
      ...[{}, null, { c: ['', 'another-route', NUMBER] }, { c: ['other-root', 'rastreador', NUMBER] }, { c: ['', 'rastreador', NUMBER, 'extra'] }]
        .map(root => html(shipment(), { assets, root }))]) {
      expect(() => parseLoggi(document, NUMBER)).toThrow(expect.objectContaining({ kind: expect.stringMatching(/indeterminate|schema/) }));
    }
  });

  it('requires an exact MainContent import with nonempty string assets', () => {
    for (const assets of [[], [''], [' '], [101], ['static/chunks/example.js', null], {}, null]) {
      expect(() => parseLoggi(html(shipment(), { assets }), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    for (const exportName of ['OtherContent', 'MainContentExtra', 'mainContent']) {
      expect(() => parseLoggi(html(shipment(), { assets: RENAMED_ASSETS, exportName }), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    expect(() => parseLoggi(html(shipment(), { omitImport: true }), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it.each(layouts)('requires exactly one object view bound to its import with $name', ({ assets }) => {
    for (const components of [[], [['$', '$Lb', null, shipment()]], [['$', '$La', null, '$f']],
      [['$', '$La', null, shipment()], ['$', '$La', null, shipment()]]]) {
      expect(() => parseLoggi(html(shipment(), { assets, components }), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it.each(layouts)('preserves missing, challenge, incomplete-render and history semantics with $name', ({ assets }) => {
    expect(() => parseLoggi(html({}, { assets, missing: true }), NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseLoggi(html({}, { assets, missing: true, failed: true }), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseLoggi(html({ ...shipment(), initialTrackingCode: NUMBER }, { assets }), NUMBER)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(() => parseLoggi('<title>Just a moment...</title>', NUMBER)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(() => parseLoggi('<html>Loading...</html>', NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseLoggi(html({ ...shipment(), history: [] }, { assets }), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseLoggi(html({ ...shipment(), history: {} }, { assets }), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it.each(layouts)('rejects malformed scan fields and impossible calendar days with $name', ({ assets }) => {
    for (const scan of [{ date: '31 fev, 2026', title: 'Entregue' }, { date: '12 mar, 2026', title: {} },
      { date: '12 mar, 2026', title: 'Chegou em uma base', description: [] }]) {
      expect(() => parseLoggi(html({ ...shipment(), history: [scan] }, { assets }), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('reads a return as returned once the parcel is back, not when it starts', () => {
    const result = parseLoggi(html({ ...shipment(), status: 'Devolvido', history: [
      { date: '14 mar, 2026', title: 'Devolvido' }, { date: '12 mar, 2026', title: 'Devolução iniciada' }] }), NUMBER);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'returned' });
    expect(result.events?.map(event => event.stage)).toEqual(['returned', 'exception']);
  });

  it('does not stage unfamiliar wording and exposes its known map to consumers', () => {
    const result = parseLoggi(html({ ...shipment(), status: 'Nova situação', history: [{ date: '12 mar, 2026', title: 'Nova situação' }] }), NUMBER);
    expect(result.status).toBe('unknown');
    expect(result.events?.[0]?.stage).toBeUndefined();
    expect(statusMapAnswer({ carrier: 'loggi', description: 'Em rota' })).toEqual({ kind: 'mapped', stage: 'out_for_delivery' });
  });
});

describe('Loggi routing and transport', () => {
  it('accepts whole eight-character codes, including letters, as ambiguous candidates', () => {
    expect(normalizeLoggiNumber(' test 1234 ')).toBe(NUMBER);
    expect(validTrackingNumber('TESTCODE')).toBe(true);
    expect(detectCarrierMatch(NUMBER)).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: expect.arrayContaining(['loggi']) });
    expect(loggiTrackingUrl(NUMBER)).toBe(`https://app.loggi.com/rastreador/${NUMBER}`);
    // A run of five digits or more reads as a shop's order number, not a Loggi code.
    for (const number of ['TE123456', 'T1234567', '12345TES']) expect(detectCarrierMatch(number).candidates ?? [], number).not.toContain('loggi');
    expect(detectCarrierMatch('TE12S345').candidates).toContain('loggi');
    for (const number of ['TEST123', 'TEST12345', 'TEST/123', 'TEST1234'.repeat(20), 'TEST9EXAMPLE', 'TESTEXAMPLECODE',
      '1234567890123456789012', 'EXAMPLE12345678901234567', '12345678901234567890123456789012345678901234']) {
      expect(() => normalizeLoggiNumber(number)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('tracks label codes of 13 to 23 mixed letters and digits, offering Loggi only for its known layouts', () => {
    const code = 'NE000000000000FFLG';
    for (const label of [code, 'MZ000000000000PC', 'TEST9EXAMPL99', 'TES99EXAMPLE9', 'SMB0000000000000000001']) {
      expect(normalizeLoggiNumber(label.toLowerCase())).toBe(label);
      expect(loggiTrackingUrl(label)).toBe(`https://app.loggi.com/rastreador/${label}`);
    }
    expect(detectCarrierMatch(code)).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: ['loggi'] });
    expect(recognitionCandidates(code, { phase: 'browser', countryHint: 'BR' })).toMatchObject([{ carrier: 'loggi' }]);
    // A shipper's own label scheme, with no Loggi layout, is tracked only when Loggi is chosen.
    for (const label of ['SMB0000000000000000001', 'NE000000000000FGLG', 'NE00000000000000FFLG', 'XE000000000000FFLG']) {
      expect(detectCarrierMatch(label).candidates ?? [], label).not.toContain('loggi');
    }
    // Loggi's own tracking link names it for any label code it takes.
    for (const label of [code, 'SMB0000000000000000001']) {
      expect(parseTrackingInput(`https://app.loggi.com/rastreador/${label}`)).toMatchObject({ trackingNumber: label, carrier: 'loggi' });
    }
    expect(parseTrackingInput('https://app.loggi.com/rastreador/12345678901234567890').carrier).not.toBe('loggi');
    const data = { ...shipment(), trackingCode: { loggi: code, correios: '$undefined' } };
    expect(parseLoggi(html(data, { number: code }), code)).toMatchObject({ status: 'delivered' });
    expect(() => parseLoggi(html(data, { number: code }), 'NE000000000000FELG')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('offers Loggi for Amazon labels of AM, nine digits and LO, and no other letters around them', () => {
    const code = 'AM000000000LO';
    expect(normalizeLoggiNumber(' am000 000000 lo ')).toBe(code);
    expect(detectCarrierMatch(code)).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: ['loggi'] });
    expect(recognitionCandidates(code, { phase: 'browser', countryHint: 'BR' })).toMatchObject([{ carrier: 'loggi' }]);
    for (const label of ['AM00000000LO', 'AM0000000000LO', 'AN000000000LO', 'AM000000000LG', 'AM000000000BR', 'XAM000000000LO']) {
      expect(detectCarrierMatch(label).candidates ?? [], label).not.toContain('loggi');
    }
    const data = { ...shipment(), trackingCode: { loggi: code, correios: '$undefined' } };
    expect(parseLoggi(html(data, { number: code }), code)).toMatchObject({ status: 'delivered' });
  });

  it('accepts and binds the thirteen-character code of SLG and ten letters and digits', () => {
    const code = 'SLGT0EXAMPLE9';
    expect(normalizeLoggiNumber(' slgt0 example9 ')).toBe(code);
    expect(loggiTrackingUrl(code)).toBe(`https://app.loggi.com/rastreador/${code}`);
    // The ten characters after SLG are random, letters or digits at every place.
    for (const label of [code, 'SLG9EXAMPLE99', 'SLGEXAMPLE9XX']) {
      expect(detectCarrierMatch(label), label).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: ['loggi'] });
      expect(recognitionCandidates(label, { phase: 'browser', countryHint: 'BR' }), label).toMatchObject([{ carrier: 'loggi' }]);
    }
    for (const label of ['SLG0000000000', 'SLGNOTANUMBER', 'SLGT0EXAMPLE', 'SLGT0EXAMPLE99', 'TEST9EXAMPLE9']) {
      expect(detectCarrierMatch(label).candidates ?? [], label).not.toContain('loggi');
    }
    const data = { ...shipment(), trackingCode: { loggi: code, correios: '$undefined' } };
    expect(parseLoggi(html(data, { number: code }), code)).toMatchObject({ status: 'delivered' });
    expect(() => parseLoggi(html(data, { number: code }), 'SLGT0EXAMPLF9')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('uses the supplied browser transport, cancellation signal and remaining budget', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({ url: loggiTrackingUrl(NUMBER), html: html(), tier: 3, statusCode: 200 })));
    const made = adapter({ trawl: new TrawlClient('https://trawl.invalid'), browserExecutablePath: null, fetcher, recorder: NOOP_RECORDER, env: {} });
    await expect(made.track({ number: NUMBER }, { budgetMs: 12_000 })).resolves.toMatchObject({ status: 'delivered' });
    const [address, init] = fetcher.mock.calls[0]!;
    expect(String(address)).toBe('https://trawl.invalid/scrape');
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(JSON.parse(String(init?.body))).toMatchObject({ url: loggiTrackingUrl(NUMBER), skipHttp: true, maxTier: 3, maxTimeout: expect.any(Number) });
    expect(JSON.parse(String(init?.body)).maxTimeout).toBeLessThanOrEqual(10_000);
    await expect(new LoggiTracker().fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
  });

  it('confirms a code through the browser by its dated history, never another shape or a missing page', async () => {
    const page = (body: string) => new Response(JSON.stringify({ url: loggiTrackingUrl(NUMBER), html: body, tier: 3, statusCode: 200 }));
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(page(html()));
    const made = adapter({ trawl: new TrawlClient('https://trawl.invalid'), browserExecutablePath: null, fetcher, recorder: NOOP_RECORDER, env: {} });
    const found = await made.recognizeWithBrowser!(NUMBER, { budgetMs: 12_000 });
    expect(found).toMatchObject({ known: true, lastActivityLocal: '2026-03-12T00:00:00', result: { status: 'delivered' } });
    fetcher.mockResolvedValueOnce(page(html({}, { missing: true })));
    await expect(made.recognizeWithBrowser!(NUMBER)).resolves.toEqual({ known: false, lastActivityAt: null });
    await expect(made.recognizeWithBrowser!('TEST123')).resolves.toEqual({ known: false, lastActivityAt: null });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('is a browser candidate for eight characters, a last resort outside Brazil, which GLS shares', () => {
    expect(recognitionCandidates(NUMBER).map(({ carrier }) => carrier)).not.toContain('loggi');
    const browser = (countryHint?: string) => recognitionCandidates(NUMBER, { phase: 'browser', countryHint })
      .find(({ carrier }) => carrier === 'loggi');
    expect(browser()).toMatchObject({ carrier: 'loggi' });
    expect(browser()?.lastResort).toBeUndefined();
    expect(browser('BR')).toMatchObject({ carrier: 'loggi', countryMatch: 'home' });
    expect(browser('BR')?.lastResort).toBeUndefined();
    expect(browser('FR')).toMatchObject({ carrier: 'loggi', outsideCountry: true, lastResort: true });
    expect(recognitionCandidates('SLGT0EXAMPLE9', { phase: 'browser', countryHint: 'FR' })).toMatchObject([{ carrier: 'loggi' }]);
    expect(recognitionCandidates('SLGT0EXAMPLE9', { phase: 'browser', countryHint: 'FR' })[0]?.lastResort).toBeUndefined();
  });

  it('preserves upstream refusals and rejects redirects to a different page', async () => {
    const response = (statusCode: number, url = loggiTrackingUrl(NUMBER)) => new Response(JSON.stringify({ url, html: html(), tier: 3, statusCode }));
    const fetcher = vi.fn<typeof fetch>();
    const tracker = new LoggiTracker({ trawl: new TrawlClient('https://trawl.invalid', fetcher) });
    fetcher.mockResolvedValueOnce(response(429));
    await expect(tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited' });
    fetcher.mockResolvedValueOnce(response(200, loggiTrackingUrl('OTHER123')));
    await expect(tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'indeterminate' });
  });

  it('calls Cloudflare\'s refusal a challenge, gives the next read less time and then leaves the page for a while', async () => {
    const refusal = () => new Response(JSON.stringify({ error: 'Max tier reached without success',
      timings: [{ tier: 3, status: 'blocked', reason: 'challenge-persisted (Cloudflare access wall remained)' }] }), { status: 500 });
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => refusal());
    const tracker = new LoggiTracker({ trawl: new TrawlClient('https://trawl.invalid/loggi-refused', fetcher) });
    for (let lookup = 0; lookup < 5; lookup += 1) await expect(tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge', provider: 'Loggi' });
    expect(fetcher.mock.calls.map(([, init]) => (JSON.parse(String(init?.body)) as { maxTimeout: number }).maxTimeout)).toEqual([30_000, 20_000, 20_000]);
    const later = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + PAGE_REST_MS + 1);
    try {
      fetcher.mockResolvedValueOnce(new Response(JSON.stringify({ url: loggiTrackingUrl(NUMBER), html: html(), tier: 3, statusCode: 200 })));
      await expect(tracker.fetch(NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    } finally { later.mockRestore(); }
  });
});
