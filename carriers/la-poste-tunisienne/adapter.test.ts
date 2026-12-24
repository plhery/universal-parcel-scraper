import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, LA_POSTE_TUNISIENNE_ENDPOINT, LaPosteTunisienneTracker } from './adapter.js';
import { laPosteTunisienneNumber, parseLaPosteTunisienne } from './parser.js';

// Archived lookups on the tracker, as it sent them in windows-1256.
const bytes = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url));
const page = (name: string) => new TextDecoder('windows-1256').decode(bytes(name));
const DOMESTIC = 'EA003204665TN';
const ABROAD = 'EE497768032TN';
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null, userAgent: 'SyntheticHost/1.0' });
const replying = (name: string) => vi.fn<typeof fetch>().mockImplementation(async () => new Response(bytes(name), { headers: { 'Content-Type': 'text/html' } }));

describe('La Poste Tunisienne e-suivi', () => {
  it('accepts an S10 item as printed and asks for it in capitals', async () => {
    expect(laPosteTunisienneNumber('ea 003 204 665 tn')).toBe(DOMESTIC);
    for (const raw of ['EE995454657TN', 'EA00320466TN', '6798049996']) {
      expect(() => laPosteTunisienneNumber(raw)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    const fetcher = replying('delivered.html');
    await carrier(fetcher).track({ number: 'ee497768032tn' });
    expect(fetcher.mock.calls[0]![0]).toBe(`${LA_POSTE_TUNISIENNE_ENDPOINT}?ItemId=${ABROAD}`);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'GET', signal: expect.any(AbortSignal), headers: { 'User-Agent': 'SyntheticHost/1.0' } });
  });

  it('dates Tunisian scans on Tunis time from the country column, the newest first', () => {
    const result = parseLaPosteTunisienne(page('domestic.html'), DOMESTIC);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_update: '2016-10-31T07:24:22+01:00',
      last_status_text: 'Envoyer vers le prochain point de traitement (Otb)' });
    expect(result.events).toHaveLength(6);
    expect(result.events![0]).toEqual({ local_time: '2016-10-31T07:24:22', time: '2016-10-31T07:24:22+01:00', time_zone: 'Africa/Tunis',
      time_zone_basis: 'place', description: 'Envoyer vers le prochain point de traitement (Otb)', location: 'Agence Rapid-Poste Kasserine',
      stage: 'in_transit', stage_source: 'carrier_map' });
    expect(result.events!.at(-1)).toMatchObject({ description: 'Recevoir les envois du client (Otb)', location: 'Agence RP Les Berges du Lac', stage: 'accepted' });
    expect(result).not.toHaveProperty('delivery_carrier');
  });

  it('keeps each office abroad on its own wall clock and names DHL Express beside its waybill', async () => {
    const result = await carrier(replying('delivered.html')).track({ number: ABROAD });
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Envoi Livré', last_update: null,
      last_update_local: '2018-01-11T15:33:00', delivery_carrier: 'dhl-express', delivery_tracking_number: '1189591406' });
    // Mexico keeps several civil times: its scans stay wall clocks, and the delivery names no instant.
    expect(result.events![0]).toEqual({ local_time: '2018-01-11T15:33:00', description: 'Envoi Livré', location: 'HERMOSILLO, Mexico',
      stage: 'delivered', stage_source: 'carrier_map' });
    expect(result).not.toHaveProperty('delivered_at');
    expect(result.events!.find(event => event.location === 'CINCINNATI, United States')).toMatchObject({ stage: 'customs' });
    expect(result.events!.find(event => event.location === 'CINCINNATI, United States')).not.toHaveProperty('time');
    // The postal union's long name, cut short, still names the United Kingdom.
    expect(result.events!.find(event => event.location === 'EAST MIDLANDS, United Kingdom')).toMatchObject({
      time: '2017-12-22T06:59:00+00:00', time_zone: 'Europe/London', time_zone_basis: 'place' });
    expect(result.events!.at(-1)).toMatchObject({ location: 'LEIPZIG, Germany', time: '2017-12-22T04:55:00+01:00' });
    // The retention reasons are left out, and this delivery names nobody.
    expect(JSON.stringify(result)).not.toMatch(/sign|Retention/i);
    const signed = parseLaPosteTunisienne(page('delivered.html').replace('Sign&eacute; par: ', 'Sign&eacute; par: SAMPLE PERSON'), ABROAD);
    expect(signed.signed_by).toBe('SAMPLE PERSON');
    expect(viewerText(signed)).not.toMatch(/SAMPLE PERSON/);
    for (const nobody of ['-', 'Destinataire']) {
      expect(parseLaPosteTunisienne(page('delivered.html').replace('Sign&eacute; par: ', `Sign&eacute; par: ${nobody}`), ABROAD), nobody).not.toHaveProperty('signed_by');
    }
  });

  it('dates a delivery in a country with one clock and leaves a partner network\'s scans as wall clocks', () => {
    const html = page('delivered.html').replaceAll('<td  align="center" width="18%">Mexico</td>', '<td  align="center" width="18%">Algeria</td>')
      .replace('<td  align="center" width="18%">United Kingdom of Great Britain and Northern Irela</td>', '<td  align="center" width="18%">DHL</td>');
    const result = parseLaPosteTunisienne(html, ABROAD);
    expect(result).toMatchObject({ last_update: '2018-01-11T15:33:00+01:00', delivered_at: '2018-01-11T15:33:00+01:00' });
    expect(result.events!.find(event => event.location === 'EAST MIDLANDS')).toEqual(expect.not.objectContaining({ time: expect.anything() }));
  });

  it('reads the explicit request to check the number as a missing item', async () => {
    expect(() => parseLaPosteTunisienne(page('not-found.html'), DOMESTIC)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    await expect(carrier(replying('not-found.html')).recognize!(DOMESTIC)).resolves.toEqual({ known: false });
  });

  it('recognizes an item only from its history', async () => {
    const fetcher = replying('domestic.html');
    await expect(carrier(fetcher).recognize!(DOMESTIC)).resolves.toEqual({ known: true, lastActivityAt: '2016-10-31T06:24:22.000Z' });
    await expect(carrier(fetcher).recognize!('EE995454657TN')).resolves.toEqual({ known: false });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('binds the result to the whole requested item', () => {
    const other = page('domestic.html').replace(`&nbsp;${DOMESTIC}</strong>`, '&nbsp;EA003204674TN</strong>');
    expect(() => parseLaPosteTunisienne(other, DOMESTIC)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const unnamed = page('domestic.html').replace(`&nbsp;${DOMESTIC}</strong>`, '</strong>');
    expect(() => parseLaPosteTunisienne(unnamed, DOMESTIC)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('keeps block pages, other pages and changed tables apart from a missing item', () => {
    expect(() => parseLaPosteTunisienne('<title>Request Rejected</title>', DOMESTIC)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    const notFound = page('not-found.html');
    for (const html of [notFound.replace('La Poste Tunisienne : e-suivi', 'Erreur'), notFound.replace("Veuillez vérifier l'identifiant saisi !", 'Erreur'),
      page('domestic.html').replace('Autres Informations', 'Remarques'), page('domestic.html').replace('28/10/2016 15:09:23', '31/02/2016 15:09:23'),
      page('domestic.html').replace('Recevoir les envois du client (Otb)', '')]) {
      expect(() => parseLaPosteTunisienne(html, DOMESTIC)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    const unmapped = parseLaPosteTunisienne(page('domestic.html').replace('Recevoir les envois du client (Otb)', 'Synthetic operation'), DOMESTIC);
    expect(unmapped.events!.at(-1)).not.toHaveProperty('stage');
  });

  it('names DHL Express for an item without scans when the page links its waybill', () => {
    const empty = page('delivered.html').replace(/<tr class=tabl[12]>[\s\S]*?<\/tr>/g, '');
    expect(() => parseLaPosteTunisienne(empty, ABROAD)).toThrow(expect.objectContaining({
      kind: 'indeterminate', deliveryCarrier: 'dhl-express', deliveryTrackingNumber: '1189591406' }));
  });

  it('uses the caller\'s signal', async () => {
    const fetcher = replying('domestic.html');
    await expect(new LaPosteTunisienneTracker({ fetcher }).fetch(DOMESTIC, { signal: AbortSignal.abort() })).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([[404, 'transport'], [403, 'challenge'], [429, 'rate_limited'], [500, 'indeterminate']] as const)('preserves HTTP %i as %s', async (status, kind) => {
    await expect(carrier(vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status }))).track({ number: DOMESTIC })).rejects.toMatchObject({ kind });
  });
});
