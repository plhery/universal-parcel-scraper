import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { accountsFor, adapter, LOOKUP } from './adapter.js';
import { parseFastEstPage } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.html');
const missing = fixture('not-found.html');
const SAMPLE = 'FAST0172325';
const withReference = (reference: string) => found.replaceAll(`Rif: ${SAMPLE}`, `Rif: ${reference}`);
const step = (title: string, description: string, when: string, who = 'Cliente') => `<li class="list__item">
  <span class="list__title">${title}</span><span class="list__description">${description}</span>
  <span class="list__delivery"><div class="row"><div class="col-auto"><span>${when}</span></div><div class="col-auto"><span>${who}</span></div></div></span></li>`;
const withSteps = (...steps: string[]) => found.replace(/<ul class="list">[\s\S]*?<\/ul>/, `<ul class="list">${steps.join('\n')}</ul>`);
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Fast.Est', () => {
  it('reads the steps newest first at their wall clocks, staged by the statuses seen', () => {
    const result = parseFastEstPage(found, 'fast 0172325');
    expect(result.events!.map(({ local_time, description, stage }) => [local_time, description, stage])).toEqual([
      ['2023-07-31T11:27:00', 'Ritiro evaso (merce ritirata ed eventuali servizi erogati).', 'accepted'],
      ['2023-07-27T15:03:00', 'Appuntamento confermato per il 28/07/2023 dalle 11:00 alle 16:00.', undefined],
      ['2023-07-27T14:59:00', 'Ritiro pre-pianificato. Verrà contattato telefonicamente per concordare con Lei l\'appuntamento.', 'registered'],
      ['2023-07-22T23:48:00', 'Ritiro inserito a portale.', 'registered'],
    ]);
    expect(result).toMatchObject({ current_stage: 'accepted', current_stage_source: 'carrier_map', last_update: null,
      last_update_local: '2023-07-31T11:27:00', expected_delivery: null });
    expect(result.events!.every((event) => !event.time && !event.location)).toBe(true);
    // The goods, who acted, the map and the hub's contacts stay out of the result.
    expect(JSON.stringify(result)).not.toMatch(/Cliente|Esempio|PANNELLO|4333424|example\.com/);
  });

  it('keeps an appointment from moving the stage, joins a status to a sentence that does not repeat it, and stages others by wording', () => {
    const result = parseFastEstPage(withSteps(
      step('Ritiro pre-pianificato', 'Ritiro pre-pianificato.', '27/07/2023 14:59'),
      step('Appuntamento confermato', 'Appuntamento confermato per il 28/07/2023 dalle 11:00 alle 16:00.', '27/07/2023 15:03'),
    ), SAMPLE);
    expect(result).toMatchObject({ current_stage: 'registered', last_status_text: 'Appuntamento confermato per il 28/07/2023 dalle 11:00 alle 16:00.' });
    // The archived capture words the same step as the pickup's own confirmation.
    expect(parseFastEstPage(withSteps(step('Ritiro confermato', 'Ritiro confermato per il 28/07/2023 dalle 11:00 alle 16:00.', '27/07/2023 15:03')), SAMPLE)
      .events).toEqual([{ local_time: '2023-07-27T15:03:00', description: 'Ritiro confermato per il 28/07/2023 dalle 11:00 alle 16:00.',
      stage: 'registered', stage_source: 'carrier_map' }]);
    const delivered = parseFastEstPage(withSteps(step('In consegna', 'Il mezzo è partito.', '28/07/2023 08:10'),
      step('Consegnato', '', '28/07/2023 11:42', 'Autista Esempio'), step('Consegnato', '', '28/07/2023 11:42')), SAMPLE);
    expect(delivered.events!.map(({ description, stage }) => [description, stage])).toEqual([
      ['Consegnato', 'delivered'],
      ['In consegna: Il mezzo è partito.', 'out_for_delivery'],
    ]);
    expect(delivered).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
  });

  it('reads the notice as not found, an order without steps as no history, and another reference as inconclusive', () => {
    expect(() => parseFastEstPage(missing, 'FAST9900001')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseFastEstPage(withSteps(), SAMPLE)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseFastEstPage(withReference('FAST0172332'), SAMPLE)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseFastEstPage('<html><title>Just a moment...</title></html>', SAMPLE)).toThrow(expect.objectContaining({ kind: 'challenge' }));
  });

  it('refuses pages it cannot read', () => {
    for (const page of ['<html></html>', found.replaceAll(`<b>Rif: ${SAMPLE}</b>`, '<b></b>'), withSteps(step('Ritiro evaso', '', '2023-07-31 11:27')),
      withSteps(step('Ritiro evaso', '', '31/02/2023 11:27'))]) {
      expect(() => parseFastEstPage(page, SAMPLE), page.slice(0, 40)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('asks the account a reference points to first, then the other, and reads not found only when neither holds it', async () => {
    expect(accountsFor(SAMPLE)).toEqual([137, 67]);
    expect(accountsFor('UE12345678')).toEqual([67, 137]);
    const nowhere = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 200 }));
    const tracker = adapter(environment(nowhere));
    await expect(tracker.track({ number: 'FAST9900001' })).rejects.toMatchObject({ kind: 'not_found' });
    expect(nowhere.mock.calls.map(([url]) => String(url))).toEqual([`${LOOKUP}/137/FAST9900001`, `${LOOKUP}/67/FAST9900001`]);
    await expect(tracker.recognize!('FAST9900001')).resolves.toEqual({ known: false });
    const second = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(missing, { status: 200 }))
      .mockResolvedValueOnce(new Response(withReference('UE12345678'), { status: 200 }));
    await expect(adapter(environment(second)).track({ number: 'ue12345678' })).resolves.toMatchObject({ current_stage: 'accepted' });
    expect(second.mock.calls.map(([url]) => String(url))).toEqual([`${LOOKUP}/67/UE12345678`, `${LOOKUP}/137/UE12345678`]);
    const first = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(first)).recognize!(SAMPLE)).resolves.toMatchObject({ known: true });
    expect(first).toHaveBeenCalledTimes(1);
    for (const number of ['FAST', 'ABCDEFGH', 'FAST/0172325', 'FAST?0172325', `FAST${'0'.repeat(40)}`]) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: SAMPLE })).rejects.toMatchObject({ kind: 'rate_limited' });
    expect(throttled).toHaveBeenCalledTimes(1);
    const refused = vi.fn<typeof fetch>().mockResolvedValue(new Response('<html><title>403 Forbidden</title></html>', { status: 403 }));
    await expect(adapter(environment(refused)).track({ number: SAMPLE })).rejects.toMatchObject({ kind: 'transport' });
  });
});
