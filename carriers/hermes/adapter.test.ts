import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IndeterminateError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import { resolveResult } from '../../core/result/resolve.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, HermesTracker, parseHermesTrackingResponse } from './adapter.js';
import { hermesStatus } from './status.js';

const WRONG_HERMES_NUMBER = '12345678';
const DELIVERED_NUMBER = '62100000000000000';

const fixture = (name: string): Record<string, unknown> => JSON.parse(
  readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'),
) as Record<string, unknown>;
const emptyOrder = () => fixture('empty-order');
const delivered = () => fixture('delivered');
const carrier = JSON.parse(
  readFileSync(new URL('./carrier.json', import.meta.url), 'utf8'),
) as { capabilities: string[]; timezone: string };
const capabilities = carrier.capabilities;

type Order = Record<string, unknown>;
const bodyOf = (payload: Record<string, unknown>) => payload.body as Record<string, unknown>;
/** The delivered fixture with a sender block, as the live reply carries one. */
function withSender(payload: Record<string, unknown>, versenderdaten: Record<string, unknown>) {
  bodyOf(payload).versenderdaten = versenderdaten;
  return payload;
}
/** The delivered fixture cut back to its tour scan, with order fields replaced. */
function onTour(order: Order) {
  const payload = delivered();
  const current = bodyOf(payload).auftragsdaten as Order;
  bodyOf(payload).auftragsdaten = {
    ...current,
    lieferdatum: null,
    ...order,
    statusjourneyDto: { auftragstatusdaten: [{
      sendungsstatusId: 430,
      sendungsstatus: 'Deine Sendung befindet sich auf Tour.',
      sendungsstatusBuchungszeitpunkt: '2026-10-12 07:10',
    }] },
  };
  return payload;
}

afterEach(() => vi.restoreAllMocks());

describe('Hermes no-data response', () => {
  it.each(['sendungsstatus', 'sendungsstatusBuchungszeitpunkt'])('rejects a structured %s field', (field) => {
    for (const value of [{ value: 'Delivered' }, ['Delivered'], 700]) {
      const event = { sendungsstatusId: 700, sendungsstatus: 'Delivered', sendungsstatusBuchungszeitpunkt: '2026-01-01 12:00', [field]: value };
      const payload = { auftragsdaten: { lieferscheinnummer: WRONG_HERMES_NUMBER, statusjourneyDto: { auftragstatusdaten: [event] } } };
      expect(() => parseHermesTrackingResponse(payload, WRONG_HERMES_NUMBER)).toThrow(SchemaError);
    }
  });

  it('does not classify structured wording as delivery evidence', () => {
    expect(hermesStatus(999, ['delivered'])).toBe('pending');
    expect(hermesStatus(999, { text: 'delivered' })).toBe('pending');
    expect(hermesStatus(999, 'delivered')).toBe('delivered');
  });

  it('rejects the official empty-order placeholder as a privacy-safe 404', () => {
    expect(() => parseHermesTrackingResponse(emptyOrder(), WRONG_HERMES_NUMBER))
      .toThrow(NotFoundError);
    try {
      parseHermesTrackingResponse(emptyOrder(), WRONG_HERMES_NUMBER);
    } catch (error) {
      expect(error).toMatchObject({
        name: 'NotFoundError',
        status: 404,
        message: 'Hermes could not locate the shipment',
      });
      expect(String(error)).not.toContain(WRONG_HERMES_NUMBER);
    }
  });

  it('does not accept an empty object as a pending shipment', () => {
    expect(() => parseHermesTrackingResponse({}, WRONG_HERMES_NUMBER))
      .toThrow('Hermes returned an invalid tracking response');
  });

  it('rejects a non-empty response for a different shipment', () => {
    const otherShipment = {
      body: {
        auftragsdaten: {
          lieferscheinnummer: '99999980',
          statusjourneyDto: {
            statusdaten: [{
              sendungsstatusId: 20_000,
              sendungsstatus: 'Unterwegs',
              sendungsstatusBuchungszeitpunkt: '2026-08-30T12:00:00+02:00',
            }],
          },
        },
      },
    };
    expect(() => parseHermesTrackingResponse(otherShipment, WRONG_HERMES_NUMBER))
      .toThrow('Hermes returned a different shipment');
  });

  it('reads the order myhes.de returns for one of its pieces', () => {
    const result = parseHermesTrackingResponse(delivered(), '00 0123456 0000000001 2');
    expect(result).toMatchObject({ status: 'delivered', canonical_tracking_number: DELIVERED_NUMBER });
    expect(parseHermesTrackingResponse(delivered(), DELIVERED_NUMBER)).not.toHaveProperty('canonical_tracking_number');
  });

  it('rejects an order for a twenty-digit number that is not a valid SSCC', () => {
    expect(() => parseHermesTrackingResponse(delivered(), '00012345600000000013'))
      .toThrow('Hermes returned a different shipment');
  });

  it('normalizes the public Hermes status IDs', () => {
    expect([
      [40, 'pending'],
      [100, 'in_transit'],
      [430, 'out_for_delivery'],
      [700, 'delivered'],
      [702, 'delivered'],
      [742, 'delivered'],
      [318, 'exception'],
    ].map(([statusId]) => hermesStatus(statusId))).toEqual([
      'pending',
      'in_transit',
      'out_for_delivery',
      'delivered',
      'delivered',
      'delivered',
      'exception',
    ]);
  });

  it('reads an order cancelled after two rounds as an exception, not as another failed round', () => {
    const payload = onTour({});
    ((bodyOf(payload).auftragsdaten as Order).statusjourneyDto as Order).auftragstatusdaten = [
      { sendungsstatusId: 319, sendungsstatus: 'Du wurdest zum angekündigten Termin am 13.10.2026 nicht angetroffen. Bitte setze dich mit dem zuständigen Auslieferdepot in Verbindung.', sendungsstatusBuchungszeitpunkt: '2026-10-13 13:08' },
      { sendungsstatusId: 330, sendungsstatus: 'Der geplante Liefertermin wurde verschoben. Die aktuelle Planung deiner voraussichtlichen Lieferung: Ab 16.10.2026. Eine endgültige Terminbestätigung erfolgt über die Avisierung wenige Tage vor dem Liefertermin.', sendungsstatusBuchungszeitpunkt: '2026-10-14 15:56' },
      { sendungsstatusId: 708, sendungsstatus: 'Deine Sendung wurde storniert. Bitte wende dich an deinen Auftraggeber.', sendungsstatusBuchungszeitpunkt: '2026-10-22 09:05' },
    ];
    const result = parseHermesTrackingResponse(payload, DELIVERED_NUMBER);
    expect(result.events?.map((event) => event.stage)).toEqual(['exception', 'in_transit', 'failed_attempt']);
    expect(resolveResult(result)).toMatchObject({ status: 'exception', current_stage: 'exception' });
  });

  it('reads a refused parcel as a failed round, its way back as an exception and its return as the end', () => {
    const rows = [
      { sendungsstatusId: 704, sendungsstatus: 'Deine Sendung wurde aufgrund einer Annahmeverweigerung nicht zugestellt.', sendungsstatusBuchungszeitpunkt: '2026-10-13 10:28' },
      { sendungsstatusId: 120, sendungsstatus: 'Deine Sendung wird an das Warenverteilzentrum retourniert.', sendungsstatusBuchungszeitpunkt: '2026-10-14 13:19' },
      { sendungsstatusId: 110, sendungsstatus: 'Deine retournierte Ware ist im Retourenlager eingegangen.', sendungsstatusBuchungszeitpunkt: '2026-10-20 09:52' },
    ];
    const upTo = (count: number) => {
      const payload = onTour({});
      ((bodyOf(payload).auftragsdaten as Order).statusjourneyDto as Order).auftragstatusdaten = rows.slice(0, count);
      return resolveResult(parseHermesTrackingResponse(payload, DELIVERED_NUMBER)).current_stage;
    };
    expect([1, 2, 3].map(upTo)).toEqual(['failed_attempt', 'exception', 'returned']);
  });

  it('lets the later of two rows Hermes books in one minute lead, as it lists them oldest first', () => {
    const rows = [
      { sendungsstatusId: 9997, sendungsstatus: 'Deine Sendung ist im Verteilzentrum eingetroffen.', sendungsstatusBuchungszeitpunkt: '2026-10-11 09:00' },
      { sendungsstatusId: 9998, sendungsstatus: 'Wir planen aktuell die Zustellung deiner Bestellung.', sendungsstatusBuchungszeitpunkt: '2026-10-12 12:58' },
      { sendungsstatusId: 9999, sendungsstatus: 'Leider konnten wir dich telefonisch nicht erreichen.', sendungsstatusBuchungszeitpunkt: '2026-10-12 12:58' },
    ];
    for (const listed of [rows, [...rows].reverse()]) {
      const payload = onTour({});
      ((bodyOf(payload).auftragsdaten as Order).statusjourneyDto as Order).auftragstatusdaten = listed;
      const result = parseHermesTrackingResponse(payload, DELIVERED_NUMBER);
      expect(result.events?.map((event) => event.description?.slice(0, 12))).toEqual(['Leider konnt', 'Wir planen a', 'Deine Sendun']);
      expect(result.last_status_text).toMatch(/^Leider/);
      // Planning the delivery is no round: the parcel stays in transit.
      expect(resolveResult(result).current_stage).toBe('in_transit');
    }
    // The summary in the planning row's words takes that row's stage, not the words' reading as a round.
    const planning = onTour({});
    ((bodyOf(planning).auftragsdaten as Order).statusjourneyDto as Order).auftragstatusdaten = rows.slice(0, 2);
    const planned = parseHermesTrackingResponse(planning, DELIVERED_NUMBER);
    expect(planned).toMatchObject({ current_stage: 'in_transit', last_status_text: expect.stringMatching(/^Wir planen/) });
    expect(resolveResult(planned).current_stage).toBe('in_transit');
  });

  it('parses a sanitized fixture from Hermes\'s public delivered sample', () => {
    const result = parseHermesTrackingResponse(delivered(), DELIVERED_NUMBER);

    expect(result).toMatchObject({
      status: 'delivered',
      last_update: '2026-08-05 12:50',
      last_status_text: 'Deine Sendung wurde erfolgreich zugestellt.',
    });
    // German service, offset-less local timestamps: the declared zone is
    // Europe/Berlin and the raw wall-clock strings are untouched by it.
    expect(result.timezone).toBe('Europe/Berlin');
    expect(carrier.timezone).toBe('Europe/Berlin');
    expect(result.events?.[0]?.time).toBe('2026-08-05 12:50');
    expect(result.events).toHaveLength(1);
    expect(result.events?.[0]).toMatchObject({ stage: 'delivered' });
    expect(result.events?.some((event) => event.description === 'Tracking update')).toBe(false);
  });

  it('covers every capability declared in carrier.json', () => {
    const result = parseHermesTrackingResponse(withSender(delivered(), { shopname: 'MUSTER' }), DELIVERED_NUMBER);
    const planned = parseHermesTrackingResponse(onTour({ lieferdatum: '2026-10-12' }), DELIVERED_NUMBER);
    expect(capabilities).toEqual(['history', 'eta', 'sender_name', 'delivered_at']);
    expect(result.events?.length).toBeGreaterThan(0);
    expect(planned.expected_delivery).toBe('2026-10-12');
    expect(result.sender_name).toBe('MUSTER');
    expect(result.delivered_at).toBe('2026-08-05 12:50');
  });

  it('names the sender the page shows: the dealer, else the shop, else the client', () => {
    const sender = (versenderdaten: Record<string, unknown>) =>
      parseHermesTrackingResponse(withSender(delivered(), versenderdaten), DELIVERED_NUMBER).sender_name;
    const client = { auftraggeber: 4711, fachhaendler: null, name: 'Muster Möbel (GmbH) ', shopname: 'MUSTER' };
    expect(sender(client)).toBe('MUSTER');
    expect(sender({ ...client, shopname: '' })).toBe('Muster Möbel (GmbH)');
    expect(sender({ ...client, fachhaendler: { name: 'Küchenstudio Beispiel', strasse: 'Beispielweg 1' } }))
      .toBe('Küchenstudio Beispiel');
    expect(sender({ auftraggeber: 4711, fachhaendler: null, name: null, shopname: null })).toBeUndefined();
    const serialized = JSON.stringify(parseHermesTrackingResponse(
      withSender(delivered(), { ...client, fachhaendler: { name: 'Küchenstudio Beispiel', strasse: 'Beispielweg 1' } }),
      DELIVERED_NUMBER,
    ));
    expect(serialized).not.toContain('Beispielweg');
    expect(serialized).not.toContain('4711');
  });

  it('gives the place the recipient allowed the delivery to be left at', () => {
    const permitted = (abstellgenehmigung: unknown) => {
      const payload = delivered();
      bodyOf(payload).abstellgenehmigung = abstellgenehmigung;
      return parseHermesTrackingResponse(payload, DELIVERED_NUMBER);
    };
    const result = permitted({ erteiltUm: '2026-08-04 18:20', abstellort: ' Gartenhaus  hinter der Musterhecke ' });
    expect(result.delivery_note).toBe('Gartenhaus hinter der Musterhecke');
    expect(viewerText(result)).not.toContain('Gartenhaus');
    for (const none of [undefined, null, {}, { erteiltUm: null, abstellort: null }, { abstellort: ' - ' }, { abstellort: 'Garage, bitte 0170 0000000 anrufen' }]) {
      expect(permitted(none)).not.toHaveProperty('delivery_note');
    }
  });

  it('reads the planned day with its time window and drops it once delivered', () => {
    const estimate = (order: Record<string, unknown>) =>
      parseHermesTrackingResponse(onTour(order), DELIVERED_NUMBER).expected_delivery;
    expect(estimate({ lieferdatum: '2026-10-12', lieferzeitfensterVon: '8:00', lieferzeitfensterBis: '12:00:00' }))
      .toBe('2026-10-12 08:00–12:00');
    expect(estimate({ lieferdatum: '2026-10-12', lieferzeitfensterVon: '08:00', lieferzeitfensterBis: null }))
      .toBe('2026-10-12');
    expect(estimate({ lieferdatum: '2026-10-12', lieferzeitfensterVon: 'morgens', lieferzeitfensterBis: '12:00' }))
      .toBe('2026-10-12');
    const result = parseHermesTrackingResponse(delivered(), DELIVERED_NUMBER);
    expect(result.status).toBe('delivered');
    expect(result.expected_delivery).toBeNull();
    expect(result.delivered_at).toBe('2026-08-05 12:50');
    expect(parseHermesTrackingResponse(onTour({ lieferdatum: '2026-10-12' }), DELIVERED_NUMBER).delivered_at)
      .toBeUndefined();
  });

  it('gives the appointment the recipient asked for while nothing else is planned and it can still hold', () => {
    const wish = { wunschLieferdatum: '2026-10-14', wunschLieferzeitfensterVon: '10:00', wunschLieferzeitfensterBis: '14:00' };
    const estimate = (order: Record<string, unknown>) => parseHermesTrackingResponse(onTour(order), DELIVERED_NUMBER).expected_delivery;
    expect(estimate(wish)).toBe('2026-10-14 10:00–14:00');
    expect(estimate({ ...wish, wunschLieferzeitfensterBis: null })).toBe('2026-10-14');
    // The day of the round itself still holds, one before the newest scan does not.
    expect(estimate({ ...wish, wunschLieferdatum: '2026-10-12' })).toBe('2026-10-12 10:00–14:00');
    expect(estimate({ ...wish, wunschLieferdatum: '2026-10-11' })).toBeNull();
    expect(estimate({ ...wish, wunschLieferdatum: 'bald' })).toBeNull();
    // The day Hermes plans itself goes first.
    expect(estimate({ ...wish, lieferdatum: '2026-10-15' })).toBe('2026-10-15');
    const after = (sendungsstatusId: number, sendungsstatus: string) => {
      const payload = onTour(wish);
      const order = bodyOf(payload).auftragsdaten as { statusjourneyDto: { auftragstatusdaten: Order[] } };
      order.statusjourneyDto.auftragstatusdaten.push({ sendungsstatusId, sendungsstatus, sendungsstatusBuchungszeitpunkt: '2026-10-12 12:50' });
      return parseHermesTrackingResponse(payload, DELIVERED_NUMBER);
    };
    for (const [id, wording, stage] of [
      [999, 'Deine Sendung wurde erfolgreich zugestellt.', 'delivered'],
      [999, 'Deine Sendung konnte nicht zugestellt werden.', 'failed_attempt'],
      [999, 'Dein Auftrag wurde storniert.', 'exception'],
    ] as const) {
      const result = after(id, wording);
      expect(result.current_stage).toBe(stage);
      expect(result.expected_delivery).toBeNull();
    }
  });

  it('never projects the internal operational stream or an order reference', () => {
    const serialized = JSON.stringify(parseHermesTrackingResponse(delivered(), DELIVERED_NUMBER));
    for (const internalValue of [
      'Ware geliefert.',
      'Ihre Sendung wurde bei der angegebenen Adresse zugestellt.',
      '10000001',
    ]) expect(serialized).not.toContain(internalValue);
  });

  it('exercises the anonymous API path with a valid-shaped wrong number', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(
      JSON.stringify(emptyOrder()),
      { headers: { 'Content-Type': 'application/json' } },
    ));

    await expect(new HermesTracker({ timeoutMs: 1_000 }).fetch(WRONG_HERMES_NUMBER))
      .rejects.toBeInstanceOf(NotFoundError);
    const request = new URL(String(fetcher.mock.calls[0]?.[0]));
    expect(request.origin + request.pathname).toBe('https://myhes.de/api/request/auftragsdaten');
    expect(request.searchParams.get('parcelNumber')).toBe(WRONG_HERMES_NUMBER);
  });

  it('reads the refusal of a number as myhes.de shows it, no shipment found, and any other 400 as a failure', async () => {
    const refusal = (body: unknown) => vi.fn<typeof fetch>().mockResolvedValue(new Response(
      JSON.stringify(body), { status: 400, headers: { 'Content-Type': 'application/json' } }));
    const refused = { exceptionKey: 'validation.constraintViolation', details: [{ key: 'kollinummer', value: 'invalid value' }] };
    // An aged-out order gets this answer too, so it is not a definite "no such order".
    const error = await new HermesTracker({ fetcher: refusal({ headers: {}, body: refused }) }).fetch(DELIVERED_NUMBER).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(IndeterminateError);
    expect(error).toMatchObject({ kind: 'indeterminate', reason: 'portal_not_found' });
    for (const body of [{}, 'Bad Request', { body: { ...refused, details: [] } }, { body: { ...refused, exceptionKey: 'other' } },
      { body: { ...refused, details: [{ key: 'plz', value: 'invalid value' }] } }]) {
      await expect(new HermesTracker({ fetcher: refusal(body) }).fetch(DELIVERED_NUMBER))
        .rejects.toMatchObject({ name: 'UpstreamHttpError', status: 400 });
    }
  });

  it('recognizes an order with scans and the empty-order placeholder as unknown', async () => {
    const reply = (payload: unknown) => new Response(JSON.stringify(payload), { headers: { 'Content-Type': 'application/json' } });
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(delivered()))
      .mockResolvedValueOnce(reply(emptyOrder()))
      .mockResolvedValueOnce(reply(delivered()));
    const hes = adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
    // A local clock dates the last activity without an instant.
    await expect(hes.recognize!(DELIVERED_NUMBER)).resolves.toEqual({ known: true, lastActivityAt: null, lastActivityLocal: '2026-08-05T12:50:00', finished: true });
    await expect(hes.recognize!(WRONG_HERMES_NUMBER)).resolves.toEqual({ known: false });
    // An order for another delivery note is no recognition.
    await expect(hes.recognize!('62100000000000001')).rejects.toBeInstanceOf(SchemaError);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
});
