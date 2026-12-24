import { readFileSync } from 'node:fs';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { decodeTextCaptchaLogits } from '../../core/transport/text-captcha-decode.mjs';
import { OneExpressOcr } from './ocr.js';

const picture = (answer: string) => readFileSync(new URL(`./fixtures/captcha-${answer}.png`, import.meta.url));

describe('OneExpress verify code OCR', () => {
  it("takes each step's best score among the alphabet's own characters when a code has no other", () => {
    const alphabet = { 0: '', 7: '0', 8: '8' };
    // The model is surer of a letter outside the alphabet than of the zero under it.
    const scores = new Float32Array(3 * 8210);
    scores[12] = 5; scores[7] = 4;
    scores[8210] = 1;
    scores[2 * 8210 + 8] = 3;
    expect(decodeTextCaptchaLogits(scores, [3, 1, 8210], alphabet)).toBe('');
    expect(decodeTextCaptchaLogits(scores, [3, 1, 8210], alphabet, true)).toBe('08');
  });

  it('reads pictures the tracker serves, slashed zeros among them, and refuses another geometry or format', async () => {
    const worker = new OneExpressOcr();
    try {
      for (const answer of ['9846', '7252', '2330', '0744']) expect(await worker.solve(picture(answer), AbortSignal.timeout(15_000))).toBe(answer);
      const wider = await sharp(picture('9846')).resize(100, 22, { fit: 'fill' }).png().toBuffer();
      await expect(worker.solve(wider, AbortSignal.timeout(5_000))).rejects.toMatchObject({ kind: 'challenge' });
      const jpeg = await sharp(picture('9846')).jpeg().toBuffer();
      await expect(worker.solve(jpeg, AbortSignal.timeout(5_000))).rejects.toMatchObject({ kind: 'challenge' });
    } finally { await worker.close(); }
  }, 30_000);
});
