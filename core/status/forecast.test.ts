import { describe, expect, it } from 'vitest';
import { statusMapAnswer } from '../catalog/statusMaps.js';
import { stepBeforeForecast, transportForecast } from './forecast.js';
import { classifyWording } from './wording.js';
import { trackingLanguageStage } from './language.js';
import { normalizeStatusWording } from './statusMap.js';

const forecast = (row: string) => transportForecast(normalizeStatusWording(row));

// Made-up days, in the layouts forwarders' staff write them in.
const CHINESE_DAYS = ['12.18日', '12.18号', '12/18号', '12/18', '12-18', '12月18日', '2026-12-18', '2026/12/18日', '18号', '1.3日', '12月18日 08:15'];
const ENGLISH_DAYS = ['12.18', '12/18', '12-18', '2026-12-18', '2026-12-18 09:15:00', 'December 18th', 'Dec 18', 'Dec. 18', 'Dec? 18', 'the 18th', '18 December 2026'];

describe('the day a flight or a ship is expected', () => {
  it('is read in Chinese whatever the layout of its day', () => {
    for (const day of CHINESE_DAYS) {
      for (const row of [`预计${day}起飞`, `航班预计${day}起飞`, `预计${day}航班`, `预计${day}的航班`, `预计安排${day} 航班`, `预计配载${day}航班`, `预计配载航班${day}`, `航班延误，预计${day}落地`,
        `官网更新预计${day}开船，预计${day}到港，具体以实际到港为准`, `预计航班落地时间(${day})`, `预计到港时间：${day}`]) {
        expect(forecast(row), row).toBe(true);
      }
    }
    // The same again in English after it.
    for (const row of ['预计12.18航班（Expected flight 12.18）', '预计配载航班12月18日,Expected flight on December 18th', '预计18号落地 the flight will be delayed and is expected to land on the 18th']) expect(forecast(row), row).toBe(true);
  });

  it('is read in English whatever the layout of its day', () => {
    for (const day of ENGLISH_DAYS) {
      for (const row of [`Flight ETD ${day}.`, `ETA: ${day}`, `Estimated departure is ${day}`, `Estimated time of arrival ${day}`, `Expected flight date is ${day}`,
        `Flight scheduled for ${day}`, `Flight delayed. Estimated departure: ${day}`, `The flight is expected to take off on ${day}`, `The flight is expected to depart on ${day} and land on ${day}`,
        `Sorry, the second flight has been delayed and is expected to land on ${day}`]) {
        expect(forecast(row), row).toBe(true);
      }
    }
  });

  it('leaves a row that also tells what happened, or that announces something else', () => {
    for (const row of ['航班起飞，预计18号落地', '货物已交机场，预计18号的航班', '已装柜，预计12.18开船，预计1.15到港', '已配载航班预计18号起飞',
      '预计18号落地 The flight has departed and is expected to land on the 18th', 'The flight has departed and is expected to land on 12.18',
      'Flight departed, expected to land on 12.18', '预计12.18日送达', '预计12.18日派送', '预计12.18日起飞，请联系客服',
      'Estimated delivery 12-18', 'Your parcel is expected to be delivered on 12-18', 'Expected delivery date is December 18th', 'Flight departed 12-18', '航班起飞', '']) {
      expect(forecast(row), row).toBe(false);
    }
  });

  it('names the step such a row tells before the day', () => {
    expect(stepBeforeForecast('航班起飞，预计18号落地')).toBe('航班起飞');
    expect(stepBeforeForecast('货物已交机场,预计12/18号的航班')).toBe('货物已交机场');
    expect(stepBeforeForecast('已装柜，预计12.18开船，预计1.15到港')).toBe('已装柜');
    for (const row of ['航班延误，预计18号落地', '预计12.18开船，预计1.15到港', '航班起飞，预计18号送达', '航班起飞']) expect(stepBeforeForecast(row), row).toBeUndefined();
  });

  it('has no stage of its own in words, and a freight scan that names it keeps the scan’s', () => {
    for (const row of ['预计12.18日起飞', 'The flight is expected to depart on 12.18 and land on 12.19', 'Estimated time of arrival 12-18']) {
      expect(trackingLanguageStage(row), row).toBeUndefined();
      expect(classifyWording(row, 'registered'), row).toEqual({ stage: 'registered', source: 'none' });
    }
    for (const row of ['航班起飞，预计12/18号落地', '航班起飞，预计航班落地时间(12-18)', '货物已交机场，预计12月18日的航班', '已装柜，预计12/18开船，预计1/15到港', '已开船，预计美国时间12.18到港']) {
      expect(trackingLanguageStage(row), row).toBe('in_transit');
    }
  });

  it('keeps the stage of the scan before it at every line out of China and at the universal providers, not at a last mile', () => {
    const kept = { kind: 'intentional_gap', note: expect.stringContaining('keeps the stage') };
    for (const carrier of ['jcex', 'jrt', 'lingdong', 'huaya-express', 'unknown']) {
      expect(statusMapAnswer({ carrier, providerCode: null, description: '预计12/18号起飞' }), carrier).toEqual(kept);
      expect(statusMapAnswer({ carrier, providerCode: null, description: 'The flight is expected to take off on 12/18' }), carrier).toEqual(kept);
    }
    for (const carrier of ['usps', 'colissimo']) expect(statusMapAnswer({ carrier, providerCode: null, description: '预计12/18号起飞' }), carrier).toEqual({ kind: 'unknown' });
  });
});
