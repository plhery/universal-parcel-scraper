import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { delayedFetcher } from '../../core/testing/hang.js';
import { fakeBudgetClock } from '../../testing/budgetClock.js';
import { createTracker } from '../../facade/index.js';
import { adapter, boxtalTrackingUrl, BoxtalTracker } from './adapter.js';
import { normalizeBoxtalReference, parseBoxtal } from './parser.js';
import { boxtalMappedStage, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const REFERENCE = '2603150000MONRAB12FR';
const UNKNOWN = '2603150000MONRZZ99FR';
// A booking for a parcel sent to Norway ends in NO.
const ABROAD = '2612019999CHRPAB12NO';
const RELAY = '00000017';

const text = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const json = (body: unknown, init: ResponseInit = {}) => new Response(typeof body === 'string' ? body : JSON.stringify(body),
  { ...init, headers: { 'Content-Type': 'application/json', ...init.headers } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const replying = (response: () => Response) => vi.fn<typeof fetch>().mockImplementation(async () => response());
const CLOUDFLARE = '<html><head><title>Just a moment...</title></head><body><script>window._cf_chl_opt={}</script></body></html>';

type Line = Record<string, unknown>;
type Parcel = Record<string, unknown> & { lines: Line[] };
type Reply = Record<string, unknown> & { packageTrackings: Parcel[] };
const delivered = () => JSON.parse(text('delivered.json')) as Reply;
const notFound = () => JSON.parse(text('not-found.json')) as Record<string, unknown>;
/** The delivered reply with its parcel changed. */
const edited = (change: (parcel: Parcel, reply: Reply) => void) => {
  const reply = delivered();
  change(reply.packageTrackings[0]!, reply);
  return reply;
};
const line = (change: (line: Line) => void) => edited((parcel) => change(parcel.lines[0]!));

describe('Boxtal HTTP adapter', () => {
  it('asks the tracking page’s lookup for the reference', async () => {
    const fetcher = replying(() => json(text('delivered.json')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new BoxtalTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' 2603150000 monr ab12 fr ', { budgetMs: 1000.5 }))
      .resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`https://private-gateway.boxtal.com/v2.1/carrier/tracking/${REFERENCE}`);
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal),
      headers: { Accept: 'application/json', 'User-Agent': 'SyntheticHost/1.0' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'boxtal', step: 'direct', outcome: 'ok' }));
    expect(recorder.lookup).toHaveBeenCalledTimes(1);
  });

  it('keeps the scans as wall clocks, newest first, and hands the parcel to its collecting carrier', () => {
    const result = parseBoxtal(delivered(), REFERENCE);
    // Boxtal now marks a found booking successful rather than leaving its status null.
    const successful = { successful: true, code: null, description: null, timeout: false };
    expect(parseBoxtal({ ...delivered(), responseStatus: successful }, REFERENCE)).toEqual(result);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Colis livré au destinataire', last_update: null, last_update_local: '2026-03-19T15:56:30', expected_delivery: null,
      delivery_carrier: 'mondial-relay', delivery_tracking_number: RELAY });
    expect(result.events!.map((event) => [event.local_time, event.provider_code, event.description, event.location, event.stage])).toEqual([
      ['2026-03-19T15:56:30', 'F', 'Colis livré au destinataire', 'Relais Test', 'delivered'],
      ['2026-03-18T09:12:00', 'G', 'Colis disponible au Point Relais', 'Relais Test', 'ready_for_pickup'],
      // The carrier's detail follows its text, as the page joins them.
      ['2026-03-16T21:40:00', 'C', 'Colis en cours d\'acheminement - Agence de tri', undefined, 'in_transit'],
      ['2026-03-16T11:32:00', 'C', 'Prise en charge point relais', 'Relais Origine', 'in_transit'],
    ]);
    expect(result.events!.every((event) => event.time === undefined)).toBe(true);
    expect(result).not.toHaveProperty('delivered_at');
    // The shipper's account and order reference stay out of the result.
    expect(JSON.stringify(result)).not.toMatch(/TEST0000|ORDER-0001|mondialrelay\.com/);
  });

  it('reads scans without a known state from the carrier’s text, and Boxtal’s own text when the carrier gave none', () => {
    const other = parseBoxtal(line((row) => { row.boxtalState = 'Z'; }), REFERENCE);
    // "livré" alone gives the stage, by the shared wording rules.
    expect(other.events![0]).toMatchObject({ provider_code: 'Z', stage: 'delivered' });
    expect(other.events![0]!.stage_source).not.toBe('carrier_map');
    const bare = parseBoxtal(line((row) => { row.boxtalState = null; row.message = null; }), REFERENCE);
    expect(bare.events![0]).toMatchObject({ description: 'Livré' });
    expect(bare.events![0]).not.toHaveProperty('provider_code');
    // A scan the carrier text cannot stage leaves the stage to an older one.
    const quiet = parseBoxtal(line((row) => { row.boxtalState = 'Z'; row.message = 'Information transmise'; }), REFERENCE);
    expect(quiet).toMatchObject({ current_stage: 'ready_for_pickup', last_status_text: 'Information transmise' });
    expect(quiet.events![0]).not.toHaveProperty('stage');
    // Letter C, in transit, also covers the delivery round, which the carrier's text names; its other scans stay in transit.
    const round = parseBoxtal(line((row) => { row.boxtalState = 'C'; row.message = 'Mise en tournée (Distribution)'; row.description = null; }), REFERENCE);
    expect(round).toMatchObject({ current_stage: 'out_for_delivery', last_status_text: 'Mise en tournée (Distribution)' });
    expect(round.events![0]).toMatchObject({ provider_code: 'C', stage: 'out_for_delivery', stage_source: 'wording:language' });
    const agency = parseBoxtal(line((row) => { row.boxtalState = 'C'; row.message = 'Prise en charge par agence'; row.description = null; }), REFERENCE);
    expect(agency.events![0]).toMatchObject({ provider_code: 'C', stage: 'in_transit', stage_source: 'carrier_map' });
    // Boxtal files Mondial Relay's choice of a substitute relay under C and its forcing under D: both are in transit.
    for (const [state, detail] of [['C', 'Choix du relais de substitution'], ['D', 'Forçage du relais de substitution']]) {
      const substitute = parseBoxtal(line((row) => { row.boxtalState = state; row.message = 'Replace Relais'; row.description = detail; }), REFERENCE);
      expect(substitute).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: `Replace Relais - ${detail}` });
      expect(substitute.events![0]).toMatchObject({ provider_code: state, stage: 'in_transit', stage_source: 'carrier_map' });
    }
    // Under E, only the text stages a scan whose sub-status is OTHER; any other is an attempt.
    const attempt = (boxtalSubStatus: string, message: string) => parseBoxtal(line((row) => {
      Object.assign(row, { boxtalState: 'E', boxtalSubStatus, message, description: null });
    }), REFERENCE).events![0]!;
    expect(attempt('OTHER', 'Instruction de livraison reçue')).toMatchObject({ provider_code: 'E', stage: 'in_transit', stage_source: 'wording:language' });
    expect(attempt('OTHER', 'Information transmise')).not.toHaveProperty('stage');
    expect(attempt('FAILED_ATTEMPT', 'Information transmise')).toMatchObject({ stage: 'failed_attempt', stage_source: 'carrier_map' });
    // Any other scan under D stays an exception.
    const incident = parseBoxtal(line((row) => { row.boxtalState = 'D'; row.message = 'Colis endommagé'; row.description = null; }), REFERENCE);
    expect(incident).toMatchObject({ status: 'exception', current_stage: 'exception' });
    // Of two scans on one clock, the one listed first is the newer; a repeated scan is kept once.
    const tied = parseBoxtal(edited((parcel) => {
      parcel.lines[1]!.trackingDate = parcel.lines[0]!.trackingDate;
      parcel.lines.push({ ...parcel.lines[3]! });
    }), REFERENCE);
    expect(tied.events!.map((event) => event.provider_code)).toEqual(['F', 'G', 'C', 'C']);
  });

  it('takes the name of a Chronopost service for no place', () => {
    const located = (localization: string) => parseBoxtal(line((row) => { row.localization = localization; }), REFERENCE).events![0]!.location;
    expect([located('Web Services'), located('CHRONOPOST NETWORKS'), located('Relais Exemple')]).toEqual([undefined, undefined, 'Relais Exemple']);
    // Nor is the sender Chronopost files its preparation scan under.
    const preparation = parseBoxtal(line((row) => {
      row.message = "Colis en cours de préparation chez l'expéditeur"; row.description = null; row.localization = 'EXAMPLE SHOP SARL';
    }), REFERENCE).events![0]!;
    expect(preparation).not.toHaveProperty('location');
  });

  it('gives a row at exactly midnight its day alone', () => {
    const result = parseBoxtal(line((row) => { row.trackingDate = '2026-03-10T00:00:00'; }), REFERENCE);
    expect(result.events!.map((event) => event.local_time)).toContain('2026-03-10');
    expect(result.events!.some((event) => event.local_time!.endsWith('T00:00:00'))).toBe(false);
  });

  it('names the relay point a parcel waits at when the carrier names the shop', () => {
    const waiting = (localization: unknown, change: (parcel: Parcel, reply: Reply) => void = () => {}) => parseBoxtal(edited((parcel, reply) => {
      parcel.lines.shift();
      Object.assign(parcel.lines[0]!, { message: 'Colis mis à disposition au point de retrait', localization });
      change(parcel, reply);
    }), REFERENCE);
    const place = 'EXAMPLEVILLE - FR - LA BOUTIQUE - EXAMPLEVILLE';
    expect(waiting(place)).toMatchObject({ current_stage: 'ready_for_pickup', pickup_point: 'LA BOUTIQUE\nEXAMPLEVILLE' });
    // The scan keeps its place as the carrier wrote it.
    expect(waiting(place).events![0]!.location).toBe(place);
    expect(waiting('EXAMPLEVILLE - FR - EXEMPLE MARCHE').pickup_point).toBe('EXEMPLE MARCHE\nEXAMPLEVILLE');
    // A town or a post office's name alone names no shop.
    for (const other of ['EXAMPLEVILLE', 'EXAMPLEVILLE PDC1', 'EXAMPLEVILLE - FR - EXAMPLEVILLE', null]) expect(waiting(other)).not.toHaveProperty('pickup_point');
    // Another state's scan there, such as the courier's collection from the shop, is no wait.
    expect(waiting(place, (parcel) => { Object.assign(parcel.lines[0]!, { boxtalState: 'C', message: 'Colis remis par le relais Pickup au chauffeur' }); }))
      .not.toHaveProperty('pickup_point');
    // Once collected it waits no longer, and one on its way back waits for its sender.
    expect(parseBoxtal(edited((parcel) => { parcel.lines[1]!.localization = place; }), REFERENCE)).not.toHaveProperty('pickup_point');
    expect(waiting(place, (parcel) => { Object.assign(parcel.lines[1]!, { boxtalState: 'R', message: 'Colis en retour expéditeur', description: null }); }))
      .not.toHaveProperty('pickup_point');
    // Of several parcels in one booking, one waiting says nothing of the others.
    expect(waiting(place, (parcel, reply) => { reply.packageTrackings.push({ ...parcel }); })).not.toHaveProperty('pickup_point');
  });

  it('takes FedEx\'s kind of place for no place', () => {
    const located = (localization: string) => parseBoxtal(line((row) => { row.localization = localization; }), REFERENCE).events![0]!.location;
    expect(['VEHICLE', 'FEDEX_FACILITY', 'DESTINATION_FEDEX_FACILITY'].map(located)).toEqual([undefined, undefined, undefined]);
    expect(['EXAMPLEVILLE', 'EXAMPLEVILLE NORD - CHRONOPOST'].map(located)).toEqual(['EXAMPLEVILLE', 'EXAMPLEVILLE NORD - CHRONOPOST']);
  });

  it('hands off only one parcel whose carrier link names its number', () => {
    const parcel = (change: (parcel: Parcel) => void) => parseBoxtal(edited(change), REFERENCE);
    expect(parcel((row) => {
      row.carrierReference = 'XX000000017FR';
      row.trackingUrl = 'https://www.chronopost.fr/expedier/inputLTNumbersNoJahia.do?listeNumeros=XX000000017FR';
    })).toMatchObject({ delivery_carrier: 'chronopost', delivery_tracking_number: 'XX000000017FR' });
    for (const [name, change] of [
      ['no number', (row: Parcel) => { row.carrierReference = null; }],
      ['short number', (row: Parcel) => { row.carrierReference = '1234'; }],
      ['number not in the link', (row: Parcel) => { row.carrierReference = '00000025'; }],
      ['the reference itself', (row: Parcel) => { row.carrierReference = REFERENCE; row.trackingUrl = `https://www.mondialrelay.com/?exp=${REFERENCE}`; }],
      ['no link', (row: Parcel) => { row.trackingUrl = null; }],
      ['not a link', (row: Parcel) => { row.trackingUrl = 'mondialrelay 00000017'; }],
      ['another scheme', (row: Parcel) => { row.trackingUrl = 'ftp://www.mondialrelay.com/00000017'; }],
      ['an unknown host', (row: Parcel) => { row.trackingUrl = 'https://tracking.example.com/?exp=00000017'; }],
    ] as const) {
      expect(parcel(change), name).not.toHaveProperty('delivery_carrier');
    }
    // A booking of two parcels names no single number.
    const two = parseBoxtal(edited((row, reply) => {
      reply.packageTrackings.push({ ...row, carrierReference: '00000025', lines: [{ ...row.lines[3]!, carrierReference: '00000025' }] });
    }), REFERENCE);
    expect(two).not.toHaveProperty('delivery_carrier');
    expect(two.events).toHaveLength(4);
  });

  it('reads the reply for a reference the tracker does not know as not found', async () => {
    expect(() => parseBoxtal(notFound(), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    await expect(carrier(replying(() => json(text('not-found.json'), { status: 404 }))).track({ number: UNKNOWN }))
      .rejects.toMatchObject({ kind: 'not_found' });
    // The message names the reference asked; any other 404 is a moved route.
    await expect(carrier(replying(() => json(text('not-found.json'), { status: 404 }))).track({ number: REFERENCE }))
      .rejects.toMatchObject({ kind: 'transport', status: 404 });
    await expect(carrier(replying(() => json({ ...notFound(), packageTrackings: [{}] }, { status: 404 }))).track({ number: UNKNOWN }))
      .rejects.toMatchObject({ kind: 'transport', status: 404 });
    await expect(carrier(replying(() => json('<html>Not Found</html>', { status: 404 }))).track({ number: UNKNOWN }))
      .rejects.toMatchObject({ kind: 'transport', status: 404 });
    // The same failure without its 404 is a changed reply.
    expect(() => parseBoxtal({ ...notFound(), responseStatus: { successful: false, description: 'Sample' } }, UNKNOWN))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('keeps only parcels under the whole reference asked, and has no history for a booking without scans', () => {
    expect(() => parseBoxtal(delivered(), '2603150000MONRAB13FR'))
      .toThrow(expect.objectContaining({ kind: 'indeterminate', message: 'Boxtal answered for another booking' }));
    expect(() => parseBoxtal(edited((_, reply) => { reply.packageTrackings = []; }), REFERENCE))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseBoxtal(edited((parcel) => { parcel.lines = []; }), REFERENCE))
      .toThrow(expect.objectContaining({ kind: 'indeterminate', name: 'NoHistoryError' }));
  });

  it('rejects a changed reply', () => {
    for (const [index, body] of [
      null,
      [],
      { ...delivered(), responseStatus: {} },
      { ...delivered(), responseStatus: { successful: true, timeout: true } },
      { ...delivered(), responseStatus: { successful: false, code: null, description: null, timeout: false } },
      edited((_, reply) => { reply.packageTrackings = {} as never; }),
      edited((_, reply) => { reply.packageTrackings = Array.from({ length: 51 }, () => reply.packageTrackings[0]!); }),
      edited((_, reply) => { reply.packageTrackings = ['sample'] as never; }),
      edited((parcel) => { parcel.boxtalReference = 7; }),
      edited((parcel) => { parcel.lines = 'sample' as never; }),
      edited((parcel) => { parcel.lines = Array.from({ length: 501 }, () => parcel.lines[0]!); }),
      edited((parcel, reply) => {
        parcel.lines = Array.from({ length: 300 }, () => parcel.lines[0]!);
        reply.packageTrackings.push({ ...parcel });
      }),
      line((row) => { row.trackingDate = null; }),
      line((row) => { row.trackingDate = '2026-03-19T15:56:30Z'; }),
      line((row) => { row.trackingDate = '2026-03-19 15:56:30'; }),
      line((row) => { row.trackingDate = '2026-02-30T15:56:30'; }),
      line((row) => { row.trackingDate = '2026-03-19T24:00:00'; }),
      line((row) => { row.trackingDate = 1_773_935_790_000; }),
      line((row) => { row.boxtalState = 'DELIVERED'; }),
      line((row) => { row.boxtalState = 7; }),
      line((row) => { row.message = null; row.description = null; row.boxtalMessage = null; }),
      line((row) => { row.message = ['Livré']; }),
      line((row) => { row.localization = 7; }),
    ].entries()) {
      expect(() => parseBoxtal(body, REFERENCE), String(index)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('keeps a firewall page, a refusal, a moved route and a redirect apart from an unknown reference', async () => {
    const lookup = (response: () => Response) => carrier(replying(response)).track({ number: REFERENCE });
    await expect(lookup(() => new Response(CLOUDFLARE, { headers: { 'Content-Type': 'text/html' } }))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup(() => json('', { status: 403 }))).rejects.toMatchObject({ kind: 'challenge', status: 403 });
    await expect(lookup(() => json('', { status: 410 }))).rejects.toMatchObject({ kind: 'transport', status: 410 });
    await expect(lookup(() => json('', { status: 302, headers: { Location: 'https://www.boxtal.com/' } })))
      .rejects.toMatchObject({ kind: 'transport', status: 302 });
    await expect(lookup(() => new Response('<html><body>Sample maintenance page</body></html>'))).rejects.toMatchObject({ kind: 'schema' });
  });

  it.each([[429, 'rate_limited'], [500, 'indeterminate'], [503, 'maintenance']] as const)('preserves HTTP %s as %s', async (status, kind) => {
    await expect(carrier(replying(() => new Response('', { status }))).track({ number: REFERENCE })).rejects.toMatchObject({ kind });
  });

  it('refuses what is no Boxtal reference, or a cancelled lookup, without a request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    // The collecting carrier's number and other layouts are not asked.
    for (const number of ['12345', RELAY, 'XX000000017FR', '2603150000MONRAB12', '2603150000MONRAB12F1', '260315000MONRAB12FR',
      '2603150000MON1AB12FR', '2603150000MONRAB1-FR', '0'.repeat(65)]) {
      await expect(carrier(fetcher).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    await expect(carrier(fetcher).track({ number: REFERENCE }, { signal: AbortSignal.abort(new Error('cancelled')) })).rejects.toThrow('cancelled');
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeBoxtalReference(' 2603150000-monr-ab12-fr ')).toBe(REFERENCE);
    expect(boxtalTrackingUrl(REFERENCE)).toBe(`https://private-gateway.boxtal.com/v2.1/carrier/tracking/${REFERENCE}`);
  });

  it('detects and asks a reference that ends in another country than FR', async () => {
    expect(detectCarrierMatch(ABROAD)).toMatchObject({ carrier: 'boxtal', confidence: 'high' });
    // A date that cannot be the booking's is not detected, whatever the country.
    expect(detectCarrierMatch('2613019999CHRPAB12NO').carrier).not.toBe('boxtal');
    const fetcher = replying(() => json(text('not-found.json').replaceAll(UNKNOWN, ABROAD), { status: 404 }));
    await expect(carrier(fetcher).track({ number: ABROAD.toLowerCase() })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([boxtalTrackingUrl(ABROAD)]);
  });

  it('tries a read that hangs once more, inside the budget', async () => {
    fakeBudgetClock();
    const { fetcher, ended } = delayedFetcher([{ afterMs: Infinity }, { afterMs: Infinity }]);
    const spent = expect(carrier(fetcher).track({ number: REFERENCE }, { budgetMs: 120 })).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(120);
    await spent;
    expect(fetcher).toHaveBeenCalledTimes(2);
    // Half of the budget, then the retry until it ends.
    expect(ended).toEqual([60, 120]);
  });

  it('recognizes a reference the tracker knows, and not one it does not', async () => {
    await expect(carrier(replying(() => json(text('delivered.json')))).recognize!(REFERENCE)).resolves.toMatchObject({ known: true });
    await expect(carrier(replying(() => json(text('not-found.json'), { status: 404 }))).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    const fetcher = vi.fn<typeof fetch>();
    await expect(carrier(fetcher).recognize!('12345')).resolves.toEqual({ known: false });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('reads the scans after a return’s start as the way back to the sender', () => {
    const reply = edited((parcel) => {
      const scan = (trackingDate: string, boxtalState: string, message: string) => ({ ...parcel.lines[0]!, trackingDate, boxtalState, message });
      parcel.lines = [
        scan('2026-03-23T12:08:14', 'F', 'Livraison effectuée'), scan('2026-03-22T17:16:51', 'G', 'Colis mis à disposition au point de retrait'),
        scan('2026-03-22T16:56:06', 'E', "Echec de livraison suite à l'absence du destinataire."), scan('2026-03-22T08:53:15', 'C', 'Colis en cours de livraison par le livreur'),
        scan('2026-03-21T15:46:55', 'R', 'Colis en retour expéditeur'), scan('2026-03-20T20:37:31', 'D', 'Colis bloqué : facture incorrecte')];
    });
    const result = parseBoxtal(reply, REFERENCE);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'returned', last_status_text: 'Livraison effectuée' });
    expect(result.events!.map(({ stage, provider_leg }) => [stage, provider_leg])).toEqual([
      ['returned', 'return'], ['exception', 'return'], ['failed_attempt', 'return'], ['exception', 'return'], ['exception', undefined], ['exception', undefined]]);
    // The scans of several parcels are one list, which does not tell whose return it is.
    const several = { ...reply, packageTrackings: [reply.packageTrackings[0]!, delivered().packageTrackings[0]!] };
    expect(parseBoxtal(several, REFERENCE)).toMatchObject({ current_stage: 'delivered' });
  });

  it('routes a reference filed under Boxtal to the adapter', async () => {
    const fetcher = replying(() => json(text('delivered.json')));
    const tracker = createTracker({ fetcher, providers: [], env: {} });
    await expect(tracker.track({ number: REFERENCE, carrier: 'boxtal' }, { budgetMs: 3000 }))
      .resolves.toMatchObject({ carrier: 'boxtal', source: 'boxtal', result: { current_stage: 'delivered' } });
    expect(fetcher.mock.calls.some(([url]) => String(url) === boxtalTrackingUrl(REFERENCE))).toBe(true);
  });
});

describe('Boxtal status vocabulary', () => {
  it('records every state letter the map stages with the page’s label and stage', () => {
    for (const entry of statuses.entries as { code: string; wording: string; stage: string; confirmedBy: string }[]) {
      if (entry.confirmedBy === 'bundle') expect(boxtalMappedStage(entry.code), entry.code).toBe(entry.stage);
      expect(statusMapAnswer({ carrier: 'boxtal', providerCode: entry.code, description: entry.wording }), entry.code)
        .toEqual({ kind: 'mapped', stage: entry.stage });
    }
    const recorded = new Set([...(statuses.entries as { code: string }[]).map((entry) => entry.code), ...statusMap.gaps.map((gap) => gap.code)]);
    expect([...recorded].sort()).toEqual(['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'R', 'Z']);
    // Under letter C, the map reads the delivery round the carrier's text names, as the adapter does.
    expect(statusMapAnswer({ carrier: 'boxtal', providerCode: 'C', description: 'Mise en tournée (Distribution)' })).toEqual({ kind: 'mapped', stage: 'out_for_delivery' });
    expect(statusMapAnswer({ carrier: 'boxtal', providerCode: 'C', description: 'Prise en charge par agence' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(statusMapAnswer({ carrier: 'boxtal', providerCode: 'D', description: 'Replace Relais / Forçage du relais de substitution' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(statusMapAnswer({ carrier: 'boxtal', providerCode: 'D', description: 'Colis endommagé' })).toEqual({ kind: 'mapped', stage: 'exception' });
    // Under letter E the sub-status can decide, which the map is not told: a text the rules don't read is unknown to it.
    expect(statusMapAnswer({ carrier: 'boxtal', providerCode: 'E', description: "Echec de livraison suite à l'absence du destinataire." })).toEqual({ kind: 'mapped', stage: 'failed_attempt' });
    expect(statusMapAnswer({ carrier: 'boxtal', providerCode: 'E', description: 'Information transmise' })).toEqual({ kind: 'unknown' });
  });
});
