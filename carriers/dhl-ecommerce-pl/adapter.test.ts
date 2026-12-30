import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../app.js';
import { InvalidInputError } from '../../core/errors/index.js';
import { normalizeCarrierResult, type CarrierResult } from '../../core/result/index.js';
import { withoutWrittenAhead } from '../../core/result/partial.js';
import { STAGES } from '../../core/status/index.js';
import { TrawlClient } from '../../core/transport/trawl.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import fixture from './fixtures/delivered.json' with { type: 'json' };
import statuses from './statuses.json' with { type: 'json' };
import { DhlEcommercePlTracker, adapter, solveDhlEcommercePlChallenge } from './adapter.js';
import { dhlEcommercePlBookedDay, normalizeDhlEcommercePlNumber, parseDhlEcommercePl, parseDhlEcommercePlChallenge, parseDhlEcommercePlRejection } from './parser.js';
import { dhlEcommercePlStatus, dhlPolandScanStage, statusMap } from './status.js';

const NUMBER = 'JJD000039999999000000000000';
const WAYBILL = '99999999990';
const SALT = '0123456789abcdef01234567?expires=4102444800';
const SECRET = 4321;
const clone = () => structuredClone(fixture);
const shipment = (payload: ReturnType<typeof clone>) => payload[0]!.shipments[0]! as Record<string, unknown>;
const environment = (fetcher: typeof fetch) => ({ trawl: null, browserExecutablePath: null, recorder: NOOP_RECORDER, env: {}, fetcher });
const challenge = (secret = SECRET, maxnumber = 100_000) => ({ algorithm: 'SHA-256',
  challenge: createHash('sha256').update(SALT + secret).digest('hex'), salt: SALT, signature: 'ab'.repeat(32), maxnumber });
const never = new AbortController().signal;
/** A portal that issues a solvable challenge and gives `answer` to the lookup. */
const portal = (answer: () => Response, seen: { url: string; init?: RequestInit }[] = []): typeof fetch => async (url, init) => {
  seen.push({ url: String(url), init });
  return String(url).endsWith('/auth/captcha/challenge') ? Response.json(challenge()) : answer();
};

describe('DHL eCommerce Poland parser', () => {
  it('reads a delivered parcel as its current status and names its sender', () => {
    const result = normalizeCarrierResult(parseDhlEcommercePl(clone(), NUMBER));
    expect(result.status).toBe('delivered');
    expect(result.current_stage).toBe('delivered');
    expect(result.last_status_text).toBe('Parcel has been delivered');
    expect(result.last_update).toBe('2026-03-04T09:15:00Z');
    expect(result.delivered_at).toBe('2026-03-04T09:15:00Z');
    expect(result.expected_delivery).toBeNull();
    expect(result.summary_only).toBe(true);
    expect(result.events).toEqual([]);
    expect(result.sender_name).toBe('Example Sender');
    expect(JSON.stringify(result)).not.toMatch(/dhl24/);
    const unnamed = clone(); shipment(unnamed).sender = ' ';
    expect(parseDhlEcommercePl(unnamed, NUMBER)).not.toHaveProperty('sender_name');
  });

  it('names who signed for a delivery from its description', () => {
    const signed = (description: string, change = {}) => {
      const payload = clone();
      Object.assign(shipment(payload), { description, ...change });
      return parseDhlEcommercePl(payload, NUMBER);
    };
    const words = 'Courier has delivered the shipment.<br />Parcel has been collected via recipient’s signature:  J. Example. Thanks for choosing DHL. We will be happy to deliver next parcel.';
    expect(signed(words)).toMatchObject({ signed_by: 'J. Example', last_status_text: 'Parcel has been delivered' });
    expect(viewerText(signed(words))).not.toContain('J. Example');
    expect(signed(words.replace('J. Example', ''))).not.toHaveProperty('signed_by');
    expect(parseDhlEcommercePl(clone(), NUMBER)).not.toHaveProperty('signed_by');
    expect(signed(words, { status: 'TT_NEW_CODE', timelineStep: 'ReturnToSender' })).not.toHaveProperty('signed_by');
  });

  it('times a return by its receipt at the sender without calling it a delivery', () => {
    const payload = clone();
    Object.assign(shipment(payload), { status: 'TT_DOR_ZWN', timelineStep: 'DeliveredToSender', step: 'The parcel has returned to Sender',
      receiptDateUtc: '2026-03-09T10:00:00Z', deliveryDateUtc: '2026-03-09T10:00:00Z', planOfDeliveryFromUtc: '2026-03-03T23:00:00Z' });
    const result = parseDhlEcommercePl(payload, NUMBER);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'returned', last_update: '2026-03-09T10:00:00Z', expected_delivery: null });
    expect(result).not.toHaveProperty('delivered_at');
    // Until then the parcel is on its way back.
    Object.assign(shipment(payload), { status: 'TT_NEW_CODE', timelineStep: 'ReturnToSender', step: 'Return to the Sender', receiptDateUtc: null });
    expect(parseDhlEcommercePl(payload, NUMBER)).toMatchObject({ status: 'exception', current_stage: 'exception', last_update: null, expected_delivery: null });
  });

  it('reads a receipt still to come as a plan: the return is on its way back, without a time', () => {
    const payload = clone();
    Object.assign(shipment(payload), { status: 'TT_DOR_ZWN', timelineStep: 'DeliveredToSender', step: 'The parcel has returned to Sender',
      receiptDateUtc: '2026-03-09T10:00:00Z', deliveryDateUtc: '2026-03-09T10:00:00Z' });
    const before = Date.parse('2026-03-08T12:00:00Z');
    expect(parseDhlEcommercePl(payload, NUMBER, 'en', before)).toMatchObject({ status: 'exception',
      current_stage: 'exception', last_status_text: 'Delivery in the way to the Sender',
      last_update: null, expected_delivery: null, written_ahead: ['2026-03-09T10:00:00Z'],
      planned_events: [{ time: '2026-03-09T10:00:00Z', description: 'The parcel has returned to Sender', stage: 'returned' }] });
    expect(parseDhlEcommercePl(payload, NUMBER, 'pl', before).last_status_text).toBe('Przesyłka w trakcie zwrotu do Nadawcy');
    // A clock a few minutes fast is no plan, and once the time has passed the return is over.
    for (const readAt of ['2026-03-09T09:57:00Z', '2026-03-09T10:30:00Z']) {
      expect(parseDhlEcommercePl(payload, NUMBER, 'en', Date.parse(readAt))).toMatchObject({ current_stage: 'returned',
        last_status_text: 'The parcel has returned to Sender', last_update: '2026-03-09T10:00:00Z' });
      expect(parseDhlEcommercePl(payload, NUMBER, 'en', Date.parse(readAt))).not.toHaveProperty('written_ahead');
    }
    // 17TRACK relays the plan as a scan, in its own words: no scan either.
    const relayed = { events: [{ time: '2026-03-09T10:00:00.000Z', provider_time_iso: '2026-03-09T11:00:00+01:00', stage: 'returned', description: 'Shipment returned to sender' },
      { time: '2026-03-08T07:00:00.000Z', stage: 'in_transit', description: 'Terminal' }] } as CarrierResult;
    expect(withoutWrittenAhead(relayed, parseDhlEcommercePl(payload, NUMBER, 'en', before).written_ahead ?? [])?.events).toHaveLength(1);
    // A delivery keeps the stage DHL gives it, but not a time that has not come.
    const delivered = parseDhlEcommercePl(clone(), NUMBER, 'en', Date.parse('2026-03-04T00:00:00Z'));
    expect(delivered).toMatchObject({ current_stage: 'delivered', last_update: null });
    expect(delivered).not.toHaveProperty('delivered_at');
    expect(delivered).not.toHaveProperty('written_ahead');
  });

  it('names the waybill of a parcel asked for by another number', () => {
    const own = (shipmentNumber: unknown, asked = NUMBER) => {
      const payload = clone();
      payload[0]!.number = asked;
      shipment(payload).shipmentNumber = shipmentNumber;
      return parseDhlEcommercePl(payload, asked);
    };
    expect(own(WAYBILL)).toMatchObject({ canonical_tracking_number: WAYBILL });
    expect(own(WAYBILL, WAYBILL)).not.toHaveProperty('canonical_tracking_number');
    for (const none of ['', null, '9999', NUMBER]) expect(own(none), String(none)).not.toHaveProperty('canonical_tracking_number');
  });

  it('reads the same shipment asked for by its waybill, in any letter case', () => {
    const payload = clone();
    payload[0]!.number = WAYBILL;
    payload[0]!.numberType = 'Shipment';
    expect(parseDhlEcommercePl(payload, WAYBILL).current_stage).toBe('delivered');
    const lower = clone();
    lower[0]!.number = NUMBER.toLowerCase();
    expect(parseDhlEcommercePl(lower, NUMBER).current_stage).toBe('delivered');
  });

  it('files an unrecorded code under its timeline step, without a time, and keeps the planned delivery', () => {
    const payload = clone();
    Object.assign(shipment(payload), { status: 'TT_LK', timelineStep: 'Delivery', step: '', title: 'Out with the courier',
      receiptDateUtc: null, planOfDeliveryFromUtc: '2026-03-04T23:30:00Z', planOfDeliveryToUtc: '2026-03-05T11:00:00Z' });
    const result = parseDhlEcommercePl(payload, NUMBER);
    expect(result).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', last_update: null,
      expected_delivery_from: '2026-03-05T00:30:00+01:00', expected_delivery: '2026-03-05T12:00:00+01:00' });
    expect(result.delivered_at).toBeUndefined();
    expect(result).toMatchObject({ last_status_text: 'Out with the courier', summary_only: true, events: [] });
    expect(dhlEcommercePlStatus('TT_NEW_CODE', 'Route')).toEqual({ description: 'On its way', stage: 'in_transit' });
    expect(dhlEcommercePlStatus('TT_NEW_CODE', 'Somewhere')).toEqual({ description: 'Tt new code' });
    expect(dhlEcommercePlStatus('TT_NEW_CODE', 'None')).toEqual({ description: 'Shipment preparation' });
    // A locker or point holding the parcel keeps the timeline on For delivery; the sentence says it waits there.
    for (const sentence of ['Przesyłka czeka na odbiór', 'Parcel is waiting to be collected']) {
      expect(dhlEcommercePlStatus('TT_NEW_CODE', 'Delivery', sentence)).toEqual({ description: sentence, stage: 'ready_for_pickup' });
    }
  });

  it('takes a parcel the sentence says is on its way as in transit, though the timeline still stands on its first step', () => {
    for (const title of ['The shipment is on its way', 'Przesyłka jest już w drodze']) {
      const payload = clone();
      Object.assign(shipment(payload), { status: 'TT_NEW_CODE', timelineStep: 'Sent', step: '', title, receiptDateUtc: null });
      expect(parseDhlEcommercePl(payload, NUMBER), title).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: title });
      expect(statusMapAnswer({ carrier: 'dhl-ecommerce-pl', description: title })).toEqual({ kind: 'mapped', stage: 'in_transit' });
      expect(dhlEcommercePlStatus('TT_NEW_CODE', 'Delivery', title).stage).toBe('out_for_delivery');
      expect(dhlEcommercePlStatus('TT_NEW_CODE', 'None', title)).not.toHaveProperty('stage');
    }
    expect(dhlEcommercePlStatus('TT_NEW_CODE', 'Sent')).toEqual({ description: 'Posted', stage: 'registered' });
  });

  it('leaves a redirect at the timeline\'s step, which can come before the parcel is posted', () => {
    const redirected = (timelineStep: string, dateOfPostingUtc: string | null = '2026-03-01T23:00:00Z') => {
      const payload = clone();
      Object.assign(shipment(payload), { status: 'TT_PRZEKIERUJ', timelineStep, step: 'Parcel has been redirected', receiptDateUtc: null, dateOfPostingUtc });
      return parseDhlEcommercePl(payload, NUMBER);
    };
    const unposted = redirected('None');
    expect(unposted).toMatchObject({ status: 'pending', last_status_text: 'Parcel has been redirected' });
    expect(unposted).not.toHaveProperty('current_stage');
    expect(redirected('Route')).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    // The timeline can say it is on its way for some hours before the sender posts it.
    const early = redirected('Route', null);
    expect(early).toMatchObject({ status: 'pending', last_status_text: 'Parcel has been redirected' });
    expect(early).not.toHaveProperty('current_stage');
    // A row stored on those words goes back to the stage before it.
    for (const description of ['Parcel redirected', 'Parcel has been redirected']) {
      expect(statusMapAnswer({ carrier: 'dhl-ecommerce-pl', description })).toMatchObject({ kind: 'intentional_gap' });
    }
  });

  it('gives no delivery day for the statuses the portal hides it for', () => {
    const day = (status: string) => {
      const payload = clone();
      Object.assign(shipment(payload), { status, timelineStep: 'Route', receiptDateUtc: null, deliveryDateUtc: '2026-03-04T23:00:00Z' });
      return parseDhlEcommercePl(payload, NUMBER).expected_delivery;
    };
    for (const status of ['TT_DWP', 'TT_DWP_INT', 'TT_MAG', 'TT_MAG_INT', 'TT_DWP_PUNKT', 'TT_PRZEKIERUJ']) expect(day(status), status).toBeNull();
    for (const status of ['TT_LK', 'TT_NEW_CODE']) expect(day(status), status).toBe('2026-03-05');
  });

  it('plans the delivery by the portal’s hours on the Polish clock, else by its day', () => {
    const planned = (plan: Record<string, unknown>) => {
      const payload = clone();
      Object.assign(shipment(payload), { status: 'TT_LK', timelineStep: 'Delivery', step: 'With delivery courier', receiptDateUtc: null, ...plan });
      return normalizeCarrierResult(parseDhlEcommercePl(payload, NUMBER));
    };
    // The hours are instants on Poland's clock, in winter and in summer.
    expect(planned({ deliveryDateUtc: '2026-03-04T23:00:00Z', planOfDeliveryFromUtc: '2026-03-05T07:00:00Z', planOfDeliveryToUtc: '2026-03-05T11:00:00Z' }))
      .toMatchObject({ expected_delivery_from: '2026-03-05T08:00:00+01:00', expected_delivery: '2026-03-05T12:00:00+01:00' });
    expect(planned({ planOfDeliveryFromUtc: '2026-07-06T13:00:00Z', planOfDeliveryToUtc: '2026-07-06T16:00:00Z', deliveryUpToUtc: '2026-07-06T16:00:00Z' }))
      .toMatchObject({ expected_delivery_from: '2026-07-06T15:00:00+02:00', expected_delivery: '2026-07-06T18:00:00+02:00' });
    // Hours that close before they open give the closing day.
    const inverted = planned({ planOfDeliveryFromUtc: '2026-03-05T11:00:00Z', planOfDeliveryToUtc: '2026-03-05T07:00:00Z' });
    expect(inverted.expected_delivery).toBe('2026-03-05');
    expect(inverted).not.toHaveProperty('expected_delivery_from');
    // Without both hours, the start's day, else the delivery day, read on the Polish clock.
    for (const [plan, day] of [
      [{ planOfDeliveryFromUtc: '2026-03-04T23:30:00Z' }, '2026-03-05'],
      [{ deliveryDateUtc: '2026-03-04T23:00:00Z', planOfDeliveryToUtc: '2026-03-05T11:00:00Z' }, '2026-03-05'],
      [{ deliveryDateUtc: '2026-03-04T23:00:00Z' }, '2026-03-05'],
      [{}, null],
    ] as const) {
      const result = planned(plan);
      expect(result.expected_delivery).toBe(day);
      expect(result).not.toHaveProperty('expected_delivery_from');
    }
  });

  it('reads absence only from an entry without a number type', () => {
    expect(() => parseDhlEcommercePl([{ number: WAYBILL, shipments: [] }], WAYBILL)).toThrowError(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseDhlEcommercePl([{ number: WAYBILL, numberType: 'AllegroDelivery', shipments: [] }], WAYBILL))
      .toThrowError(expect.objectContaining({ kind: 'invalid_input', reason: 'other_carrier' }));
    expect(() => parseDhlEcommercePl([{ number: WAYBILL, numberType: 'Order', shipments: [] }], WAYBILL))
      .toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('requires the answer to name the requested number and one shipment', () => {
    const wrong = clone();
    wrong[0]!.number = 'JJD000039999999000000000001';
    expect(() => parseDhlEcommercePl(wrong, NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseDhlEcommercePl([...clone(), ...clone()], NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseDhlEcommercePl({}, NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    const several = clone();
    several[0]!.shipments.push(structuredClone(several[0]!.shipments[0]!));
    expect(() => parseDhlEcommercePl(several, NUMBER)).toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
    const codeless = clone();
    shipment(codeless).status = { code: 'TT_DOR' };
    expect(() => parseDhlEcommercePl(codeless, NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads a refusal of the number only from the portal\'s own error', () => {
    expect(() => parseDhlEcommercePlRejection({ errors: { number1: ['invalid'] }, code: 422 })).toThrowError(expect.objectContaining({ kind: 'invalid_input' }));
    expect(() => parseDhlEcommercePlRejection({ message: 'Unprocessable' })).toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('accepts what the portal\'s form takes and leaves Allegro Delivery numbers out', () => {
    expect(normalizeDhlEcommercePlNumber('jjd 0000 3999 9999 0000 0000 0000')).toBe(NUMBER);
    expect(normalizeDhlEcommercePlNumber(' 999-9999-9990 ')).toBe(WAYBILL);
    expect(() => normalizeDhlEcommercePlNumber('1234567890')).toThrow(InvalidInputError);
    expect(() => normalizeDhlEcommercePlNumber('9'.repeat(35))).toThrow(InvalidInputError);
    expect(() => normalizeDhlEcommercePlNumber('ABCDEFGHIJKL')).toThrow(InvalidInputError);
    expect(() => normalizeDhlEcommercePlNumber('AD000000000000000')).toThrowError(expect.objectContaining({ reason: 'other_carrier' }));
    expect(() => normalizeDhlEcommercePlNumber('AD00')).toThrowError(expect.objectContaining({ reason: undefined }));
  });

  it('gives every recorded code its wording and a known stage, and every recorded scan its stage', () => {
    for (const entry of statuses.entries) {
      if (!('unmapped' in entry)) expect(STAGES).toContain(entry.stage);
      if ('code' in entry && entry.code) expect(dhlEcommercePlStatus(entry.code, 'Unknown')).toEqual({ description: entry.wording, stage: entry.stage });
      else {
        expect(dhlPolandScanStage(entry.wording), entry.wording).toBe(entry.stage);
        expect(statusMap.stage(null, entry.wording.toLowerCase())).toBe(entry.stage);
      }
    }
  });
});

describe('DHL eCommerce Poland request challenge', () => {
  it('finds the number behind the challenge and returns it with the signed challenge', async () => {
    const task = parseDhlEcommercePlChallenge(challenge());
    const proof = await solveDhlEcommercePlChallenge(task, never, performance.now() + 10_000, 10_000);
    expect(JSON.parse(Buffer.from(proof, 'base64').toString())).toEqual({ algorithm: 'SHA-256', challenge: task.challenge,
      number: SECRET, salt: SALT, signature: task.signature });
  });

  it('gives up on a challenge without a solution, and stops when cancelled', async () => {
    const unsolvable = parseDhlEcommercePlChallenge(challenge(5_000, 3_000));
    await expect(solveDhlEcommercePlChallenge(unsolvable, never, performance.now() + 10_000, 10_000)).rejects.toMatchObject({ kind: 'indeterminate' });
    const cancelled = new AbortController();
    cancelled.abort();
    await expect(solveDhlEcommercePlChallenge(parseDhlEcommercePlChallenge(challenge(90_000)), cancelled.signal, performance.now() + 10_000, 10_000))
      .rejects.toMatchObject({ name: 'AbortError' });
    await expect(solveDhlEcommercePlChallenge(parseDhlEcommercePlChallenge(challenge(90_000)), never, performance.now() - 1, 10_000))
      .rejects.toMatchObject({ kind: 'budget' });
  });

  it('refuses a challenge that is not the published form', () => {
    for (const change of [{ algorithm: 'SHA-512' }, { challenge: 'zz' }, { salt: 'not hex' }, { signature: 7 }, { maxnumber: 0 },
      { maxnumber: 1_000_001 }, { maxnumber: 1.5 }, { maxnumber: '100000' }]) {
      expect(() => parseDhlEcommercePlChallenge({ ...challenge(), ...change })).toThrowError(expect.objectContaining({ kind: 'schema' }));
    }
    expect(() => parseDhlEcommercePlChallenge('<html>')).toThrowError(expect.objectContaining({ kind: 'schema' }));
  });
});

describe('DHL eCommerce Poland adapter', () => {
  it('restarts the read with a fresh proof after a connection failure and records recovery', async () => {
    const requests: { url: string; init?: RequestInit }[] = [];
    let issued = 0;
    let lookedUp = 0;
    const fetcher: typeof fetch = async (url, init) => {
      requests.push({ url: String(url), init });
      if (String(url).endsWith('/auth/captcha/challenge')) return Response.json(challenge(++issued));
      if (++lookedUp === 1) throw new TypeError('Connection reset');
      return Response.json(clone());
    };
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new DhlEcommercePlTracker({ fetcher, recorder }).fetch(NUMBER, { budgetMs: 5000 }))
      .resolves.toMatchObject({ current_stage: 'delivered' });
    expect(issued).toBe(2);
    const proofs = requests.filter(row => row.init?.method === 'POST')
      .map(row => JSON.parse(String(row.init?.body))['captcha-payload']);
    expect(proofs[0]).not.toBe(proofs[1]);
    expect(recorder.step.mock.calls.map(([event]) => [event.step, event.outcome]))
      .toEqual([['direct', 'transport'], ['retry', 'ok']]);
  });

  it('keeps rate limits definitive and removes proof material from failed requests', async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const error = await new DhlEcommercePlTracker({ fetcher: portal(() => new Response('refused', { status: 429 }), calls) })
      .fetch(NUMBER).catch((value: unknown) => value);
    expect(error).toMatchObject({ kind: 'rate_limited' });
    expect(calls).toHaveLength(2);
    expect((error as { request?: unknown }).request).toBeUndefined();
    expect((error as { diagnostics?: unknown }).diagnostics).toBeUndefined();
    expect(JSON.stringify(error)).not.toContain(SALT);
  });

  it('solves the challenge, asks for the one number and returns a normalized parcel', async () => {
    const seen: { url: string; init?: RequestInit }[] = [];
    const result = normalizeCarrierResult(await new DhlEcommercePlTracker({ fetcher: portal(() => Response.json(clone()), seen) }).fetch(NUMBER.toLowerCase()));
    expect(result.current_stage).toBe('delivered');
    expect(seen.map((request) => [request.init?.method ?? 'GET', request.url])).toEqual([
      ['GET', 'https://mojdhl.pl/api/dhl/public/auth/captcha/challenge'], ['POST', 'https://mojdhl.pl/api/dhl/public/shipment/status']]);
    expect(seen.every((request) => request.init?.signal)).toBe(true);
    const body = JSON.parse(String(seen[1]!.init?.body));
    expect(Object.keys(body)).toEqual(['number1', 'captcha-payload']);
    expect(body.number1).toBe(NUMBER);
    expect(JSON.parse(Buffer.from(body['captcha-payload'], 'base64').toString()).number).toBe(SECRET);
    expect(new Headers(seen[1]!.init?.headers).get('accept-language')).toBe('en');
  });

  it('recognizes a known parcel and an absent one', async () => {
    const known = adapter(environment(portal(() => Response.json(clone()))));
    await expect(known.recognize?.(NUMBER)).resolves.toEqual({ known: true, lastActivityAt: '2026-03-04T09:15:00.000Z', finished: true });
    const unknown = adapter(environment(portal(() => Response.json([{ number: WAYBILL, shipments: [] }]))));
    await expect(unknown.recognize?.(WAYBILL)).resolves.toEqual({ known: false });
    await expect(unknown.track({ number: WAYBILL })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(unknown.recognize?.('AD000000000000000')).resolves.toEqual({ known: false });
  });

  it('recognizes a parcel booked and not scanned yet, by the last day gone by that its answer gives', async () => {
    const booked = (change: Record<string, unknown>) => {
      const payload = clone();
      Object.assign(shipment(payload), { status: 'TT_DWP_PUNKT', timelineStep: 'Sent', step: 'Posted', dateOfPostingUtc: null, receiptDateUtc: null, ...change });
      return payload;
    };
    const answer = (change: Record<string, unknown>) => adapter(environment(portal(() => Response.json(booked(change))))).recognize?.(NUMBER);
    await expect(answer({ deliveryUpToUtc: '2999-07-06T11:22:33Z' })).resolves.toEqual({ known: true, lastActivityAt: null });
    // A label whose days are long past stays known, and its day lets a consumer set it aside.
    await expect(answer({ deliveryUpToUtc: '2025-07-06T22:33:44Z' })).resolves.toEqual({ known: true, lastActivityAt: null, lastActivityLocal: '2025-07-07T00:00:00' });
    await expect(answer({ status: 'TT_DWP', timelineStep: 'None', dateOfPostingUtc: '2025-07-02T22:00:00Z' })).resolves.toMatchObject({ known: true, lastActivityLocal: '2025-07-03T00:00:00' });
    const readAt = Date.parse('2026-07-04T10:20:30Z');
    expect(dhlEcommercePlBookedDay(booked({ dateOfPostingUtc: '2026-07-02T22:00:00Z', deliveryUpToUtc: '2026-07-06T11:22:33Z' }), readAt)).toBe('2026-07-03');
    expect(dhlEcommercePlBookedDay(booked({}), readAt)).toBeUndefined();
    expect(dhlEcommercePlBookedDay([{ number: NUMBER, shipments: [] }], readAt)).toBeUndefined();
  });

  it('never reads a refusal, a rejected proof or a block page as a missing parcel', async () => {
    const answers = (answer: () => Response) => adapter(environment(portal(answer))).track({ number: WAYBILL });
    await expect(answers(() => Response.json([{ number: WAYBILL, numberType: 'AllegroDelivery', shipments: [] }]))).rejects.toMatchObject({ kind: 'invalid_input' });
    await expect(answers(() => Response.json({ errors: { number1: ['invalid'] }, code: 422 }, { status: 422 }))).rejects.toMatchObject({ kind: 'invalid_input' });
    await expect(answers(() => Response.json({ code: 400, message: 'Challenge has been verified before.' }, { status: 400 }))).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(answers(() => new Response('<html><body>Request Rejected</body></html>', { headers: { 'Content-Type': 'text/html' } }))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(answers(() => new Response('<html>Unprocessable</html>', { status: 422 }))).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(answers(() => Response.json([{ number: '99999999991', shipments: [] }]))).rejects.toMatchObject({ kind: 'schema' });
    await expect(answers(() => new Response('', { status: 429 }))).rejects.toMatchObject({ kind: 'rate_limited' });
  });

  it('stops at a challenge it cannot use, before any lookup', async () => {
    let calls = 0;
    const issuing = (body: () => Response) => adapter(environment(async () => { calls += 1; return body(); })).track({ number: WAYBILL });
    await expect(issuing(() => Response.json({ ...challenge(), algorithm: 'SHA-1' }))).rejects.toMatchObject({ kind: 'schema' });
    await expect(issuing(() => Response.json(challenge(5_000, 3_000)))).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(issuing(() => new Response('<html>Request Rejected</html>'))).rejects.toMatchObject({ kind: 'challenge' });
    expect(calls).toBe(3);
  });
});


describe('DHL Poland optional history enrichment', () => {
  const endpoint = 'https://sprawdz.dhl.com.pl/';
  const history = { number: WAYBILL, events: [{ date: '04.03.2026', time: '10:15', location: 'Example depot', description: 'Delivered to customer.' }] };
  const capture = { url: endpoint, status: 200, trackingNumberSubmitted: WAYBILL, body: JSON.stringify(history) };
  const browser = (responses = [capture], requests: unknown[] = []) => new TrawlClient('https://browser.example.test', async (_url, init) => {
    requests.push(JSON.parse(String(init?.body)));
    return Response.json({ success: true, tier: 2, statusCode: 200, html: '', capturedResponses: responses });
  });

  it('uses a validated waybill alias, enriches the summary and keeps HTTP recognition cheap', async () => {
    const requests: unknown[] = [];
    const client = adapter({ ...environment(portal(() => Response.json(clone()))), trawl: browser([capture], requests) });
    await expect(client.recognize?.(NUMBER)).resolves.toMatchObject({ known: true });
    expect(requests).toEqual([]);
    const result = await client.track({ number: NUMBER });
    expect(result).toMatchObject({ summary_only: false, current_stage: 'delivered', sender_name: 'Example Sender',
      last_update: '2026-03-04T09:15:00Z', delivered_at: '2026-03-04T09:15:00Z', events: [{ local_time: '2026-03-04T10:15:00' }] });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ url: `${endpoint}?sn=${WAYBILL}&lang=en-gb`, skipHttp: true, captureResponses: [endpoint] });
  });

  it('names who the history says took the parcel only while the portal calls it delivered', async () => {
    const taken = { ...capture, body: JSON.stringify({ ...history, events: [{ ...history.events[0], description: 'Delivered to customer. The shipment received by Jane Example' }] }) };
    const signer = async (change = {}) => {
      const payload = clone();
      Object.assign(shipment(payload), change);
      return (await adapter({ ...environment(portal(() => Response.json(payload))), trawl: browser([taken]) }).track({ number: NUMBER })).signed_by;
    };
    expect(await signer()).toBe('Jane Example');
    expect(await signer({ status: 'TT_DOR_ZWN', timelineStep: 'ReturnToSender' })).toBeUndefined();
  });

  it('asks the portal and the history page in Polish for a Polish reader and in English for any other', async () => {
    for (const [language, asked] of [['pl-PL', 'pl'], ['de', 'en'], [undefined, 'en']] as const) {
      const requests: unknown[] = [];
      const seen: { url: string; init?: RequestInit }[] = [];
      await adapter({ ...environment(portal(() => Response.json(clone()), seen)), trawl: browser([capture], requests) }).track({ number: NUMBER, language });
      expect(seen.map((request) => new Headers(request.init?.headers).get('accept-language'))).toEqual([asked, asked]);
      expect(requests).toEqual([expect.objectContaining({ url: `${endpoint}?sn=${WAYBILL}&lang=${asked === 'pl' ? 'pl-pl' : 'en-gb'}` })]);
    }
  });

  it('returns the already-confirmed summary with challenge provenance and no second proof', async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const result = await new DhlEcommercePlTracker({ fetcher: portal(() => Response.json(clone()), calls), trawl: browser([]), recorder }).fetch(NUMBER);
    expect(result).toMatchObject({ summary_only: true, events: [], current_stage: 'delivered' });
    expect(calls).toHaveLength(2);
    expect(recorder.step.mock.calls.map(([event]) => [event.step, event.outcome, event.fallbackReason]))
      .toEqual([['trawl', 'challenge', null], ['direct', 'ok', 'challenge']]);
  });

  it('does not trust a history for another shipment or erase its schema failure', async () => {
    const recorder = { ...NOOP_RECORDER, step: vi.fn() };
    const trawl = browser([{ ...capture, body: JSON.stringify({ ...history, number: '99999999991' }) }]);
    const result = await new DhlEcommercePlTracker({ fetcher: portal(() => Response.json(clone())), trawl, recorder }).fetch(NUMBER);
    expect(result.summary_only).toBe(true);
    expect(result.events).toEqual([]);
    expect(recorder.step.mock.calls[1]?.[0]).toMatchObject({ step: 'direct', fallbackReason: 'schema' });
  });

  it('does not start the browser for absent, ambiguous or rejected HTTP identities', async () => {
    for (const payload of [[{ number: NUMBER, shipments: [] }], [...clone(), ...clone()], [{ ...clone()[0], number: '99999999991' }]]) {
      const requests: unknown[] = [];
      const tracker = new DhlEcommercePlTracker({ fetcher: portal(() => Response.json(payload)), trawl: browser([capture], requests) });
      await expect(tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: expect.stringMatching(/not_found|schema/) });
      expect(requests).toEqual([]);
    }
  });

  it('falls back inside a small budget without launching a browser request', async () => {
    const requests: unknown[] = [];
    const tracker = new DhlEcommercePlTracker({ fetcher: portal(() => Response.json(clone())), trawl: browser([capture], requests) });
    await expect(tracker.fetch(NUMBER, { budgetMs: 1000 })).resolves.toMatchObject({ summary_only: true });
    expect(requests).toEqual([]);
  });
});
