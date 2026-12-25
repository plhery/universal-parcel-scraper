// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { englishHalf, statusWordings } from './english.js';

describe('a carrier’s listed wordings', () => {
  const wordings = statusWordings([
    { wording: '已揽收。', english: 'Collected.', stage: 'accepted' },
    { wording: 'Left the hub', stage: 'in_transit' },
    { wording: 'Working on it...', stage: 'in_transit' },
    { wording: 'Notice sent.', stage: null },
  ]);

  it('reads a sentence with its closing full stop or without it', () => {
    for (const wording of ['left the hub', 'left the hub.', 'collected', 'collected.']) expect(wordings.stage(wording), wording).toBeDefined();
    expect(wordings.unstaged('notice sent')).toBe(true);
    expect(wordings.stage('notice sent')).toBeUndefined();
  });

  it('keeps an ellipsis apart from a full stop', () => {
    expect(wordings.stage('working on it...')).toBe('in_transit');
    expect(wordings.stage('working on it')).toBeUndefined();
    expect(wordings.stage('left the hub..')).toBeUndefined();
  });

  it('reads the English half of an entry in Chinese and English, after the entries’ own words', () => {
    const both = statusWordings([
      { wording: '航班已到达（The flight has arrived）', stage: 'in_transit' },
      { wording: '清关中 Customs clearance in progress', stage: 'customs' },
      { wording: 'Customs clearance in progress', stage: 'in_transit' },
    ]);
    expect(both.stage('the flight has arrived')).toBe('in_transit');
    expect(both.stage('customs clearance in progress')).toBe('in_transit');
  });
});

describe('englishHalf', () => {
  it.each([
    ['航班落地，拆板中 Flight landing, dismantling board in progress', 'Flight landing, dismantling board in progress'],
    ['清关中（ Customs held ）', 'Customs held'],
    ['预计配载01-02航班（Estimated flight departure time (ETD:January 2)', 'Estimated flight departure time (ETD:January 2)'],
    ['货物已交UPS/USPS,The goods have been delivered to UPS/USPS', 'The goods have been delivered to UPS/USPS'],
    ['二程已起飞，续飞 AKL Second leg has departed, continuing to AKL', 'Second leg has departed, continuing to AKL'],
    ['已装柜(船名航次：EXAMPLE SHIP 014E)', undefined],
    ['已送达12pm to Example', undefined],
    ['货件信息已发送给 FedEx', undefined],
  ])('reads %j as %j', (wording, half) => expect(englishHalf(wording)).toBe(half));
});
