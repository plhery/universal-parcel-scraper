import { describe, expect, it } from 'vitest';
import { russianPostcodeZone } from './clock.js';

describe('The clock of a Russian post office', () => {
  it.each([
    ['101000', 'Europe/Moscow'], ['454000', 'Asia/Yekaterinburg'], ['644000', 'Asia/Omsk'], ['664000', 'Asia/Irkutsk'], ['669000', 'Asia/Irkutsk'], ['690000', 'Asia/Vladivostok'],
    // The Altai Republic and Tuva keep Krasnoyarsk's time, seven hours ahead of UTC.
    ['649000', 'Asia/Krasnoyarsk'], ['667000', 'Asia/Krasnoyarsk'], ['668000', 'Asia/Krasnoyarsk'],
  ])('is the one of its region: %s', (postcode, zone) => expect(russianPostcodeZone(postcode)).toBe(zone));

  it('is unknown for anything but six digits', () => {
    for (const other of ['', '10100', '1010000', '790000', 'MD2006']) expect(russianPostcodeZone(other)).toBeNull();
  });
});
