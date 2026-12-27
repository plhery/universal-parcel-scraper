import { describe, expect, it } from 'vitest';
import points from './points.json' with { type: 'json' };
import { swissPostHours, swissPostPoint, swissPostPointId } from './points.js';

describe('swissPostPoint', () => {
  it('finds every listed point by its own name, with its address', () => {
    for (const [name, street, zip, town] of points) {
      expect(swissPostPoint(name!)).toBe(`${name}\n${street}\n${zip} ${town}`);
    }
  });

  it('reads a scan\'s place in its own word order, without the network\'s name', () => {
    expect(swissPostPoint('Zürich City PickMup 8001')).toBe('PickMup Zürich City\nLöwenstrasse 35\n8001 Zürich');
    expect(swissPostPoint('Zürich Sihlpost My Post 24 8004')).toBe('My Post 24 8004 Zürich Sihlpost\nKasernenstrasse 97\n8004 Zürich');
    // The former tracker ended the name with the site number.
    expect(swissPostPoint('Zürich Sihlpost My Post 24 800473')).toBe('My Post 24 8004 Zürich Sihlpost\nKasernenstrasse 97\n8004 Zürich');
  });

  it('matches the postcode the listed name carries or the address\'s, and nothing else', () => {
    // Listed as "My Post Service 8325 Effretikon MPS Distributionsbasis", at Vogelsangstrasse 14, 8307 Effretikon.
    const effretikon = 'My Post Service 8325 Effretikon MPS Distributionsbasis\nVogelsangstrasse 14\n8307 Effretikon';
    expect(swissPostPoint('Effretikon MPS Distributionsbasis 8325')).toBe(effretikon);
    expect(swissPostPoint('Effretikon MPS Distributionsbasis 8307')).toBe(effretikon);
    expect(swissPostPoint('Effretikon MPS Distributionsbasis 8000')).toBe('Effretikon MPS Distributionsbasis 8000');
  });
});

describe('swissPostHours', () => {
  const ID = '001MP24_0014908';
  const day = (date: string, ...slices: [string, string][]) => `<CalculatedOpeningHours><Date>${date}</Date>${slices.map(([from, until]) =>
    `<TimeSlice><TimeFrom>${from}</TimeFrom><TimeUntil>${until}</TimeUntil></TimeSlice>`).join('')}</CalculatedOpeningHours>`;
  const counter = (days: string) => `<Counter CounterTypeId="00199" Id="${ID}_00199">${days}</Counter>`;
  const poi = (body: string, id = ID) => `<POI Id="${id}" POITypeId="001MP24" xmlns=""><Description lang="de">Beispiel</Description>${body}</POI>`;
  const read = (xml: string) => swissPostHours(xml, ID, Date.parse('2026-12-29T23:30:00Z'));

  it('has the id of every listed point', () => {
    for (const [name, , , , id] of points) expect(swissPostPointId(swissPostPoint(name!))).toBe(id);
    expect(swissPostPointId('Beispielort 8000')).toBeUndefined();
  });

  it('reads the days worked out from the Swiss day on, those left out in between as closed', () => {
    expect(read(poi(counter(day('2026-12-29', ['09:00:00.0', '20:00:00.0']) + day('2026-12-31', ['09:00:00.0', '12:00:00.0'], ['14:00:00.0', '18:00:00.0'])
      + day('2027-01-02', ['00:00:00.0', '23:59:59.0']))))).toMatchObject({ time_zone: 'Europe/Zurich',
      days: { '2026-12-30': [], '2026-12-31': [['09:00', '12:00'], ['14:00', '18:00']], '2027-01-01': [], '2027-01-02': [['00:00', '24:00']] } });
  });

  it('tells none for another point, several counters, no days or hours that can\'t be read', () => {
    const open = day('2026-12-31', ['09:00:00.0', '18:00:00.0']);
    expect(read(poi(counter(open)))).not.toBeNull();
    for (const xml of [poi(counter(open), '001MP24_0000000'), poi(counter(open) + counter(open)), poi(counter('')), poi(counter(open + open)),
      poi(counter(day('2026-12-31', ['18:00:00.0', '09:00:00.0']))), poi(counter(day('2026-12-31', ['', '18:00:00.0']))), '<html></html>']) expect(read(xml)).toBeNull();
  });
});
