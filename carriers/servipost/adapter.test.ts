import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, PAGE, UPDATE } from './adapter.js';
import { parseServipostUpdate, readServipostForm } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const page = fixture('page.html');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

/** The found update with other component state. */
function withState(fields: Record<string, unknown>, memo: Record<string, unknown> = {}): string {
  const reply = JSON.parse(found);
  const state = JSON.parse(reply.components[0].snapshot);
  reply.components[0].snapshot = JSON.stringify({ ...state, data: { ...state.data, ...fields }, memo: { ...state.memo, ...memo } });
  return JSON.stringify(reply);
}

/** A fetcher that serves the page with its session cookies, then the given update. */
function site(update: string, status = 200) {
  return vi.fn<typeof fetch>().mockImplementation(async (url) => (String(url) === PAGE
    ? new Response(page, { status: 200, headers: [['Content-Type', 'text/html; charset=UTF-8'],
      ['Set-Cookie', 'XSRF-TOKEN=eyJpdiI6IlRFU1QifQ%3D%3D; expires=Thu, 03 Dec 2026 07:00:00 GMT; Max-Age=7200; path=/; samesite=lax'],
      ['Set-Cookie', 'localizador_session=eyJpdiI6IlNFU1NJT04ifQ%3D%3D; expires=Thu, 03 Dec 2026 07:00:00 GMT; Max-Age=7200; path=/; httponly; samesite=lax']] })
    : new Response(update, { status })));
}

describe('ServiPost', () => {
  it('reads the form state and the session token from the page', () => {
    const form = readServipostForm(page);
    expect(form.token).toBe('PageCsrfTokenForTheOfflineTests000000000');
    expect(JSON.parse(form.snapshot)).toMatchObject({ data: { estado: null, consultaRealizada: false }, memo: { name: 'localizador-estado-form' } });
    expect(() => readServipostForm('<html><body>Mantenimiento</body></html>')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => readServipostForm('<title>Just a moment...</title>')).toThrow(expect.objectContaining({ kind: 'challenge' }));
  });

  it('reads the latest status as a summary without a clock, staged by the shared wording rules', () => {
    expect(parseServipostUpdate(found, ' sp2026030200001 ')).toEqual({ status: 'delivered', current_stage: 'delivered',
      current_stage_source: 'wording:language', last_status_text: 'Entregado', last_update: null, expected_delivery: null,
      summary_only: true, events: [] });
    expect(parseServipostUpdate(withState({ estado: 'Ausente' }), 'SP2026030200001')).toMatchObject({ current_stage: 'failed_attempt' });
    expect(parseServipostUpdate(withState({ estado: 'Pendiente de asignar' }), 'SP2026030200001'))
      .toMatchObject({ status: 'unknown', last_status_text: 'Pendiente de asignar', summary_only: true });
  });

  it('reads "No existe" as not found, and another code, an error or a lookup that did not run as inconclusive', () => {
    expect(() => parseServipostUpdate(missing, 'ZZ0000000001')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseServipostUpdate(missing, 'ZZ0000000002')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseServipostUpdate(withState({ errorMessage: 'No se ha podido realizar la consulta' }), 'SP2026030200001'))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseServipostUpdate(withState({ consultaRealizada: false, estado: null }), 'SP2026030200001'))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseServipostUpdate(withState({}, { errors: { 'data.localizador': ['validation.regex'] } }), 'SP2026030200001'))
      .toThrow(expect.objectContaining({ kind: 'invalid_input' }));
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', '{}', JSON.stringify({ components: [{ snapshot: '{' }] }), withState({ estado: 7 }), withState({ estado: ' ' }),
      withState({ data: [{}, { s: 'arr' }] }), withState({}, { name: 'other-form' }), withState({ errorMessage: 5 })]) {
      expect(() => parseServipostUpdate(body, 'SP2026030200001'), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('opens the page, then posts the form state with the code in its session, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = site(missing);
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'zz00 0000 0001' })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([PAGE, UPDATE]);
    const init = fetcher.mock.calls[1]![1]!;
    expect(init).toMatchObject({ method: 'POST' });
    expect(new Headers(init.headers).get('Cookie')).toBe('XSRF-TOKEN=eyJpdiI6IlRFU1QifQ%3D%3D; localizador_session=eyJpdiI6IlNFU1NJT04ifQ%3D%3D');
    const body = JSON.parse(String(init.body));
    expect(body).toMatchObject({ _token: 'PageCsrfTokenForTheOfflineTests000000000', components: [{ updates: { 'data.localizador': 'ZZ0000000001' },
      calls: [{ path: '', method: 'submit', params: [] }] }] });
    expect(body.components[0].snapshot).toBe(readServipostForm(page).snapshot);
    await expect(tracker.recognize!('ZZ0000000001')).resolves.toEqual({ known: false });
    await expect(adapter(environment(site(found))).recognize!('SP2026030200001')).resolves.toMatchObject({ known: true });
    for (const number of ['SP2026;0001', 'ABCDEFGH', 'S1']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    await expect(adapter(environment(site('', 429))).track({ number: 'SP2026030200001' })).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(adapter(environment(site('{"message":"This page has expired."}', 419))).track({ number: 'SP2026030200001' }))
      .rejects.toMatchObject({ kind: 'transport' });
  });
});
