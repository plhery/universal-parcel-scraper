import { describe, expect, it } from 'vitest';
import { TrawlClient } from '../../core/transport/trawl.js';
import { viewerText } from '../../testing/viewerText.js';
import { dhlPolandBrowser, parseDhlPolandHistory } from './browser.js';

const WAYBILL = '99999999990';
const ENDPOINT = 'https://sprawdz.dhl.com.pl/';
const history = () => ({ number: WAYBILL, events: [
  { date: '04.03.2026', time: '10:15', location: 'Example delivery depot', description: 'Delivered to customer. The shipment received by Jane Example' },
  { date: '04.03.2026', time: '08:30', location: 'Example delivery depot', description: 'With delivery courier' },
  { date: '03.03.2026', time: '15:20', location: 'Example foreign depot', description: 'The shipment is handled in Sorting Center' },
] });
const capture = () => ({ url: ENDPOINT, status: 200, trackingNumberSubmitted: WAYBILL, headers: {}, body: JSON.stringify(history()),
  truncated: false, base64Encoded: false, error: null });
const service = (responses = [capture()], statusCode = 200) => new TrawlClient('https://browser.example.test', async () =>
  Response.json({ success: true, tier: 2, statusCode, html: '', capturedResponses: responses }));

describe('DHL Poland browser history', () => {
  it('keeps facility clocks local, maps observed wording and says who took the parcel', () => {
    const result = parseDhlPolandHistory(history(), WAYBILL);
    expect(result.summary_only).toBe(false);
    expect(result.last_update_local).toBe('2026-03-04T10:15:00');
    expect(result.events?.map(event => [event.local_time, event.stage])).toEqual([
      ['2026-03-04T10:15:00', 'delivered'], ['2026-03-04T08:30:00', 'out_for_delivery'], ['2026-03-03T15:20:00', 'in_transit'],
    ]);
    expect(result.events?.every(event => !event.time)).toBe(true);
    expect(result).not.toHaveProperty('timezone');
    expect(result.events?.[0]?.description).toBe('Delivered to customer. The shipment received by Jane Example');
    expect(result.signed_by).toBe('Jane Example');
    expect(viewerText({ ...result, current_stage: 'delivered' })).not.toContain('Jane Example');
    const polish = history();
    polish.events[0]!.description = 'Przesyłka doręczona do Odbiorcy. Przesyłka odebrana przez Jane Example.';
    expect(parseDhlPolandHistory(polish, WAYBILL)).toMatchObject({ signed_by: 'Jane Example',
      events: [{ description: 'Przesyłka doręczona do Odbiorcy. Przesyłka odebrana przez Jane Example.', stage: 'delivered' }, {}, {}] });
    // A sentence without its name says nothing more than the delivery.
    polish.events[0]!.description = 'Przesyłka doręczona do Odbiorcy. Przesyłka odebrana przez .';
    expect(parseDhlPolandHistory(polish, WAYBILL).events?.[0]?.description).toBe('Przesyłka doręczona do Odbiorcy.');
    expect(parseDhlPolandHistory(polish, WAYBILL)).not.toHaveProperty('signed_by');
  });
  it('reads a parcel collected from a shop as delivered, and a number where the page names who took it as nobody', () => {
    const collected = (by: string) => {
      const payload = history();
      payload.events[0]!.description = `Shipment collected from DHL Parcelshop. The shipment received by ${by}. Thank you!`;
      return parseDhlPolandHistory(payload, WAYBILL);
    };
    const numbered = collected('000000000000000');
    expect(numbered.events?.[0]).toMatchObject({ description: 'Shipment collected from DHL Parcelshop.', stage: 'delivered' });
    expect(numbered).not.toHaveProperty('signed_by');
    expect(JSON.stringify(numbered)).not.toContain('000000000000000');
    expect(collected('Jane Example')).toMatchObject({ signed_by: 'Jane Example', events: [{ stage: 'delivered' }, {}, {}] });
  });
  it('names who took the newest delivery, not one before the parcel moved on', () => {
    const signed = (...descriptions: string[]) => parseDhlPolandHistory({ number: WAYBILL, events: descriptions.map((description, index) =>
      ({ date: '04.03.2026', time: `${String(20 - index)}:15`, location: '', description })) }, WAYBILL).signed_by;
    const taken = 'Delivered to customer. The shipment received by Jane Example';
    const sorted = 'The shipment is handled in Sorting Center';
    expect(signed('Delivered to customer.', taken, 'With delivery courier')).toBe('Jane Example');
    expect(signed('Delivered to customer.', 'With delivery courier', sorted, taken)).toBeUndefined();
    expect(signed('Delivered to customer. The shipment received by John Sample', sorted, taken)).toBe('John Sample');
  });
  it('notes the safe place the recipient asked for, unless the parcel waits at a point', () => {
    const asked = (words: string, newest = 'With delivery courier') => {
      const payload = history();
      payload.events[0]!.description = newest;
      payload.events[1]!.description = words;
      return parseDhlPolandHistory(payload, WAYBILL);
    };
    const english = 'According to consignee request the parcel will be delivered to the safe place.';
    expect(asked(english)).toMatchObject({ delivery_note: 'safe place', events: [{}, { description: english }, {}] });
    expect(viewerText(asked(english))).not.toContain('safe place');
    expect(asked('Odbiorca złożył dyspozycję dot. doręczenia przesyłki do bezpiecznego miejsca doręczenia.').delivery_note)
      .toBe('bezpiecznego miejsca doręczenia');
    expect(asked(english, 'Shipment is waiting in Automat DHL BOX 24/7:Przykładowa 1 00-001 Miasto Opening hours: Mon.00:00 - 23:59'))
      .not.toHaveProperty('delivery_note');
    expect(parseDhlPolandHistory(history(), WAYBILL)).not.toHaveProperty('delivery_note');
  });
  it('names the locker or point where the parcel waits, and keeps it once collected there', () => {
    const at = (...descriptions: string[]) => parseDhlPolandHistory({ number: WAYBILL, events: descriptions.map((description, index) =>
      ({ date: '04.03.2026', time: `${String(20 - index)}:15`, location: '', description })) }, WAYBILL).pickup_point;
    const waiting = 'Shipment is waiting in Automat DHL BOX 24/7:Przykładowa 1 00-001 Miasto Opening hours: Mon.00:00 - 23:59 Sun.00:00 - 23:59';
    const point = 'Automat DHL BOX 24/7\nPrzykładowa 1 00-001 Miasto';
    expect(at(waiting, 'With delivery courier')).toBe(point);
    expect(at('Przesyłka oczekuje na odbiór w Automat DHL BOX 24/7: Przykładowa 1 00-001 Miasto Godziny otwarcia: Pon.00:00 - 23:59')).toBe(point);
    // The house number written against the postcode.
    expect(at('Przesyłka oczekuje na odbiór w Automat DHL BOX 24/7:Przykładowa 100-001 Miasto Godziny otwarcia: Pon.00:00 - 23:59')).toBe(point);
    // A notice does not end the wait.
    expect(at('The recipient was informed about the date of delivery.', waiting)).toBe(point);
    expect(at('Shipment collected from DHL Parcelstation. . Thank you!', waiting)).toBe(point);
    // Not where the parcel no longer is, nor for a delivery to the door.
    expect(at('Shipment returned do sender. Time for receipt has passed', waiting)).toBeUndefined();
    expect(at('Delivered to customer.', 'With delivery courier', waiting)).toBeUndefined();
    // A place it has yet to reach is not named.
    expect(at('Delivery in the way to the DHL Point')).toBeUndefined();
  });
  it('reads when the locker or point is open, while the parcel waits there', () => {
    const at = (...descriptions: string[]) => {
      const result = parseDhlPolandHistory({ number: WAYBILL, events: descriptions.map((description, index) =>
        ({ date: '04.03.2026', time: `${String(20 - index)}:15`, location: '', description })) }, WAYBILL, Date.parse('2026-03-04T21:00:00Z'));
      expect(result.pickup_point).toBe('Punkt DHL POP Sklep\nPrzykładowa 1 00-001 Miasto');
      return result.pickup_hours;
    };
    const polish = (hours: string) => `Przesyłka oczekuje na odbiór w Punkt DHL POP Sklep: Przykładowa 1 00-001 Miasto Godziny otwarcia: ${hours}`;
    const english = (hours: string) => `Shipment is waiting in Punkt DHL POP Sklep:Przykładowa 1 00-001 Miasto Opening hours: ${hours}`;
    const [day, short] = [[['06:00', '22:30']], [['09:00', '14:00']]];
    expect(at(polish('Pon.06:00 - 22:30 Wt.06:00 - 22:30 Śr.06:00 - 22:30 Czw.06:00 - 22:30 Piąt.06:00 - 22:30 Sob.09:00 - 14:00 Niedz.00:00 - 23:59')))
      .toEqual({ time_zone: 'Europe/Warsaw', read_at: '2026-03-04T21:00:00Z', week: [day, day, day, day, day, short, [['00:00', '24:00']]] });
    // A notice does not end the wait.
    expect(at('The recipient was informed about the date of delivery.',
      english('Mon.06:00 - 22:30 Tue.06:00 - 22:30 Wed.06:00 - 22:30 Thu.06:00 - 22:30 Fri.06:00 - 22:30 Sat.09:00 - 14:00'))?.week)
      .toEqual([day, day, day, day, day, short, null]);
    // A day told twice, or in another form, is not told; the others stay.
    expect(at(english('Mon.06:00 - 22:30 Mon.09:00 - 14:00 Tue.closed Wed.06:00 Thu.06:00 - 12:00, 13:00 - 22:30 Fri.22:30 - 06:00 Sat.09:00 - 14:00.'))?.week)
      .toEqual([null, null, null, [['06:00', '12:00'], ['13:00', '22:30']], null, short, null]);
    for (const none of ['', 'Mon.00:00 - 00:00', 'all day', 'Mon.']) expect(at(english(none)), none).toBeUndefined();
    expect(at('Shipment is waiting in Punkt DHL POP Sklep:Przykładowa 1 00-001 Miasto')).toBeUndefined();
    expect(at('Shipment collected from DHL Parcelstation. . Thank you!', english('Mon.06:00 - 22:30'))).toBeUndefined();
  });
  it('holds back the end of a return until its planned time', () => {
    const payload = history();
    payload.events[0]!.description = 'The shipment was returned to the Sender.';
    payload.events[1]!.description = 'The shipment has reached DHL Terminal Example';
    // 10:15 in Poland is 09:15 UTC.
    const before = parseDhlPolandHistory(payload, WAYBILL, Date.parse('2026-03-04T09:00:00Z'));
    expect(before.events?.map(event => event.stage)).toEqual(['in_transit', 'in_transit']);
    expect(before.last_update_local).toBe('2026-03-04T08:30:00');
    expect(before).toMatchObject({ written_ahead: ['2026-03-04T10:15:00+01:00'],
      planned_events: [{ time: '2026-03-04T10:15:00+01:00', description: 'The shipment was returned to the Sender.', stage: 'returned' }] });
    const after = parseDhlPolandHistory(payload, WAYBILL, Date.parse('2026-03-04T09:12:00Z'));
    expect(after.events?.[0]).toMatchObject({ stage: 'returned', local_time: '2026-03-04T10:15:00' });
    expect(after).not.toHaveProperty('written_ahead');
    // A page with nothing else has no history yet.
    payload.events.splice(1);
    expect(() => parseDhlPolandHistory(payload, WAYBILL, Date.parse('2026-03-03T09:00:00Z'))).toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
  });
  it('requires the complete waybill and valid rows, dates and clock readings', () => {
    for (const payload of [{ ...history(), number: '0' + WAYBILL }, { ...history(), number: Number(WAYBILL) },
      { ...history(), events: [null] }, { ...history(), events: [{ ...history().events[0], date: '31.02.2026' }] },
      { ...history(), events: [{ ...history().events[0], time: '24:00' }] }]) {
      expect(() => parseDhlPolandHistory(payload, WAYBILL)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    }
    expect(() => parseDhlPolandHistory({ challenge: true }, WAYBILL)).toThrowError(expect.objectContaining({ kind: 'challenge' }));
    expect(() => parseDhlPolandHistory({ number: WAYBILL, events: [] }, WAYBILL)).toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
  });
  it("reads the courier's delivery hours and a terminal's planned delivery day", () => {
    const payload = history();
    payload.events[1]!.description = 'With delivery courier. Expected delivery hours: 08:00-12:00.';
    payload.events[2]!.description = 'The shipment has reached DHL terminal in . Planned date of delivery to: 04-03-2026.';
    expect(parseDhlPolandHistory(payload, WAYBILL).events?.slice(1).map(event => event.stage)).toEqual(['out_for_delivery', 'in_transit']);
    // A terminal the page leaves unnamed reads without the empty slot.
    expect(parseDhlPolandHistory(payload, WAYBILL).events?.[2]?.description)
      .toBe('The shipment has reached DHL terminal. Planned date of delivery to: 04-03-2026.');
    payload.events[2]!.description = 'The shipment has reached DHL terminal in Example. Planned date of delivery to: 04-03-2026.';
    expect(parseDhlPolandHistory(payload, WAYBILL).events?.[2]?.stage).toBe('in_transit');
  });
  it('reads the scans of a parcel sent abroad', () => {
    const payload = history();
    payload.events[0]!.description = 'The shipment has been delivered to the recipient.';
    payload.events[1]!.description = 'The shipment has arrived at gateway in destination country.';
    payload.events[2]!.description = 'The shipment left the origin country';
    payload.events.push({ date: '02.03.2026', time: '15:06', location: '', description: 'The shipment has reached DHL terminal in .' });
    expect(parseDhlPolandHistory(payload, WAYBILL).events?.map(event => event.stage)).toEqual(['delivered', 'in_transit', 'in_transit', 'accepted']);
    expect(parseDhlPolandHistory(payload, WAYBILL).events?.[3]?.description).toBe('The shipment has reached DHL terminal.');
    payload.events[0]!.description = 'The shipment has arrived at delivery depot.';
    expect(parseDhlPolandHistory(payload, WAYBILL).events?.[0]?.stage).toBe('in_transit');
    // A wrong address abroad sends the parcel back, and it leaves a gateway hours later: the return
    // is announced, not done, so the parcel stays open.
    payload.events[0]!.description = "The shipment couldn't be delivered because of bad/incorrect address and will be returned to the sender.";
    expect(parseDhlPolandHistory(payload, WAYBILL).events?.[0]?.stage).toBe('exception');
    payload.events[0]!.description = 'The shipment has left the gateway in origin country.';
    expect(parseDhlPolandHistory(payload, WAYBILL).events?.[0]?.stage).toBe('in_transit');
    // The page now words the delivery so; rows stored with the older wording keep it.
    payload.events[0]!.description = 'The shipment was delivered to the Recipient. The shipment received by Jane Example';
    expect(parseDhlPolandHistory(payload, WAYBILL).events?.[0]).toMatchObject({
      description: 'The shipment was delivered to the Recipient. The shipment received by Jane Example', stage: 'delivered' });
  });
  it('reads the way to a locker or point in transit, the locker or point holding the parcel as ready for pickup, and its collection as delivered', () => {
    const way = history();
    way.events[0]!.description = 'Delivery in the way to the DHL Point';
    expect(parseDhlPolandHistory(way, WAYBILL).events?.[0]).toMatchObject({ stage: 'in_transit' });
    const payload = history();
    payload.events[0]!.description = 'Shipment is waiting in Automat DHL BOX 24/7:Przykładowa 1 00-001 Miasto Opening hours: Mon.00:00 - 23:59 Sun.00:00 - 23:59';
    expect(parseDhlPolandHistory(payload, WAYBILL).events?.[0]).toMatchObject({ stage: 'ready_for_pickup' });
    // Its recipient collects the parcel there.
    payload.events[0]!.description = 'Shipment collected from DHL Parcelstation. . Thank you!';
    expect(parseDhlPolandHistory(payload, WAYBILL).events?.[0]).toMatchObject({ stage: 'delivered' });
    // Its sender left one there: DHL has it. One the courier has yet to fetch from the sender is still announced.
    payload.events[0]!.description = 'Przesyłka nadana w Punkcie DHL POP oczekuje na odbiór przez kuriera DHL.';
    expect(parseDhlPolandHistory(payload, WAYBILL).events?.[0]).toMatchObject({ stage: 'accepted' });
    payload.events[0]!.description = 'Shipment sent in DHL is waiting for courier pick-up';
    expect(parseDhlPolandHistory(payload, WAYBILL).events?.[0]).toMatchObject({ stage: 'registered' });
  });
  it('files a notice that moves nothing as pending and keeps unknown wording without guessing a stage', () => {
    const payload = history(); payload.events[0]!.description = 'The recipient was informed about the date of delivery.';
    expect(parseDhlPolandHistory(payload, WAYBILL).events?.[0]).toMatchObject({ stage: 'pending' });
    payload.events[0]!.description = 'The recipient was informed about something new.';
    expect(parseDhlPolandHistory(payload, WAYBILL).events?.[0]).not.toHaveProperty('stage');
  });
  it('reads the recipient\'s choice of another delivery time as a notice, and the wait for the next round as transit', () => {
    const payload = history();
    payload.events[0]!.description = 'Przesyłka oczekuje na kolejny cykl doręczenia.';
    payload.events[1]!.description = 'Zgodnie z decyzją Odbiorcy przesyłka będzie oczekiwała na odbiór w ustalonym miejscu/czasie';
    const events = parseDhlPolandHistory(payload, WAYBILL).events;
    expect([events?.[0]?.stage, events?.[1]?.stage]).toEqual(['in_transit', 'pending']);
  });
  it('reads each scan of the page in Polish as its English wording', () => {
    const pairs: [string, string, string][] = [
      ['The shipment has reached DHL terminal in Example. Planned date of delivery to: 04-03-2026.',
        'Przesyłka dotarła do oddziału nadawczego DHL Parcel Example. Przewidywana data doręczenia do: 04-03-2026.', 'in_transit'],
      // The page can leave the terminal's town blank.
      ['The shipment has reached DHL terminal in . Planned date of delivery to: 04-03-2026.',
        'Przesyłka dotarła do oddziału nadawczego DHL Parcel . Przewidywana data doręczenia do: 04-03-2026.', 'in_transit'],
      // The first terminal, before DHL adds the planned delivery day.
      ['The shipment has reached DHL terminal in Example.', 'Przesyłka dotarła do oddziału nadawczego DHL Parcel Example.', 'accepted'],
      ['The shipment has reached DHL terminal in .', 'Przesyłka dotarła do oddziału nadawczego DHL Parcel .', 'accepted'],
      ['The shipment has reached DHL Terminal Example (branch in Sample)', 'Przesyłka dotarła do oddziału DHL eCommerce Example (z siedzibą w Samplu).', 'in_transit'],
      ['The shipment has reached DHL Terminal', 'Przesyłka dotarła do oddziału DHL eCommerce .', 'in_transit'],
      ['The shipment has reached DHL Terminal. Delivery to the Recipient is expected on the next working day.',
        'Przesyłka dotarła do oddziału DHL eCommerce. Doręczenie do Odbiorcy planowane jest w kolejnym dniu roboczym.', 'in_transit'],
      ['The shipment has reached DHL Terminal Example. Delivery to the Recipient is expected today. Delivery hours: from 17:00 to 22:00.',
        'Przesyłka dotarła do Terminala DHL Parcel Example. W dniu dzisiejszym zostanie przekazana Kurierowi DHL Parcel do doręczenia. Planowane godziny doręczenia: od 17:00 do 22:00.', 'in_transit'],
      ['The shipment is handled in Sorting Center', 'Przesyłka jest obsługiwana w Centrum Sortowania', 'in_transit'],
      ['The shipment is processed at sorting center.', 'Przesyłka jest obsługiwana w centrum sortowania.', 'in_transit'],
      ['The shipment has arrives at sorting center.', 'Przesyłka została przyjęta w centrum sortowania.', 'in_transit'],
      ['The shipment has arrived at delivery depot.', 'Przesyłka przyjęta w oddziale doręczającym.', 'in_transit'],
      ['With delivery courier.', 'Przesyłka przekazana kurierowi do doręczenia.', 'out_for_delivery'],
      ['With delivery courier. Expected delivery hours: 08:00-12:00.',
        'Przesyłka przekazana kurierowi do doręczenia. Przewidywane godziny doręczenia: 08:00-12:00.', 'out_for_delivery'],
      ['According to consignee request the parcel will be delivered to the safe place.',
        'Odbiorca złożył dyspozycję dot. doręczenia przesyłki do bezpiecznego miejsca doręczenia.', 'pending'],
      ['DHL Courier did not reach the Recipient at the indicated delivery address. The shipment will be waiting for collection in DHL POP in the nearest area.',
        'Kurier DHL nie zastał Odbiorcy pod wskazanym adresem doręczenia. Przesyłka będzie oczekiwać na odbiór w Punkcie DHL POP / Automacie DHL POP BOX w najbliższej okolicy.', 'failed_attempt'],
      ['Shipment is waiting in Automat DHL BOX 24/7:Przykładowa 1 00-001 Miasto Opening hours: Mon.00:00 - 23:59',
        'Przesyłka oczekuje na odbiór w Automat DHL BOX 24/7:Przykładowa 1 00-001 Miasto Godziny otwarcia: Pon.00:00 - 23:59', 'ready_for_pickup'],
      ['The shipment has been delivered to the recipient.', 'Przesyłka została doręczona do odbiorcy.', 'delivered'],
      ['The Recipient has refused to accept the shipment and it will be returned to the Sender',
        'Odbiorca odmówił przyjęcia przesyłki i zostanie ona zwrócona do Nadawcy', 'exception'],
      ['Shipment returned do sender. Time for receipt has passed', 'Zwrot przesyłki do nadawcy - minął termin odbioru', 'exception'],
      ['Delivery in the way to the Sender', 'Przesyłka w trakcie zwrotu do Nadawcy', 'exception'],
      ['The shipment was returned to the Sender.', 'Przesyłka została zwrócona do nadawcy.', 'returned'],
      ['Delivery in the way to the DHL Point', 'Przesyłka w drodze do Punktu DHL POP', 'in_transit'],
      ['Shipment collected from DHL Parcelstation. . Thank you!', 'Przesyłka została odebrana z Punktu DHL POP. Dziękujemy!', 'delivered'],
    ];
    for (const [english, polish, stage] of pairs) {
      const payload = history();
      payload.events[0]!.description = english;
      payload.events[1]!.description = polish;
      const events = parseDhlPolandHistory(payload, WAYBILL).events;
      expect([events?.[0]?.stage, events?.[1]?.stage], english).toEqual([stage, stage]);
    }
  });
  it('opens the page in the language it is asked for, English by default', async () => {
    const urls: string[] = [];
    const client = new TrawlClient('https://browser.example.test', async (_url, init) => {
      urls.push(JSON.parse(String(init?.body)).url);
      return Response.json({ success: true, tier: 2, statusCode: 200, html: '', capturedResponses: [capture()] });
    });
    await dhlPolandBrowser(client, WAYBILL, new AbortController().signal, 30_000);
    await dhlPolandBrowser(client, WAYBILL, new AbortController().signal, 30_000, 'pl');
    expect(urls).toEqual([`${ENDPOINT}?sn=${WAYBILL}&lang=en-gb`, `${ENDPOINT}?sn=${WAYBILL}&lang=pl-pl`]);
  });
  it('requires request binding and lets the latest refusal override an earlier success', async () => {
    const signal = new AbortController().signal;
    await expect(dhlPolandBrowser(service(), WAYBILL, signal, 5000)).resolves.toMatchObject({ summary_only: false });
    await expect(dhlPolandBrowser(service([{ ...capture(), trackingNumberSubmitted: '99999999991' }]), WAYBILL, signal, 5000))
      .rejects.toMatchObject({ kind: 'schema' });
    await expect(dhlPolandBrowser(service([capture(), { ...capture(), status: 429, body: '' }]), WAYBILL, signal, 5000))
      .rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(dhlPolandBrowser(service([]), WAYBILL, signal, 5000)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(dhlPolandBrowser(service([{ ...capture(), truncated: true }]), WAYBILL, signal, 5000))
      .rejects.toMatchObject({ kind: 'transport' });
  });
});
