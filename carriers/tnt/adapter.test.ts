import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { recognitionAskedCarriers, recognitionCandidates } from '../../core/catalog/recognition.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/detect.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { askedLast } from '../../core/testing/recognition.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, normalizeTntExpressNumber, normalizeTntFranceNumber, parseTntExpressResponse, parseTntFranceResponse, TntExpressTracker, TntFranceTracker } from './adapter.js';
import { tntExpressStatus, tntFranceStatus } from './status.js';

const NUMBER = '1000000000000001';
const fixture = () => readFileSync(new URL('./fixtures/registered.html', import.meta.url), 'utf8');
const EXPRESS_NUMBER = '199999980';
const express = () => JSON.parse(readFileSync(new URL('./fixtures/express.json', import.meta.url), 'utf8'));
const tracker = (fetcher: typeof fetch) => adapter({ fetcher, trawl: null, browserExecutablePath: null, env: {}, recorder: NOOP_RECORDER });

describe('TNT France public tracking', () => {
  it('returns the reached milestone and ignores future delivery labels and FAQs', () => {
    const result = parseTntFranceResponse(fixture(), NUMBER);
    expect(result).toMatchObject({ status: 'pending', current_stage: 'registered', last_update: '2026-03-27T11:25:00+01:00' });
    expect(result.events).toEqual([{ time: '2026-03-27T11:25:00+01:00', description: "Colis chez l'expéditeur", stage: 'registered' }]);
  });

  it('reads the summary’s destination town as the recipient’s address, as tnt.com’s', () => {
    const result = parseTntFranceResponse(fixture(), NUMBER);
    expect(result.receiver_address).toBe('SYNTHETIC TOWN');
    expect(JSON.stringify(result)).not.toMatch(/SYNTHETIC ORIGIN|Synthetic reference/);
    expect(parseTntFranceResponse(fixture().replace('SYNTHETIC TOWN', ''), NUMBER)).not.toHaveProperty('receiver_address');
  });

  it('requires actual detail identity and rejects an echoed form input', () => {
    expect(() => parseTntFranceResponse(fixture().replace('id="ancestor"', 'id="wrong"'), NUMBER)).toThrow('matching shipment');
    expect(() => parseTntFranceResponse(fixture().replace('Bon de transport nº 1000000000000001', 'Bon de transport nº 1000000000000002'), NUMBER)).toThrow('matching shipment');
    expect(() => parseTntFranceResponse(`<textarea name="bonTransport">${NUMBER}</textarea>`, NUMBER)).toThrow('matching shipment');
  });

  it('separates structured not-found from an empty form and hidden errors', () => {
    expect(() => parseTntFranceResponse(`<div id="saisieBTMsg">Nous n'avons pas trouvé de colis associé à votre recherche, veuillez vérifier votre saisie ou réessayer ultérieurement.</div>`, NUMBER)).toThrow('could not locate');
    expect(() => parseTntFranceResponse('<html>Service temporarily unavailable</html>', NUMBER)).toThrow('matching shipment');
    const hidden = fixture().replace('</body>', `<div id="saisieBTMsg" style="display:none">Nous n'avons pas trouvé de colis associé à votre recherche</div></body>`);
    expect(parseTntFranceResponse(hidden, NUMBER).status).toBe('pending');
  });

  it('keeps unfamiliar milestones unresolved and rejects malformed history', () => {
    expect(parseTntFranceResponse(fixture().replaceAll("Colis chez l'expéditeur", 'New milestone'), NUMBER).status).toBe('unknown');
    expect(() => parseTntFranceResponse(fixture().replace('27/03/2026', '32/03/2026'), NUMBER)).toThrow('incomplete tracking row');
    expect(() => parseTntFranceResponse(fixture().replace('Etapes de votre expédition', 'Changed header'), NUMBER)).toThrow('unique tracking history');
    expect(() => parseTntFranceResponse(fixture().replace(/<div class="roster tnt-even">.*<\/div><\/div>/, ''), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
  });

  it('classifies a synthetic delivered history independently of older scans', () => {
    const html = fixture().replaceAll('class="suivi-title-selected"', 'class=""')
      .replace('<p>Livré</p>', '<p class="suivi-title-selected">Livré</p>')
      .replace('<div class="roster tnt-even">', '<div class="roster tnt-even"><div class="roster__item">Livré</div><div class="roster__item">29/03/2026 14:00</div><div class="roster__item">Synthetic depot</div></div><div class="roster tnt-even">');
    expect(parseTntFranceResponse(html, NUMBER)).toMatchObject({ status: 'delivered', delivered_at: '2026-03-29T14:00:00+02:00', events: [{ stage: 'delivered', time: '2026-03-29T14:00:00+02:00' }, { stage: 'registered' }] });
  });

  const delivered = (taker: string) => fixture().replaceAll('class="suivi-title-selected"', 'class=""')
    .replace('<p>Livré</p>', '<p class="suivi-title-selected">Livré</p>')
    .replace('<div class="result__item result__item--open">', `<div id="infosLivraisonColis"><label>Colis livré le 29/03/2026 à 14:00</label>
      <label><span>Réceptionné par : ${taker}</span></label></div>$&`)
    .replace('<div class="roster tnt-even">', '<div class="roster tnt-even"><div class="roster__item">Colis livré</div><div class="roster__item">29/03/2026 14:00</div><div class="roster__item"></div></div>$&');

  it('dates the delivery from the row that words it "Colis livré"', () => {
    const result = parseTntFranceResponse(delivered(''), NUMBER);
    expect(result).toMatchObject({ current_stage: 'delivered', delivered_at: '2026-03-29T14:00:00+02:00' });
    expect(result.events![0]).toEqual({ time: '2026-03-29T14:00:00+02:00', description: 'Colis livré', stage: 'delivered' });
  });

  it('tells the parcel’s owner alone who took it', () => {
    const result = parseTntFranceResponse(delivered('dupont  - Jeanne Dupont'), NUMBER);
    expect(result.signed_by).toBe('dupont - Jeanne Dupont');
    expect(viewerText(result)).not.toMatch(/dupont/i);
    expect(parseTntFranceResponse(delivered(' - Jeanne Dupont'), NUMBER).signed_by).toBe('Jeanne Dupont');
    expect(parseTntFranceResponse(delivered(' - '), NUMBER)).not.toHaveProperty('signed_by');
  });

  it('keeps the day alone of a label announced at midnight', () => {
    const result = parseTntFranceResponse(fixture().replace('27/03/2026 &nbsp;&nbsp; 11:25', '27/03/2026 &nbsp;&nbsp; 00:00'), NUMBER);
    expect(result).toMatchObject({ current_stage: 'registered', last_update: null, last_update_local: '2026-03-27' });
    expect(result.events).toEqual([{ local_time: '2026-03-27', description: "Colis chez l'expéditeur", stage: 'registered' }]);
  });

  it.each([
    ["Colis pris en compte par l'agence TNT", 'accepted'],
    ["Colis en cours d'acheminement", 'in_transit'],
    ["Arrivée à l'agence de destination", 'in_transit'],
    ['Départ en livraison', 'out_for_delivery'],
    ['Colis livré', 'delivered'],
  ])('reads the history row %s as %s', (wording, stage) => {
    expect(tntFranceStatus(wording)?.stage).toBe(stage);
    expect(statusMapAnswer({ carrier: 'tnt', providerCode: null, description: wording })).toEqual({ kind: 'mapped', stage });
  });

  it('sends international numbers to tnt.com and other shapes nowhere', async () => {
    expect(() => normalizeTntFranceNumber('123456789')).toThrow(expect.objectContaining({ kind: 'invalid_input', message: expect.stringContaining('16-digit') }));
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url) => new URL(String(url)).hostname === 'www.tnt.fr'
      ? new Response(fixture()) : new Response(JSON.stringify(express())));
    // tnt.com lists a consignment for almost any eight-digit serial, so recognition never asks it.
    await expect(tracker(fetcher).recognize!('12345678')).resolves.toEqual({ known: false });
    await expect(tracker(fetcher).track({ number: '1234567' })).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
    await tracker(fetcher).track({ number: EXPRESS_NUMBER });
    await tracker(fetcher).track({ number: NUMBER });
    expect(fetcher.mock.calls.map(([url]) => new URL(String(url)).hostname)).toEqual(['www.tnt.com', 'www.tnt.fr']);
  });

  it('uses one bounded detail request and respects cancellation', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(fixture()));
    await new TntFranceTracker({ fetcher }).fetch(NUMBER, { budgetMs: 900.1 });
    const [rawUrl, init] = fetcher.mock.calls[0]!;
    expect(new URL(String(rawUrl)).searchParams.get('bonTransport')).toBe(NUMBER);
    expect(init).toMatchObject({ redirect: 'error', cache: 'no-store' });
    await expect(new TntFranceTracker({ fetcher }).fetch(NUMBER, { signal: AbortSignal.abort() })).rejects.toThrow();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('decodes the page charset and keeps endpoint failures separate from parcel misses', async () => {
    const latin = Uint8Array.from(Buffer.from(fixture(), 'latin1'));
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(latin, { headers: { 'content-type': 'text/html;charset=ISO-8859-1' } }))
      .mockResolvedValueOnce(new Response('', { status: 404 }));
    expect((await new TntFranceTracker({ fetcher }).fetch(NUMBER)).status).toBe('pending');
    await expect(new TntFranceTracker({ fetcher }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
  });
});

describe('TNT France recognition', () => {
  it('asks TNT about sixteen digits from 17 or 18 only once every other candidate has missed them', () => {
    // Synthetic. A TNT France consignment for Charente-Maritime or Cher opens 17 or 18, where Vinted Go's
    // Luhn-checked parcel numbers sit: the first passes Luhn's check, the second fails it.
    for (const number of ['1700000000000001', '1800000000000001']) {
      expect(detectCarrierMatch(number).candidates, number).toContain('tnt');
      for (const countryHint of [undefined, 'FR', 'GB']) {
        expect(askedLast(number, 'tnt', { countryHint }), `${number} ${countryHint}`).toBe(true);
        expect(recognitionCandidates(number, { countryHint }).find(({ carrier }) => carrier === 'tnt')?.outsideCountry).toBeUndefined();
        expect(recognitionAskedCarriers(number, { countryHint }), `${number} ${countryHint}`).not.toContain('tnt');
      }
    }
    expect(recognitionAskedCarriers('1700000000000001')[0]).toBe('vinted-go');
    // Another département's consignment is asked with the others.
    expect(recognitionAskedCarriers(NUMBER)).toContain('tnt');
    expect(recognitionCandidates(NUMBER).find(({ carrier }) => carrier === 'tnt')?.lastResort).toBeUndefined();
  });
});

describe('TNT international public tracking', () => {
  it('uses the customs-release code independently of the parcel summary and scan locale', () => {
    const payload = express();
    payload['tracker.output'].consignment[0].events[0] = {
      ...payload['tracker.output'].consignment[0].events[0], legacyCode: 'RC', statusDescription: 'Customs has released the goods',
    };
    const result = parseTntExpressResponse(payload, EXPRESS_NUMBER);
    expect(result.current_stage).toBe('in_transit');
    expect(result.events?.[0]).toMatchObject({ stage: 'in_transit', provider_code: 'RC' });
    payload['tracker.output'].consignment[0].events[0].statusDescription = 'Libération des marchandises';
    expect(parseTntExpressResponse(payload, EXPRESS_NUMBER).events?.[0]?.stage).toBe('in_transit');
  });
  it('reads the newest consignment that carried the number, newest scan first', () => {
    const result = parseTntExpressResponse(express(), EXPRESS_NUMBER);
    expect(result).toMatchObject({
      status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Shipment in transit',
      last_update: '2026-03-27T09:40:00+08:00', expected_delivery: '2026-04-02', destination_country: 'CH',
    });
    expect(result.events).toEqual([
      { time: '2026-03-27T09:40:00+08:00', description: 'Shipment in transit', location: 'Synthetic Hub, China', provider_code: 'OS', stage: 'in_transit' },
      { time: '2026-03-27T09:30:00+08:00', description: 'Shipment in transit', location: 'Synthetic Hub, China', provider_code: 'TR', stage: 'in_transit' },
      { time: '2026-03-27T09:10:00+08:00', description: 'Shipment collected from collection address', location: 'Synthetic Origin, China', provider_code: 'PU', stage: 'accepted' },
    ]);
    expect(result.receiver_address).toBe('Synthetic Destination');
    expect(result).not.toHaveProperty('signed_by');
    expect(result).not.toHaveProperty('delivered_at');
    // References and the other consignments' signatories and addresses stay with TNT.
    expect(JSON.stringify(result)).not.toMatch(/SYNTHETIC-REFERENCE|SYNTHETIC SIGNATORY|Earlier|Other/);
  });

  it('leaves out the "Fedex" depot in Turkmenistan that tnt.com names for FedEx’s scans', () => {
    const payload = express();
    const [current] = payload['tracker.output'].consignment;
    current.events.unshift({ date: '2026-04-02T17:28:00+02:00', legacyCode: 'OK', statusDescription: 'Shipment delivered in good condition',
      location: { city: 'Fedex', country: 'Turkmenistan', countryCode: 'TM' } });
    const [delivery, before] = parseTntExpressResponse(payload, EXPRESS_NUMBER).events!;
    expect(delivery).toEqual({ time: '2026-04-02T17:28:00+02:00', description: 'Shipment delivered in good condition', provider_code: 'OK', stage: 'delivered' });
    expect(before!.location).toBe('Synthetic Hub, China');
  });

  it('reads the signatory of the consignment it picks', () => {
    const payload = express();
    payload['tracker.output'].consignment[0].signatory = 'SAMPLE SIGNER';
    expect(parseTntExpressResponse(payload, EXPRESS_NUMBER)).toMatchObject({ signed_by: 'SAMPLE SIGNER' });
  });

  it('reads the destination country by its code or else its name, and the town as the recipient\'s address', () => {
    const destination = (address: unknown) => {
      const payload = express();
      for (const consignment of payload['tracker.output'].consignment) consignment.destinationAddress = address;
      return parseTntExpressResponse(payload, EXPRESS_NUMBER);
    };
    expect(destination({ city: 'Synthetic Destination', country: 'Switzerland', countryCode: 'CH' })).toMatchObject({ destination_country: 'CH' });
    expect(destination({ city: 'Synthetic Destination', country: 'Switzerland' })).toMatchObject({ destination_country: 'CH' });
    expect(destination({ country: 'Example Federation', countryCode: '' })).toMatchObject({ destination_country_name: 'Example Federation' });
    for (const address of [undefined, {}, { city: 'Synthetic Destination' }]) {
      const result = destination(address);
      expect(result).not.toHaveProperty('destination_country');
      expect(result).not.toHaveProperty('destination_country_name');
    }
    expect(destination({ city: 'Synthetic Destination' })).toMatchObject({ receiver_address: 'Synthetic Destination' });
    expect(destination({})).not.toHaveProperty('receiver_address');
  });

  it('never reads another number and separates not-found from other replies', () => {
    const payload = express();
    payload['tracker.output'].consignment = payload['tracker.output'].consignment.slice(2);
    expect(() => parseTntExpressResponse(payload, EXPRESS_NUMBER)).toThrow('different shipment');
    const missing = (input: string) => ({ 'tracker.output': { notFound: [{ input, hints: { invalidInput: false, carrier: null } }] } });
    expect(() => parseTntExpressResponse(missing(EXPRESS_NUMBER), EXPRESS_NUMBER)).toThrow('could not locate');
    expect(() => parseTntExpressResponse(missing('100000002'), EXPRESS_NUMBER)).toThrow('invalid tracking response');
    expect(() => parseTntExpressResponse({ error: 'unavailable' }, EXPRESS_NUMBER)).toThrow('invalid tracking response');
    expect(() => normalizeTntExpressNumber('1000000000000001')).toThrow('9-digit');
    // A label can print the consignment between GE and WW; tnt.com is asked for its nine digits.
    expect(normalizeTntExpressNumber('ge 123456785 ww')).toBe('123456785');
    expect(() => normalizeTntExpressNumber('GE123456785GB')).toThrow('9-digit');
  });

  it('reads the depot scans while the parcel waits after a missed delivery as notices on that attempt', () => {
    const payload = express();
    const [current] = payload['tracker.output'].consignment;
    const depot = { city: 'Sample Depot', country: 'Switzerland', countryCode: 'CH' };
    const scan = (date: string, legacyCode: string, statusDescription: string, location: unknown = depot) => ({ date, legacyCode, statusDescription, location });
    current.events = [
      scan('2026-04-06T07:03:00+02:00', 'HW', 'Shipment arrived at TNT location'),
      scan('2026-04-03T07:24:00+02:00', 'HW', 'Shipment arrived at TNT location'),
      scan('2026-04-02T15:41:00+02:00', 'HW', 'Shipment arrived at TNT location'),
      scan('2026-04-02T15:40:00+02:00', 'AS', 'Shipment being processed at TNT location.'),
      scan('2026-04-02T10:42:00+02:00', 'NH', "Receiver not home. We've left them a message and we're waiting for them to get in contact with us.",
        { city: 'Sample Town', country: 'Switzerland', countryCode: 'CH' }),
      scan('2026-04-02T06:54:00+02:00', 'IR', 'Shipment now at depot nearest to delivery address'),
      scan('2026-04-01T04:45:00+02:00', 'TR', 'Shipment in transit', { city: 'Sample Hub', country: 'Switzerland', countryCode: 'CH' }),
    ];
    const held = parseTntExpressResponse(payload, EXPRESS_NUMBER);
    expect(held.events!.map((event) => [event.provider_code, event.stage, event.stage_source])).toEqual([
      ['HW', 'failed_attempt', 'none'], ['HW', 'failed_attempt', 'none'], ['HW', 'failed_attempt', 'none'], ['AS', 'failed_attempt', 'none'],
      ['NH', 'failed_attempt', undefined], ['IR', 'in_transit', undefined], ['TR', 'in_transit', undefined]]);
    expect(held).toMatchObject({ status: 'exception', current_stage: 'failed_attempt', last_status_text: 'Shipment arrived at TNT location' });
    // A scan at another place moves the parcel on.
    current.events.unshift(scan('2026-04-07T05:00:00+02:00', 'TR', 'Shipment in transit', { city: 'Sample Hub', country: 'Switzerland', countryCode: 'CH' }));
    expect(parseTntExpressResponse(payload, EXPRESS_NUMBER)).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
  });

  it('keeps delivery, partial delivery and unfamiliar codes apart', () => {
    const payload = express();
    const [current] = payload['tracker.output'].consignment;
    current.events.unshift({ date: '2026-04-01T11:00:00+02:00', legacyCode: 'OK', statusDescription: 'Shipment delivered in good condition', location: null });
    current.analytics.destinationDateSources.usedDate = 'delivered';
    expect(parseTntExpressResponse(payload, EXPRESS_NUMBER)).toMatchObject({ status: 'delivered', current_stage: 'delivered', expected_delivery: null,
      delivered_at: '2026-04-01T11:00:00+02:00' });
    // A residential delivery has its own code and the same wording.
    current.events[0] = { ...current.events[0], legacyCode: 'RES' };
    const residential = parseTntExpressResponse(payload, EXPRESS_NUMBER);
    expect(residential).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    expect(residential.events?.[0]).toMatchObject({ stage: 'delivered', provider_code: 'RES' });
    current.events[0] = { ...current.events[0], legacyCode: 'LP', statusDescription: 'Shipment partially delivered. Recovery actions underway' };
    expect(parseTntExpressResponse(payload, EXPRESS_NUMBER)).toMatchObject({ status: 'exception', current_stage: 'exception' });
    current.events[0] = { ...current.events[0], legacyCode: 'ZZ', statusDescription: 'New milestone' };
    const unfamiliar = parseTntExpressResponse(payload, EXPRESS_NUMBER);
    expect(unfamiliar.status).toBe('unknown');
    expect(unfamiliar).not.toHaveProperty('current_stage');
    expect(unfamiliar.events?.[0]).not.toHaveProperty('stage');
    expect(tntExpressStatus('RTS')?.stage).toBe('returned');
    expect(tntExpressStatus('constructor')).toBeUndefined();
  });

  it('requires offsets and wording, and answers a shipment listed without scans as no history', () => {
    const payload = express();
    payload['tracker.output'].consignment[0].events[0].date = '2026-03-27T09:40:00';
    expect(() => parseTntExpressResponse(payload, EXPRESS_NUMBER)).toThrow('incomplete scan');
    const empty = express();
    empty['tracker.output'].consignment = empty['tracker.output'].consignment.slice(0, 1);
    empty['tracker.output'].consignment[0].events = [];
    expect(() => parseTntExpressResponse(empty, EXPRESS_NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
  });

  it('makes one bounded anonymous read, honours cancellation and keeps outages apart', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(express())));
    await new TntExpressTracker({ fetcher }).fetch(EXPRESS_NUMBER, { budgetMs: 900.1 });
    const [rawUrl, init] = fetcher.mock.calls[0]!;
    const url = new URL(String(rawUrl));
    expect(url.origin + url.pathname).toBe('https://www.tnt.com/api/v3/shipment');
    expect(Object.fromEntries(url.searchParams)).toEqual({ con: EXPRESS_NUMBER, searchType: 'CON', locale: 'en_GB', channel: 'OPENTRACK' });
    expect(init).toMatchObject({ redirect: 'error', cache: 'no-store' });
    await expect(new TntExpressTracker({ fetcher }).fetch(EXPRESS_NUMBER, { signal: AbortSignal.abort() })).rejects.toThrow();
    expect(fetcher).toHaveBeenCalledTimes(1);
    fetcher.mockResolvedValueOnce(new Response('', { status: 404 }));
    await expect(new TntExpressTracker({ fetcher }).fetch(EXPRESS_NUMBER)).rejects.toMatchObject({ kind: 'transport' });
  });

  it('completes an eight-digit serial with its Mod 11 check digit, as tnt.com does', async () => {
    expect(normalizeTntExpressNumber('10000000')).toBe('100000003');
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(express()).replaceAll(EXPRESS_NUMBER, '100000003')));
    await expect(tracker(fetcher).track({ number: '1000 0000' })).resolves.toMatchObject({ canonical_tracking_number: '100000003', status: expect.any(String) });
    expect(new URL(String(fetcher.mock.calls[0]![0])).searchParams.get('con')).toBe('100000003');
    const nine = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(express())));
    await expect(tracker(nine).track({ number: EXPRESS_NUMBER })).resolves.not.toHaveProperty('canonical_tracking_number');
  });

  it('reads a consignment tnt.com lists under its serial, without the check digit, and no other serial\'s', () => {
    // tnt.com also names the number it was asked among those it did not find.
    const listed = (own: string) => {
      const payload = express();
      payload['tracker.output'].consignment = [{ ...payload['tracker.output'].consignment[0], consignmentNumber: own }];
      return { 'tracker.output': { ...payload['tracker.output'], notFound: [{ input: '100000003', hints: { invalidInput: false, carrier: null } }] } };
    };
    expect(parseTntExpressResponse(listed('10000000'), '100000003')).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    // Another check digit, and another serial.
    expect(() => parseTntExpressResponse(listed('10000000'), '100000004')).toThrow('different shipment');
    expect(() => parseTntExpressResponse(listed('10000001'), '100000003')).toThrow('different shipment');
  });

  it('recognizes a nine-digit number only from a matching consignment', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(JSON.stringify(express())))
      .mockResolvedValueOnce(new Response(JSON.stringify({ 'tracker.output': { notFound: [{ input: EXPRESS_NUMBER }] } })));
    await expect(tracker(fetcher).recognize!(EXPRESS_NUMBER)).resolves.toEqual({ known: true, lastActivityAt: '2026-03-27T01:40:00.000Z' });
    await expect(tracker(fetcher).recognize!(EXPRESS_NUMBER)).resolves.toEqual({ known: false });
  });
});
