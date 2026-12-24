import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, BUHO_LOOKUP, BUHO_PAGE, BuhoTracker, normalizeBuhoNumber, parseBuhoReply } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
// The public sample whose reply is found.json.
const NUMBER = '191189574928';
const OTHER = 'BH1234567890';
const json = (body: string, status = 200) => () => new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const answer = (data: unknown) => JSON.stringify({ code: 'success', data });

describe('Búho Logistics replies', () => {
  it('reads the status and the incidents newest first on their wall clocks, without who took the parcel', () => {
    const result = parseBuhoReply(found, NUMBER);
    expect(result.events!.map(({ local_time, description, stage, provider_code }) => [local_time, description, stage, provider_code ?? null])).toEqual([
      ['2024-06-12T20:19:00', 'Entregada En Sucursal', 'delivered', 'successful'],
      ['2024-06-03T16:57:00', 'Intento de entrega sin causa reportada', 'failed_attempt', null],
      ['2024-05-27T14:00:00', 'Intento de entrega sin causa reportada', 'failed_attempt', null],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Entregada En Sucursal', last_update: null, last_update_local: '2024-06-12T20:19:00', expected_delivery: null,
      delivery_carrier: 'paquetexpress', delivery_tracking_number: NUMBER, summary_only: true });
    // A branch's code in place of a name says nobody took it.
    expect(JSON.stringify(result)).not.toMatch(/recibi|PBC01|251190228780|DEV /);
  });

  it('names who took a delivered parcel in its own field', () => {
    const taken = { status_text: 'Entregado, recibió PERSONA EJEMPLO', signed: 'PERSONA EJEMPLO', last_update: '2026-03-03 12:00:00' };
    const result = parseBuhoReply(answer({ ...taken, status: 'successful' }), OTHER);
    expect(result).toMatchObject({ last_status_text: 'Entregado', signed_by: 'PERSONA EJEMPLO' });
    expect(viewerText(result)).not.toContain('PERSONA EJEMPLO');
    expect(parseBuhoReply(answer({ ...taken, status: 'started' }), OTHER)).not.toHaveProperty('signed_by');
  });

  it('stages the status by its code, else by its wording, and words a bare code as the page’s rail does', () => {
    expect(parseBuhoReply(answer({ status: 'started', status_text: 'En tránsito', last_update: '2026-03-02 09:30:00' }), OTHER))
      .toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'En tránsito' });
    expect(parseBuhoReply(answer({ status: 'order_created', status_text: '', last_update: '2026-03-01 08:00:00' }), OTHER))
      .toMatchObject({ status: 'pending', current_stage: 'registered', last_status_text: 'Orden recibida' });
    expect(parseBuhoReply(answer({ status: 'unknown_code', status_text: 'Entregado', last_update: '2026-03-03 12:00:00' }), OTHER))
      .toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'wording:language' });
    // Without a date, the status stands without a row.
    expect(parseBuhoReply(answer({ status: 'return', status_text: 'Devolución en proceso', last_update: null }), OTHER))
      .toMatchObject({ status: 'exception', current_stage: 'returned', last_status_text: 'Devolución en proceso', provider_code: 'return', events: [] });
  });

  it('names the delivery carrier only when its number fits the carrier', () => {
    expect(parseBuhoReply(answer({ status: 'started', carrier: 'PAQUETEXPRESS', last_update: '2026-03-02 09:30:00' }), OTHER))
      .not.toHaveProperty('delivery_carrier');
    expect(parseBuhoReply(found.replace('PAQUETEXPRESS', 'Unknown Parcel Co'), NUMBER)).not.toHaveProperty('delivery_carrier');
  });

  it('reads the explicit answer as not found, failures and other numbers as inconclusive', () => {
    expect(() => parseBuhoReply(missing, OTHER, 401)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    for (const [body, status] of [[JSON.stringify({ status: { code: 'error', message: 'Internal error' } }), 401],
      [JSON.stringify({ message: 'Unauthorized' }), 401], [JSON.stringify({ code: 'error', data: null }), 200],
      [answer({ tracking_number: '191189574929', status: 'started' }), 200]] as const) {
      expect(() => parseBuhoReply(body, NUMBER, status), body).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
  });

  it('reads an order without status or incidents as without history, and other replies as schema errors', () => {
    expect(() => parseBuhoReply(answer({ tracking_number: OTHER, status: null }), OTHER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    for (const body of ['<html></html>', '[]', answer(null), answer({ status: 'started', incident_history: {} }),
      answer({ status: 'started', last_update: 'soon' }), answer({ incident_history: ['x'] }),
      answer({ incident_history: [{ date: '2026-02-30 10:00:00', type: 'Intento de entrega' }] })]) {
      expect(() => parseBuhoReply(body, OTHER), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes 4 to 40 letters, digits and hyphens with a digit', () => {
    expect(normalizeBuhoNumber(` ${OTHER.toLowerCase()} `)).toBe(OTHER);
    for (const other of ['B12', 'BUHOLOGISTICS', `${OTHER},${OTHER}`, '1'.repeat(41)]) {
      expect(() => normalizeBuhoNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['Búho Logistics', 'Buho Logistics']) expect(carrierIdFromName(name), name).toBe('buho-logistics');
    for (const number of [NUMBER, OTHER]) expect(detectCarrierMatch(number).candidates ?? [], number).not.toContain('buho-logistics');
  });
});

describe('Búho Logistics tracker', () => {
  const tracker = (reply: () => Response, number = NUMBER) => {
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      expect([String(url), init?.method, init?.body, new Headers(init?.headers).get('referer')])
        .toEqual([BUHO_LOOKUP, 'POST', JSON.stringify({ tracking_id: number }), BUHO_PAGE]);
      return reply();
    });
    return { fetcher, tracker: new BuhoTracker({ fetcher, recorder: NOOP_RECORDER }) };
  };

  it('posts the number as the page does and reads its answers', async () => {
    expect(BUHO_LOOKUP).toBe('https://api.tracking.buhologistics.com/tracking/orderstatus');
    await expect(tracker(json(found)).tracker.fetch(NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    await expect(tracker(json(missing, 401), OTHER).tracker.fetch(OTHER)).rejects.toMatchObject({ kind: 'not_found' });
    const { fetcher } = tracker(json(missing, 401), OTHER);
    await expect(adapter(environment(fetcher)).recognize!(OTHER)).resolves.toEqual({ known: false });
  });

  it('reads blocked, limited and moved answers', async () => {
    await expect(tracker(json('<html><title>Just a moment...</title></html>', 403)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker(json('{}', 429)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(tracker(json('<html></html>', 404)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
  });
});
