import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { sameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import type { CarrierResult } from '../../core/result/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';
import { UPS_LANGUAGES, UPS_SENTENCES, upsEnglish, upsSentence, upsWorded } from './language.js';

// 1Z999AA10123456784 is a made-up number in UPS's published format; the credentials and token are placeholders.
const TRACKING_NUMBER = '1Z999AA10123456784';
const API_REPLY = readFileSync(new URL('./fixtures/api-out-for-delivery.json', import.meta.url), 'utf8');

/** UPS's Track API answering its token and then the fixture, keeping the addresses asked. */
function trackApi() {
  const asked: string[] = [];
  const fetcher = vi.fn(async (url: string | URL | Request) => {
    asked.push(String(url));
    if (String(url).includes('/security/v1/oauth/token')) {
      return Response.json({ token_type: 'Bearer', access_token: 'test-access-token', expires_in: '14399', status: 'approved' });
    }
    return new Response(API_REPLY, { headers: { 'content-type': 'application/json' } });
  });
  return { asked, fetcher: fetcher as unknown as typeof fetch };
}

describe('UPS in the reader’s language', () => {
  it('asks in English and words the scans and the latest status for a reader of German or French', async () => {
    const environment = { recorder: NOOP_RECORDER, trawl: null, browserExecutablePath: null, env: { UPS_CLIENT_ID: 'id', UPS_CLIENT_SECRET: 'secret' } };
    const english = await adapter({ ...environment, fetcher: trackApi().fetcher }).track({ number: TRACKING_NUMBER });
    const { asked, fetcher } = trackApi();
    const german = await adapter({ ...environment, fetcher }).track({ number: TRACKING_NUMBER, language: 'de-AT' });
    expect(asked.filter((url) => url.includes('/api/track/')).every((url) => url.includes('locale=en_US'))).toBe(true);
    expect(german.last_status_text).toBe('Wird heute zugestellt');
    expect(german.events?.map((event) => event.description)).toEqual([
      'Wird heute zugestellt',
      'In Einrichtung eingetroffen',
      'Hat Einrichtung verlassen',
      'Versender hat einen Aufkleber erstellt, UPS hat das Paket noch nicht erhalten.',
    ]);
    // Only the wording changes: the stages, codes, clocks and places stay those of the English reply.
    const rest = (result: CarrierResult) => result.events?.map((event) => ({ ...event, description: '' }));
    expect(rest(german)).toEqual(rest(english));
    expect(german.current_stage).toBe(english.current_stage);
    const french = await adapter({ ...environment, fetcher: trackApi().fetcher }).track({ number: TRACKING_NUMBER, language: 'fr' });
    expect(french.events?.map((event) => event.description)).toEqual([
      "En livraison aujourd'hui",
      'Arrivée à l’installation',
      'Départ de l’installation',
      'L’expéditeur a créé une étiquette, UPS n’a pas encore reçu le colis.',
    ]);
    const other = await adapter({ ...environment, fetcher: trackApi().fetcher }).track({ number: TRACKING_NUMBER, language: 'it' });
    expect(other.events).toEqual(english.events);
  });

  it('leaves in English a sentence without a translation, and a language the table does not give it in', () => {
    const result: CarrierResult = {
      status: 'in_transit', tracking_number: TRACKING_NUMBER, carrier: 'ups', last_status_text: 'Export Scan',
      events: [
        { time: '2026-08-03T23:41:10+02:00', description: 'Export Scan', location: 'Koeln, Germany', provider_code: 'EP', stage: 'in_transit' },
        { time: '2026-08-03T20:00:00+02:00', description: 'Import Scan', location: 'Koeln, Germany', provider_code: 'IP', stage: 'in_transit' },
      ],
    };
    expect(upsWorded(result, 'de').events?.map((event) => event.description)).toEqual(['Export Scan', 'Import Scan']);
    expect(upsWorded(result, 'fr').events?.map((event) => event.description)).toEqual(['Export Scan', "Lecture d'importation"]);
    expect(upsWorded(result, 'fr').last_status_text).toBe('Export Scan');
    expect(upsWorded(result, 'en')).toBe(result);
  });

  it('words a delivery that names where the parcel was left, and reads it back', () => {
    expect(upsSentence('DELIVERED (Front Door)', 'de')).toBe('ZUGESTELLT (Front Door)');
    expect(upsEnglish('LIVRÉ (Front Door)')).toBe('DELIVERED (Front Door)');
    expect(upsSentence('Export Scan (Front Door)', 'de')).toBe('Export Scan (Front Door)');
    expect(upsEnglish('Export Scan (Front Door)')).toBeUndefined();
    expect(statusMapAnswer({ carrier: 'ups', providerCode: 'KB', description: 'ZUGESTELLT (Front Door)' })).toEqual({ kind: 'mapped', stage: 'delivered' });
  });

  it('gives every translation its English sentence’s stage, whatever the code, and one English sentence per translation', () => {
    const codes = [null, 'AR', 'DP', 'OT', 'OF', 'D', 'FS', 'KB', 'MP', 'XD', 'E3', '2Q', 'ZO', 'DS', 'OR', 'YP', '5R', 'RD', 'PC'];
    for (const [english, worded] of Object.entries(UPS_SENTENCES)) {
      for (const language of UPS_LANGUAGES) {
        const sentence = worded[language];
        if (!sentence) continue;
        expect(upsSentence(english, language)).toBe(sentence);
        expect(upsEnglish(sentence), sentence).toBe(english);
        for (const providerCode of codes) {
          expect(statusMapAnswer({ carrier: 'ups', providerCode, description: sentence }), `${providerCode} ${sentence}`)
            .toEqual(statusMapAnswer({ carrier: 'ups', providerCode, description: english }));
        }
      }
    }
    const translations = Object.values(UPS_SENTENCES).flatMap((worded) => Object.values(worded));
    expect(new Set(translations.map((sentence) => sentence.toLowerCase())).size).toBe(translations.length);
  });

  it('takes a scan worded in another language for the one stored at its instant', () => {
    const matches = sameInstantIdentityPolicy('ups', { supportsScanMatching: true })!.matches!;
    const scan = (description: string, providerCode = '', location = 'Example City, Germany') => ({ stage: 'in_transit', description, location, providerCode });
    expect(matches(scan('Bearbeitung in UPS Einrichtung'), scan('Processing at UPS Facility'))).toBe(true);
    expect(matches(scan('Processing at UPS Facility'), scan('Traitement dans un centre UPS'))).toBe(true);
    expect(matches(scan('Hat Einrichtung verlassen', 'DP'), scan('Departed from Facility', 'DP'))).toBe(true);
    expect(matches(scan('Bearbeitung in UPS Einrichtung'), scan('Departed from Facility'))).toBe(false);
    expect(matches(scan('Bearbeitung in UPS Einrichtung'), scan('Processing at UPS Facility', '', 'Other Town, Germany'))).toBe(false);
  });

  it('takes a delivery that names where the parcel was left, or its postcode, for the one stored without them', () => {
    const matches = sameInstantIdentityPolicy('ups', { supportsScanMatching: true })!.matches!;
    const scan = (description: string, location = 'Example City, NY, United States', stage = 'delivered') => ({ stage, description, location, providerCode: '' });
    const placed = 'Example City, NY, 00000, United States';
    expect(matches(scan('DELIVERED (Front Door)', placed), scan('DELIVERED'))).toBe(true);
    expect(matches(scan('ZUGESTELLT (Front Door)'), scan('DELIVERED'))).toBe(true);
    expect(matches(scan('Departed from Facility', placed, 'in_transit'), scan('Departed from Facility', undefined, 'in_transit'))).toBe(true);
    // Another place left at, town, postcode or stage is another scan's.
    expect(matches(scan('DELIVERED (Front Door)'), scan('DELIVERED (Reception)'))).toBe(false);
    expect(matches(scan('DELIVERED (Front Door)', placed), scan('DELIVERED', 'Other Town, NY, United States'))).toBe(false);
    expect(matches(scan('DELIVERED (Front Door)', placed), scan('DELIVERED', 'Example City, NY, 00001, United States'))).toBe(false);
    expect(matches(scan('DELIVERED (Front Door)'), scan('DELIVERED', undefined, 'out_for_delivery'))).toBe(false);
  });
});
