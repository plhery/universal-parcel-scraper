import { describe, expect, it } from 'vitest';
import { countryCompletedNumber } from './s10Completion.js';

describe('countryCompletedNumber', () => {
  it("completes two letters and nine digits whose S10 check digit holds with the reader's country, naming its post", () => {
    expect(countryCompletedNumber('RC999999995', 'GR')).toEqual({ number: 'RC999999995GR', carrier: 'elta' });
    expect(countryCompletedNumber('rf 999 999 995', ' hr ')).toEqual({ number: 'RF999999995HR', carrier: 'hrvatska-posta' });
    expect(countryCompletedNumber('EE999999995', 'in')).toEqual({ number: 'EE999999995IN', carrier: 'india-post' });
  });

  it('offers nothing when the check digit fails, no country or one without a post is given, or the number is not nine digits after two letters', () => {
    expect(countryCompletedNumber('RC999999990', 'GR')).toBeNull();
    expect(countryCompletedNumber('RC999999995', null)).toBeNull();
    expect(countryCompletedNumber('RC999999995', undefined)).toBeNull();
    expect(countryCompletedNumber('RC999999995', 'GRC')).toBeNull();
    expect(countryCompletedNumber('RR999999995', 'ZZ')).toBeNull();
    expect(countryCompletedNumber('RC999999995GR', 'GR')).toBeNull();
    expect(countryCompletedNumber('RCX999999995', 'GR')).toBeNull();
    expect(countryCompletedNumber('RC99999995', 'GR')).toBeNull();
  });
});
