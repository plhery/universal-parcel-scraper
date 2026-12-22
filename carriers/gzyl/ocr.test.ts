import { readFileSync } from 'node:fs';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { HualeiOcr, hualeiPictureAnswer } from './ocr.js';

const picture = (answer: string) => readFileSync(new URL(`./fixtures/captcha-${answer}.jpg`, import.meta.url));

describe('Hualei picture check OCR', () => {
  it('takes four characters, or works out the sum in place of them, a minus the model drops included', () => {
    expect(hualeiPictureAnswer('8khy')).toBe('8KHY');
    expect(hualeiPictureAnswer('3+17=2')).toBe('20');
    expect(hualeiPictureAnswer('4-1=2')).toBe('3');
    // 17-1, 19-12, 4-3 and 7-7, the question mark read as a digit or not at all.
    for (const [reading, answer] of [['171=2', '16'], ['1912=7', '7'], ['43=', '1'], ['77=2', '0']] as const) expect(hualeiPictureAnswer(reading), reading).toBe(answer);
    for (const reading of ['', '8KH', '8KHYA', '11+7', '1-4=2', '7=2', '+7=2']) expect(hualeiPictureAnswer(reading), reading).toBe('');
  });

  it('reads pictures a tenant accepted, and refuses another geometry or format', async () => {
    const worker = new HualeiOcr();
    try {
      // The last three are 16+4, 19-17 and 14-7.
      for (const answer of ['8KHY', 'LNGO', '20', '2', '7']) expect(await worker.solve(picture(answer), AbortSignal.timeout(15_000))).toBe(answer);
      const wider = await sharp(picture('8KHY')).resize(100, 26, { fit: 'fill' }).jpeg().toBuffer();
      await expect(worker.solve(wider, AbortSignal.timeout(5_000))).rejects.toMatchObject({ kind: 'challenge' });
      const png = await sharp(picture('8KHY')).png().toBuffer();
      await expect(worker.solve(png, AbortSignal.timeout(5_000))).rejects.toMatchObject({ kind: 'challenge' });
    } finally { await worker.close(); }
  }, 30_000);
});
