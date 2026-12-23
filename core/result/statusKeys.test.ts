import { describe, expect, it } from 'vitest';
import { statusMapAnswer } from '../catalog/statusMaps.js';
import { plainWords } from './plainWords.js';
import { statusKeyWords } from './statusKeys.js';

describe('statusKeyWords', () => {
  it.each([
    ['HEAD_WAIT_PICKUP', 'Waiting for pickup from the supplier'], ['HEAD_SIGN', 'Received at the warehouse'],
    ['PAY_ONLINE', 'Shipping paid online'], ['CENTER_ARRIVED', 'Center has arrived'],
    ['SORTED_AT_TERMINAL', 'Sorted at the terminal'], ['delivered_to_locker', 'Delivered to the parcel locker'], ['LOCKER_CHANGED', 'Parcel locker changed'],
  ])('gives %s in words', (key, words) => {
    expect(statusKeyWords(key)).toBe(words);
    expect(plainWords(key)).toBe(words);
    expect(plainWords(words)).toBe(words);
  });

  it('leaves other keys and words alone', () => {
    for (const text of ['CENTER_SOMETHING', 'Center dispatch', 'CONFIRM', 'HEAD_SIGN at the door', 'constructor']) {
      expect(statusKeyWords(text), text).toBeUndefined();
      expect(plainWords(text), text).toBe(text);
    }
  });

  it('reads a key and its words alike in the maps of the lines that copy it', () => {
    const answer = (carrier: string, description: string) => {
      const { kind, stage } = statusMapAnswer({ carrier, providerCode: null, description }) as { kind: string; stage?: string };
      return { kind, stage };
    };
    for (const [carrier, key] of [
      ['yunexpress', 'SORTED_AT_TERMINAL'], ['yunexpress', 'DELIVERED_TO_LOCKER'], ['yunexpress', 'LOCKER_CHANGED'],
      ['sxw-express', 'SORTED_AT_TERMINAL'], ['sxw-express', 'DELIVERED_TO_LOCKER'],
      ['unknown', 'HEAD_WAIT_PICKUP'], ['unknown', 'HEAD_PICKUP'], ['unknown', 'HEAD_SIGN'], ['unknown', 'PAY_ONLINE'], ['unknown', 'CENTER_DISPATCH'],
      ['unknown', 'CENTER_CHARGE_CONFIRM_SUCCESS'], ['unknown', 'CENTER_OUTBOUND_SUCCESS'], ['unknown', 'LINE_ORDER_CONFIRM_SUCCESS'], ['unknown', 'LINE_RECEIVE_SUCCESS'],
    ] as const) {
      expect(answer(carrier, statusKeyWords(key)!), key).toEqual(answer(carrier, key));
      expect(answer(carrier, key).kind, key).not.toBe('unknown');
    }
  });
});
