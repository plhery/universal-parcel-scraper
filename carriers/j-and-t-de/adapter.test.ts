import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { sameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { recognitionCandidates } from '../../core/catalog/recognition.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { scanTemplate } from '../../core/status/templates.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { J_AND_T_APP_ID, J_AND_T_SIGNING_KEY, jAndTWording } from '../j-and-t-au/official.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, J_AND_T_DE_API, JAndTDeTracker } from './adapter.js';
import { J_AND_T_DE_LANGUAGES, J_AND_T_DE_SENTENCES, jAndTDeEnglish, jAndTDeSentence } from './language.js';
import { jAndTDeWording, normalizeJAndTDeNumber, parseJAndTDe } from './parser.js';
import { jAndTDeStage, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

// Synthetic waybills in J&T Express Germany's layout; none is a real parcel.
const DELIVERED = 'JTDE123450789013';
const RETURNED = 'JTDE012345678901';
const UNKNOWN = 'JTDE000000000005';

type Row = Record<string, unknown>;
type Answer = Row & { details: Row[] };
type Reply = Row & { data: Answer[] };

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8')) as Reply;
const changed = (name: string, change: (answer: Answer, reply: Reply) => void) => {
  const reply = fixture(name);
  change(reply.data[0]!, reply);
  return reply;
};
const reply = (body: unknown, init: ResponseInit = {}) => new Response(typeof body === 'string' ? body : JSON.stringify(body),
  { ...init, headers: { 'Content-Type': 'application/json', ...init.headers } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const delivered = (type: string) => jAndTWording(jAndTDeWording(`Your package has been successfully delivered. The delivery type is【${type}】. `
  + 'If you have any questions or complaints, please call our customer service hotline at +49 0000000000.'));

describe('J&T Express Germany HTTP adapter', () => {
  it('posts the whole waybill as the German page does, signed over its sorted fields, once through the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(fixture('returned')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new JAndTDeTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' jtde 0123-4567-8901 ', { budgetMs: 1000.5 }))
      .resolves.toMatchObject({ current_stage: 'returned' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(J_AND_T_DE_API);
    expect(J_AND_T_DE_API).toBe('https://official.jtexpress.eu/official/logisticsTracking/getDetailByWaybillNo');
    const headers = init!.headers as Record<string, string>;
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal) });
    expect(headers).toMatchObject({ 'Content-Type': 'application/json', 'User-Agent': 'SyntheticHost/1.0', langType: 'EN',
      timezone: 'GMT+0000', country: 'DE', appId: J_AND_T_APP_ID, key: J_AND_T_SIGNING_KEY,
      timestamp: expect.stringMatching(/^\d{13}$/), nonce: expect.stringMatching(/^0\.\d+$/) });
    expect(headers).not.toHaveProperty('countryCode');
    expect(init!.body).toBe(`{"waybillNos":["${RETURNED}"],"langType":"EN"}`);
    const signed = `${J_AND_T_APP_ID}${headers.timestamp}${headers.nonce}{"langType":"EN","waybillNos":["${RETURNED}"]}${J_AND_T_SIGNING_KEY}`;
    expect(headers.sign).toBe(createHash('md5').update(signed).digest('hex').toUpperCase());
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'j-and-t-de', step: 'direct', outcome: 'ok' }));
  });

  it('reads each scan time as an instant in UTC and keeps the delivery type the site offers', () => {
    const result = parseJAndTDe(fixture('delivered'), DELIVERED);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Your package has been successfully delivered. The delivery type is Left with neighbor.',
      last_update: '2026-05-14T08:45:09Z', delivered_at: '2026-05-14T08:45:09Z', expected_delivery: null, delivery_note: 'Left with neighbor' });
    expect(viewerText(result)).not.toContain('neighbor');
    expect(result.events!.map((event) => [event.time, event.stage])).toEqual([
      ['2026-05-14T08:45:09Z', 'delivered'],
      ['2026-05-14T05:37:59Z', 'out_for_delivery'],
      ['2026-05-14T05:32:17Z', 'in_transit'],
      ['2026-05-14T05:26:38Z', 'in_transit'],
      ['2026-05-13T21:07:38Z', 'accepted'],
    ]);
    expect(result.events![4]!.description).toBe('The shipment has been successfully picked up and is being prepared for transportation');
    expect(JSON.stringify(result)).not.toMatch(/0000000000|hotline|【/);
  });

  it('reads delivery runs, a failed delivery and the return', () => {
    const result = parseJAndTDe(fixture('returned'), RETURNED);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'returned', last_status_text: 'The shipment has been returned',
      last_update: '2026-06-10T11:28:14Z' });
    expect(result).not.toHaveProperty('delivered_at');
    expect(result.events!.map((event) => event.stage)).toEqual(['returned', 'exception', 'exception', 'failed_attempt',
      'out_for_delivery', 'out_for_delivery', 'in_transit', 'accepted']);
    expect(result.events!.map((event) => event.provider_leg)).toEqual(['return', 'return', undefined, undefined, undefined, undefined, undefined, undefined]);
  });

  it('reads a parcel turned back and moving again as on its way to its sender, not to its recipient', () => {
    const payload = structuredClone(fixture('returned')) as { data: { details: { customerTracking: string }[] }[] };
    payload.data[0]!.details = payload.data[0]!.details.filter((row) => row.customerTracking !== 'The shipment has been returned');
    expect(parseJAndTDe(payload, RETURNED)).toMatchObject({ status: 'exception', current_stage: 'exception' });
  });

  it('keeps the delivery type in any words, and drops an empty one and the customer service line', () => {
    expect(delivered('Left with neighbor')).toBe('Your package has been successfully delivered. The delivery type is Left with neighbor.');
    expect(delivered('Mailbox')).toBe('Your package has been successfully delivered. The delivery type is Mailbox.');
    for (const type of ['Sample Person', 'Sample Street 1', 'Left with neighbor, St. Example Road 1']) {
      expect(delivered(type), type).toBe(`Your package has been successfully delivered. The delivery type is ${type}.`);
      expect(jAndTDeStage(delivered(type)), type).toEqual({ stage: 'delivered', source: 'carrier_map' });
    }
    for (const type of ['', ' ']) expect(delivered(type), type).toBe('Your package has been successfully delivered.');
    expect(jAndTDeStage(delivered('Garage'))).toEqual({ stage: 'delivered', source: 'carrier_map' });
    // Other sentences pass unchanged.
    expect(jAndTDeWording('Returns have begun')).toBe('Returns have begun');
  });

  it('keeps who signed for the parcel, and a neighbour the scan names in brackets', () => {
    const scan = (sentence: string) => parseJAndTDe(changed('delivered', (answer) => {
      answer.details.find((row) => /successfully delivered/.test(String(row.customerTracking)))!.customerTracking = sentence;
    }), DELIVERED);
    const signed = scan('Your package has been successfully delivered. The delivery type is【Signed by recipient】.');
    expect(signed).toMatchObject({ status: 'delivered', signed_by: 'recipient',
      last_status_text: 'Your package has been successfully delivered. The delivery type is Signed by recipient.' });
    expect(signed.events![0]).toMatchObject({ stage: 'delivered', stage_source: 'carrier_map' });
    for (const result of [signed, scan('Your package has been successfully delivered. The delivery type is【】.')]) expect(result).not.toHaveProperty('delivery_note');
    expect(scan('Your package has been successfully delivered. The delivery type is【Left with neighbor】. The neighbor is【Jane Example】.'))
      .toMatchObject({ current_stage: 'delivered',
        last_status_text: 'Your package has been successfully delivered. The delivery type is Left with neighbor. The neighbor is Jane Example.' });
  });

  it('keeps an unknown waybill, a moved route, a refusal and a page apart', async () => {
    const lookup = (body: unknown, init?: ResponseInit) => carrier(vi.fn<typeof fetch>().mockResolvedValue(reply(body, init))).track({ number: UNKNOWN });
    await expect(lookup(fixture('not-found'))).rejects.toMatchObject({ kind: 'not_found' });
    await expect(lookup(fixture('not-found'), { status: 404 })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup({ code: 999001031, msg: '验签失败', data: null, fail: true, succ: false })).rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup('<!doctype html><html><title>J&T Express</title></html>')).rejects.toMatchObject({ kind: 'challenge' });
    expect(() => parseJAndTDe(fixture('delivered'), RETURNED))
      .toThrow(expect.objectContaining({ kind: 'indeterminate', message: 'J&T Express Germany answered for another waybill' }));
    expect(() => parseJAndTDe(changed('delivered', (answer) => { answer.details[0]!.scanTime = '14.05.2026 08:45'; }), DELIVERED))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('rejects waybills J&T Express Germany does not issue without a request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['JTDE01234567890', 'JTDE0123456789012', 'JTAU012345678901', 'JTE300000000000']) {
      await expect(carrier(fetcher).track({ number })).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    await expect(carrier(fetcher).recognize!('JTAU012345678901')).resolves.toEqual({ known: false });
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeJAndTDeNumber('jtde 0123 4567 8901')).toBe(RETURNED);
    // A zero of the run after the first two digits typed twice is asked with one zero fewer.
    expect(normalizeJAndTDeNumber('JTDE1000007312985')).toBe('JTDE100007312985');
  });

  it('asks for the whole waybill when the start of its letters was not typed, and names it as the number', async () => {
    const whole = 'JTDE990099999995';
    const body = changed('delivered', (answer) => { answer.keyword = whole; });
    for (const typed of ['990099999995', 'E990099999995', 'de 9900 9999 9995']) {
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(body));
      await expect(carrier(fetcher).track({ number: typed }), typed)
        .resolves.toMatchObject({ current_stage: 'delivered', canonical_tracking_number: whole });
      await expect(carrier(fetcher).recognize!(typed), typed).resolves.toMatchObject({ known: true, finished: true });
      expect(fetcher.mock.calls.map(([, init]) => JSON.parse(String(init!.body)).waybillNos), typed).toEqual([[whole], [whole]]);
    }
    await expect(carrier(vi.fn<typeof fetch>().mockResolvedValue(reply(body))).track({ number: whole }))
      .resolves.not.toHaveProperty('canonical_tracking_number');
    // A series whose third and fourth digits are not 0 has no check digit to hold.
    expect(normalizeJAndTDeNumber('123450789013')).toBe(DELIVERED);
    // One digit off, the check digit no longer names the number as J&T's.
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['990099999996', 'DE990099999996', 'TDE990099999995']) {
      await expect(carrier(fetcher).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
      await expect(carrier(fetcher).recognize!(number), number).resolves.toEqual({ known: false });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('recognizes a waybill with scans, and an unknown one as unknown, through the same lookup', async () => {
    await expect(carrier(vi.fn<typeof fetch>().mockResolvedValue(reply(fixture('delivered')))).recognize!(DELIVERED))
      .resolves.toEqual({ known: true, lastActivityAt: '2026-05-14T08:45:09.000Z', finished: true });
    await expect(carrier(vi.fn<typeof fetch>().mockResolvedValue(reply(fixture('not-found')))).recognize!(UNKNOWN))
      .resolves.toEqual({ known: false });
  });

  it('routes a waybill filed under J&T Express Germany, or detected as one of its waybills, to the adapter', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(fixture('delivered')));
    const tracker = createTracker({ fetcher, providers: [], env: {} });
    await expect(tracker.track({ number: DELIVERED, carrier: 'j-and-t-de' }, { budgetMs: 3000 }))
      .resolves.toMatchObject({ carrier: 'j-and-t-de', source: 'j-and-t-de', result: { current_stage: 'delivered' } });
    await expect(tracker.track({ number: DELIVERED }, { budgetMs: 3000 }))
      .resolves.toMatchObject({ carrier: 'j-and-t-de', source: 'j-and-t-de' });
    expect(fetcher.mock.calls.some(([url]) => String(url) === J_AND_T_DE_API)).toBe(true);
  });
});

describe('J&T Express Germany waybills', () => {
  it('claims JTDE and twelve digits only', () => {
    for (const number of [DELIVERED, RETURNED, UNKNOWN]) {
      expect(detectCarrierMatch(number), number).toMatchObject({ carrier: 'j-and-t-de', confidence: 'high' });
    }
    for (const number of ['JTDE01234567890', 'JTDE0123456789012', 'JTDF012345678901']) {
      expect(detectCarrierMatch(number).carrier, number).not.toBe('j-and-t-de');
    }
  });

  it('is asked for twelve digits with its check digit, first in Germany and once the others have missed elsewhere', () => {
    const asked = (number: string, countryHint: string) => recognitionCandidates(number, { countryHint }).filter((candidate) => candidate.carrier === 'j-and-t-de');
    for (const number of ['990099999995', 'E990099999995', 'DE990099999995']) {
      expect(detectCarrierMatch(number), number).toMatchObject({ carrier: 'unknown', confidence: 'low' });
      expect(recognitionCandidates(number, { countryHint: 'DE' })[0], number).toMatchObject({ carrier: 'j-and-t-de', countryMatch: 'home' });
      expect(asked(number, 'AT'), number).toEqual([expect.objectContaining({ lastResort: true })]);
    }
    expect(asked('990099999996', 'DE')).toEqual([]);
    expect(asked('990199999995', 'DE')).toEqual([]);
  });
});

describe('J&T Express Germany status vocabulary', () => {
  it('records every wording the map knows with the stage it gives', () => {
    for (const entry of statuses.entries as { wording: string; stage: string }[]) {
      expect(statusMap.stage(null, entry.wording.toLowerCase()), entry.wording).toBe(entry.stage);
      expect(jAndTDeStage(entry.wording), entry.wording).toEqual({ stage: entry.stage, source: 'carrier_map' });
    }
    expect(statusMapAnswer({ carrier: 'j-and-t-de', description: 'Your package has been successfully delivered. The delivery type is Mailbox.' }))
      .toEqual({ kind: 'mapped', stage: 'delivered' });
    expect(statusMapAnswer({ carrier: 'j-and-t-de', description: 'The package has been picked up by the recipient at the pickup station.' }))
      .toEqual({ kind: 'mapped', stage: 'delivered' });
    expect(statusMapAnswer({ carrier: 'j-and-t-de', description: 'Synthetic note' })).toEqual({ kind: 'unknown' });
    expect(jAndTDeStage('Synthetic note')).toBeNull();
  });
});

describe('J&T Express Germany in the reader\'s language', () => {
  const answering = (name: string) => vi.fn<typeof fetch>().mockImplementation(async () => reply(fixture(name)));
  const policy = sameInstantIdentityPolicy('j-and-t-de', { supportsScanMatching: true })!;
  const scan = (description: string, location = '', providerCode = '') => ({ stage: 'delivered', description, location, providerCode });
  const descriptions = (result: CarrierResult) => result.events!.map((event) => event.description);

  it('reads the reply in English and words each scan as the tracker words it in the reader\'s language, with the same stages', async () => {
    const english = await carrier(answering('delivered')).track({ number: DELIVERED });
    const fetcher = answering('delivered');
    const german = await carrier(fetcher).track({ number: DELIVERED, language: 'de-DE' });
    expect(descriptions(german)).toEqual([
      'Ihr Paket wurde erfolgreich zugestellt. Die Zustellart ist Nachbar.',
      'Die Sendung ist verladen und wird Ihnen in Kürze zugestellt',
      'Die Sendung wird vom Umschlagzentrum an den nächsten Bestimmungsort versandt',
      'Die Sendung ist im Umschlagzentrum eingetroffen und wird für den Weitertransport zur nächsten Station vorbereitet.',
      'Die Sendung wurde erfolgreich abgeholt und wird derzeit für den Transport vorbereitet',
    ]);
    expect(german).toEqual({ ...english, last_status_text: german.events![0]!.description, delivery_note: 'Nachbar',
      events: english.events!.map((event, index) => ({ ...event, description: german.events![index]!.description })) });
    expect(JSON.parse(String(fetcher.mock.calls[0]![1]!.body))).toEqual({ waybillNos: [DELIVERED], langType: 'EN' });

    // The other languages drop the delivery type and say the recipient took the parcel: that scan keeps its English.
    const french = await carrier(answering('delivered')).track({ number: DELIVERED, language: 'fr' });
    expect(descriptions(french)).toEqual([english.events![0]!.description, 'Le colis est chargé, la livraison va commencer',
      'Le colis a quitté le centre de transit pour la prochaine étape',
      'Le colis est arrivé au centre de transit et est en préparation pour la prochaine étape',
      'Le colis a été enlevé, en préparation pour le transport']);
    expect(french.last_status_text).toBe(english.last_status_text);
  });

  it('words the failed delivery and the return in each language, and keeps English for any other reader', async () => {
    const worded = async (language?: string) => descriptions(await carrier(answering('returned')).track({ number: RETURNED, language }));
    expect((await worded('it-IT')).slice(0, 4)).toEqual(['Il reso del pacco è stato completato', 'Il pacco è partito dal centro di smistamento verso la tappa successiva',
      'Il reso del pacco è iniziato', 'Consegna non riuscita: indirizzo non trovato']);
    expect((await worded('es')).slice(2, 5)).toEqual(['La devolución del paquete ha comenzado', 'Entrega fallida: dirección no encontrada',
      'El paquete está cargado, procederemos a la entrega']);
    expect((await worded('zh-Hans-CN'))[0]).toBe('货物已完成退回');
    expect((await worded('DE'))[0]).toBe('Die Rücksendung der Lieferung ist abgeschlossen');
    const english = await worded();
    for (const language of ['en-GB', 'pt-BR', 'ru', 'german', '']) expect(await worded(language), language).toEqual(english);
  });

  it('words every sentence the map knows, each back to its own English and stage', () => {
    const english = statuses.entries.filter((entry) => entry.language === 'en').map((entry) => entry.wording);
    expect(Object.keys(J_AND_T_DE_SENTENCES)).toEqual(expect.arrayContaining(english));
    for (const language of J_AND_T_DE_LANGUAGES) {
      const seen = new Set<string>();
      for (const [sentence, worded] of Object.entries(J_AND_T_DE_SENTENCES)) {
        const wording = worded[language];
        if (!wording) continue;
        expect(seen.has(wording), wording).toBe(false);
        seen.add(wording);
        expect(jAndTDeSentence(sentence.toUpperCase(), language), wording).toBe(wording);
        expect(jAndTDeEnglish(wording), wording).toBe(sentence);
        expect(statusMapAnswer({ carrier: 'j-and-t-de', description: wording }), wording)
          .toEqual(statusMapAnswer({ carrier: 'j-and-t-de', description: sentence }));
        expect(wording, wording).not.toMatch(/【|】|\+?\d{6,}|hotline|\s[.,]|\s$/u);
      }
    }
    // A delivery type stays English except in German.
    const mailbox = 'Your package has been successfully delivered. The delivery type is Mailbox.';
    expect(jAndTDeSentence(mailbox, 'de')).toBe('Ihr Paket wurde erfolgreich zugestellt. Die Zustellart ist Briefkasten.');
    for (const language of ['fr', 'es', 'it', 'zh'] as const) expect(jAndTDeSentence(mailbox, language)).toBe(mailbox);
    // A type the German reply has not been seen to name stands in its sentence as the English reply gives it.
    const garage = 'Your package has been successfully delivered. The delivery type is Garage.';
    expect(jAndTDeSentence(garage, 'de')).toBe('Ihr Paket wurde erfolgreich zugestellt. Die Zustellart ist Garage.');
    expect(jAndTDeEnglish('Ihr Paket wurde erfolgreich zugestellt. Die Zustellart ist Garage.')).toBe(garage);
    expect(jAndTDeSentence('Synthetic note', 'de')).toBe('Synthetic note');
    expect(jAndTDeEnglish('Synthetic note')).toBeUndefined();
  });

  it('lets a scan worded in another language take over its row only for the same sentence', () => {
    const stored = scan('Your package has been successfully delivered. The delivery type is Mailbox.');
    expect(policy).toMatchObject({ sourceCarrierId: 'j-and-t-de', storedSources: ['j-and-t-de'], matchEachScan: true });
    expect(policy.matches!(scan('Ihr Paket wurde erfolgreich zugestellt. Die Zustellart ist Briefkasten.'), stored)).toBe(true);
    expect(policy.matches!(stored, scan('Ihr Paket wurde erfolgreich zugestellt. Die Zustellart ist Briefkasten.'))).toBe(true);
    expect(policy.matches!(scan('Ihr Paket wurde erfolgreich zugestellt. Die Zustellart ist Nachbar.'), stored)).toBe(false);
    expect(policy.matches!(scan('Ihr Paket wurde erfolgreich zugestellt.'), stored)).toBe(false);
    expect(policy.matches!(scan('¡Envío entregado!'), scan('Ihr Paket wurde erfolgreich zugestellt.'))).toBe(true);
    expect(policy.matches!(scan('Ihr Paket wurde erfolgreich zugestellt.', '', '100'), { ...scan('¡Envío entregado!'), providerCode: '101' })).toBe(false);
    expect(policy.matches!(scan('Synthetic note'), scan('Zxq'))).toBe(false);
    expect(policy.matches!(stored, stored)).toBe(false);
  });

  it('records the templated sentences in each language with the template of their English', () => {
    const translated = statuses.entries.filter((entry) => 'english' in entry) as { wording: string; language: 'de'; english: string; template: string; stage: string }[];
    expect(new Set(translated.map((entry) => entry.language))).toEqual(new Set(J_AND_T_DE_LANGUAGES));
    for (const { wording, language, english, template, stage } of translated) {
      expect(jAndTDeSentence(english, language), wording).toBe(wording);
      expect(scanTemplate('j-and-t-de', { description: wording }), wording).toEqual({ id: template, language });
      expect(scanTemplate('j-and-t-de', { description: english })).toEqual({ id: template, language: 'en' });
      expect(statusMapAnswer({ carrier: 'j-and-t-de', description: wording }), wording).toEqual({ kind: 'mapped', stage });
    }
  });
});
