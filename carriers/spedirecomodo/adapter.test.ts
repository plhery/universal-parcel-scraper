import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { delayedFetcher } from '../../core/testing/hang.js';
import { fakeBudgetClock } from '../../testing/budgetClock.js';
import { createTracker } from '../../facade/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, SPEDIRECOMODO_PAGE, SPEDIRECOMODO_TRACKING, SpedireComodoTracker } from './adapter.js';
import { normalizeSpedireComodoNumber, parseSpedireComodo, parseSpedireComodoForm } from './parser.js';
import { spedireComodoStage, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

// The order on a demo shipment in SpedireComodo's App Store screenshots. The fixtures are the
// tracking blocks the site returned for it and for a made-up order, without their scripts, with
// a synthetic token and the towns and postcodes replaced.
const ORDER = '2013964D';
const UNKNOWN = '0000001A';
const TOKEN = 'SyntheticToken_0123456789-abcdefghij';
const COOKIE = '__RequestVerificationToken=SyntheticCookie_0123456789';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const html = (body: string, status = 200, headers: Record<string, string> = {}) =>
  new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=utf-8', ...headers } });
const form = () => {
  const headers = new Headers({ 'Content-Type': 'text/html; charset=utf-8' });
  headers.append('Set-Cookie', 'ss-id=synthetic; path=/; secure; HttpOnly');
  headers.append('Set-Cookie', `${COOKIE}; path=/; secure; HttpOnly`);
  return new Response(`<html><body><form><input name="__RequestVerificationToken" type="hidden" value="${TOKEN}" /></form></body></html>`,
    { status: 200, headers });
};
// Answers the tracking page and the tracking block by their address.
const routed = (block: () => Response, page: () => Response = form) => vi.fn<typeof fetch>().mockImplementation(async (url) =>
  (String(url) === SPEDIRECOMODO_TRACKING ? block() : page()));
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('SpedireComodo HTTP adapter', () => {
  it('opens the tracking page for its token, then posts the order number with it, as the page\'s script does', async () => {
    const fetcher = routed(() => html(fixture('delivered')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new SpedireComodoTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' 2013964d ', { budgetMs: 1000.5 }))
      .resolves.toMatchObject({ current_stage: 'delivered' });
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([SPEDIRECOMODO_PAGE, SPEDIRECOMODO_TRACKING]);
    const [, page] = fetcher.mock.calls[0]!;
    expect(page).toMatchObject({ redirect: 'manual', signal: expect.any(AbortSignal), headers: { 'User-Agent': 'SyntheticHost/1.0' } });
    const [, post] = fetcher.mock.calls[1]!;
    expect(post).toMatchObject({ method: 'POST', redirect: 'manual', headers: { Cookie: COOKIE, 'X-Requested-With': 'XMLHttpRequest',
      Referer: SPEDIRECOMODO_PAGE, 'User-Agent': 'SyntheticHost/1.0' } });
    expect(Object.fromEntries(new URLSearchParams(String(post!.body)))).toEqual({ TrackingNumber: ORDER, FromDate: '', AtDate: '',
      ConfirmPrintLdv: 'false', ConfirmPrintAllLdv: 'false', __RequestVerificationToken: TOKEN });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'spedirecomodo', step: 'direct', outcome: 'ok' }));
  });

  it('reads the order\'s rows, newest first, on their wall clocks', () => {
    const result = parseSpedireComodo(fixture('delivered'), ORDER);
    expect(result).toMatchObject({
      status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'LA SPEDIZIONE E\' STATA CONSEGNATA AL DESTINATARIO', last_update: null, last_update_local: '2021-06-21T12:48',
      expected_delivery: null, service_name: 'Servizio Espresso Nazionale', receiver_address: '00000 Destinatario (XX)', weight_kg: 1,
    });
    expect(viewerText(result)).not.toContain('00000 Destinatario');
    expect(result.events!.map((event) => [event.local_time, event.description, event.stage])).toEqual([
      ['2021-06-21T12:48', 'LA SPEDIZIONE E\' STATA CONSEGNATA AL DESTINATARIO', 'delivered'],
      ['2021-06-21T08:00', 'LA SPEDIZIONE E\' STATA MESSA IN CONSEGNA', 'out_for_delivery'],
      ['2021-06-18T23:59', 'SPEDIZIONE PARTITA', 'in_transit'],
      ['2021-06-18T18:07', 'RITIRATO', 'accepted'],
      ['2021-06-18T07:43', 'IN RITIRO', 'registered'],
      ['2021-06-17T23:34', 'CONFERMATO', 'registered'],
      ['2021-06-17T23:33', 'RICEVUTO', 'registered'],
      ['2021-06-17T17:52', 'ORDINE NON MODIFICABILE', 'registered'],
    ]);
    // The sender's town and the parcel's dimensions are not read.
    expect(JSON.stringify(result)).not.toMatch(/Mittente|Colli|36x36/);
  });

  it('reads the recipient\'s town and one parcel\'s weight only in the forms the block writes', () => {
    const block = fixture('delivered');
    const read = (from: string, to: string) => parseSpedireComodo(block.replace(from, to), ORDER);
    expect(read('Destinatario (XX) 00000', 'San Donà (VE)')).toMatchObject({ receiver_address: 'San Donà (VE)' });
    expect(read('N° 1 Colli 1 Kg', 'N° 1 Colli 2,5 Kg')).toMatchObject({ weight_kg: 2.5 });
    for (const other of ['N° 2 Colli 1 Kg', 'N° 1 Colli Kg', 'N° 1 Colli 0 Kg']) expect(read('N° 1 Colli 1 Kg', other)).not.toHaveProperty('weight_kg');
    for (const other of ['', '() 00000', '(XX) 00000']) expect(read('Destinatario (XX) 00000', other)).not.toHaveProperty('receiver_address');
  });

  it('says an order is not found only when the site names it', async () => {
    await expect(carrier(routed(() => html(fixture('missing')))).track({ number: UNKNOWN }))
      .rejects.toMatchObject({ name: 'NotFoundError', kind: 'not_found' });
    expect(() => parseSpedireComodo(fixture('missing'), '0000002A')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseSpedireComodo(fixture('delivered'), '2013965D')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('keeps a refused token, a refusal, a block page and a changed page apart from a missing order', async () => {
    const refusedToken = '{"Success":false,"ErrorCode":403,"ErrorMessage":"Invalid security token. Please refresh the page and try again."}';
    await expect(carrier(routed(() => html(refusedToken, 403))).track({ number: ORDER })).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(carrier(routed(() => html('', 403))).track({ number: ORDER })).rejects.toMatchObject({ name: 'ChallengeError' });
    await expect(carrier(routed(() => html(''), () => html('', 429))).track({ number: ORDER })).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(carrier(routed(() => html(''), () => html('', 302, { Location: '/' }))).track({ number: ORDER }))
      .rejects.toMatchObject({ kind: 'transport' });
    const challenge = '<html><head><title>Just a moment...</title></head><body><script>window._cf_chl_opt={}</script></body></html>';
    expect(() => parseSpedireComodoForm(challenge)).toThrow(expect.objectContaining({ name: 'ChallengeError' }));
    expect(() => parseSpedireComodoForm('<html><body></body></html>')).toThrow(expect.objectContaining({ kind: 'schema' }));
    // A page without the anti-forgery cookie opens no session.
    await expect(carrier(routed(() => html(fixture('delivered')), () => html(`<input name="__RequestVerificationToken" value="${TOKEN}">`)))
      .track({ number: ORDER })).rejects.toMatchObject({ kind: 'indeterminate' });
    expect(() => parseSpedireComodo('<html><body></body></html>', ORDER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseSpedireComodo(fixture('delivered').replace('21/06/2021 12:48', '31/02/2021 12:48'), ORDER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('refuses a number that is no order number without a request', async () => {
    const fetcher = routed(() => html(fixture('delivered')));
    for (const number of ['', '2013964', 'D2013964', '20139640000D', '2013964-DD']) {
      await expect(carrier(fetcher).track({ number })).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeSpedireComodoNumber('2013 964-d')).toBe(ORDER);
  });

  it('tries a read that hangs once more in a new session, and ends inside the budget', async () => {
    fakeBudgetClock();
    const recovered = delayedFetcher([{ afterMs: Infinity }, { afterMs: 30, reply: form }, { afterMs: 20, reply: () => html(fixture('delivered')) }]);
    const answered = carrier(recovered.fetcher).track({ number: ORDER }, { budgetMs: 400 });
    await vi.advanceTimersByTimeAsync(250);
    await expect(answered).resolves.toMatchObject({ current_stage: 'delivered' });
    // Half of the budget, then the retry within the rest.
    expect(recovered.ended).toEqual([200, 230, 250]);
    const started = performance.now();
    const hanging = delayedFetcher([{ afterMs: Infinity }, { afterMs: Infinity }]);
    const spent = expect(carrier(hanging.fetcher).track({ number: ORDER }, { budgetMs: 120 })).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(120);
    await spent;
    expect(hanging.fetcher).toHaveBeenCalledTimes(2);
    expect(hanging.ended.map((at) => at - started)).toEqual([60, 120]);
  });

  it('routes an order the caller names SpedireComodo\'s to the adapter, and dates its rows on Italy\'s clock', async () => {
    const tracker = createTracker({ fetcher: routed(() => html(fixture('delivered'))), providers: [], env: {} });
    const answer = await tracker.track({ number: ORDER, carrier: 'spedirecomodo' }, { budgetMs: 3000 });
    expect(answer).toMatchObject({ carrier: 'spedirecomodo', source: 'spedirecomodo', result: { current_stage: 'delivered' } });
    expect(answer.result.events[0]).toMatchObject({ local_time: '2021-06-21T12:48', time: '2021-06-21T12:48:00+02:00' });
    expect(answer.result.events.at(-1)).toMatchObject({ local_time: '2021-06-17T17:52', time: '2021-06-17T17:52:00+02:00' });
    // Detection does not claim the shape, which GLS's track ids share.
    expect(detectCarrierMatch(ORDER).carrier).not.toBe('spedirecomodo');
  });

  it('reads the order number from the share link the tracking page gives, and from the search\'s address', () => {
    for (const url of [`https://www.spedirecomodo.it/Tracking/GetTracking#TrackingNumber=${ORDER}`,
      `https://www.spedirecomodo.it/Tracking/Track?trackingNumber=${ORDER}`]) {
      expect(parseTrackingInput(url), url).toMatchObject({ trackingNumber: ORDER, carrier: 'spedirecomodo' });
    }
  });
});

describe('SpedireComodo status vocabulary', () => {
  it('records every status the map knows with the stage it gives', () => {
    for (const entry of statuses.entries as { wording: string; stage: string }[]) {
      expect(statusMap.stage(null, entry.wording), entry.wording).toBe(entry.stage);
      expect(spedireComodoStage(entry.wording), entry.wording).toEqual({ stage: entry.stage, source: 'carrier_map' });
    }
    expect(statusMapAnswer({ carrier: 'spedirecomodo', providerCode: null, description: 'La spedizione e’ stata messa in consegna' }))
      .toEqual({ kind: 'mapped', stage: 'out_for_delivery' });
  });
});
